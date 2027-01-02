/**
 * Render routes of a finished build again, into the directory a server answers from.
 * ADR-0151.
 *
 *   srl prerender --artifact dist/web --out /srv/site --route /blog \
 *     --proxy /api/=http://127.0.0.1:8001 --record /srv/render-record.json
 *
 * A build's prerendered documents are as old as the build. A backend that edits what a
 * page shows runs this after the edit, and the next visitor gets the new document
 * without a deploy.
 *
 * With a record, the backend names every route and this finds the ones the edit
 * touched. A route whose recorded reads answer as before, whose page doesn't read the
 * clock, and whose document is still in place is left alone. Chrome starts only when
 * some route has to render. ADR-0155.
 *
 * With `--pages`, the application says which pages it has, so the backend names none and only
 * says that something changed. A page that joined the list is added and one that left it is
 * withdrawn. A list that fails changes nothing for its route. ADR-0167.
 *
 *   srl prerender --artifact dist/web --out /srv/site --pages \
 *     --proxy /api/=http://127.0.0.1:8001 --record /srv/render-record.json
 *
 * The artifact is read and never written, because its report records the hash of every
 * file and a release is named by that report. The documents go to the served directory,
 * which must hold the same build. A document carries the import map of its own build, so
 * one written beside another build's files would pin modules that aren't there.
 *
 * Routes render one at a time unless `concurrency` says otherwise, because a refresh
 * usually runs beside its API on a small server. ADR-0160.
 *
 * Every route renders before any document is written. A route that fails keeps its
 * document and its record entry, the others are written, and the command exits
 * non-zero.
 */

import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parseUpstream } from '../origin/forwarding.mjs';
import {
  PUBLIC,
  documentPath,
  fallbackDocument,
  isRemoteReport,
  publicUrl,
  readReport,
} from './artifact-report.mjs';
import { renderedBy } from './document-reader.mjs';
import { entryWithin, removeWithin, replaceWithin, within } from './output-tree.mjs';
import { listFailed, patternsOf } from './page-list.mjs';
import { documentLanguage } from './page-render.mjs';
import {
  admitListed,
  documentRenderer,
  parseConcurrency,
  parseRenderer,
  requireAdmitted,
  routeAdmission,
} from './prerender.mjs';
import { asker, readRecord, renderReasons, whatChanged, writeRecord } from './render-record.mjs';

/** @import { ShellArtifactReport } from './artifact-report.mjs' */
/** @import { PrerenderOptions } from './prerender.mjs' */
/** @import { Ask, ListRecord } from './render-record.mjs' */

/**
 * One route of a refresh. `reason` says why it had to render, and is null for a route
 * the record left alone. `error` says why its render failed, and is null otherwise. A
 * route that failed keeps the document and the record entry it had.
 *
 * `status` is what a server answers the page with, such as 404 for a record that is gone.
 * It is null for a route the record left alone and for a page that never got to its
 * answer. ADR-0163.
 *
 * `withdrawn` says that the page left the application's list and its document is gone. The
 * `reason` names the list, also for a document that stays because srl didn't write it.
 *
 * A route whose list failed has an entry too. Its `route` is the pattern, such as
 * `/posts/:id`, its `file` is null, and its `error` says why. ADR-0167.
 *
 * @typedef {{ route: string, file: string | null, rendered: boolean, withdrawn: boolean, reason: string | null, status: number | null, error: string | null }} RefreshedDocument
 */

/**
 * Render `routes` from the artifact at `artifactRoot` and put each document under
 * `servedDir`, where the report's documents already sit.
 *
 * `record` names the render record's file. Without one, every route renders. With
 * one, a route renders only when the record can't vouch for its document, and the
 * record is written again after the documents.
 *
 * With `pages`, the application's own list is refreshed too. A page that joined it is added,
 * and the document of one that left it is removed, unless `routes` names it. The record
 * keeps the list, so `pages` needs one. ADR-0167.
 *
 * @param {{ artifactRoot: string, servedDir: string, routes?: readonly string[], pages?: boolean, record?: string } & PrerenderOptions} options
 * @returns {Promise<RefreshedDocument[]>}
 */
export async function refreshDocuments({ artifactRoot, servedDir, routes: named = [], pages = false, record, ...options }) {
  const root = resolve(artifactRoot);
  const served = resolve(servedDir);
  const { report } = await readReport(root);
  if (isRemoteReport(report)) {
    throw new Error(`prerender: ${root} is a Remote's artifact, which has no documents.`);
  }
  if ((await realpath(served)) === (await realpath(join(root, PUBLIC)))) {
    throw new Error(
      `prerender: ${served} is the artifact's own ${PUBLIC}/, whose report records the hash of ` +
        'every document. Serve a copy and name that.',
    );
  }

  const fallback = fallbackDocument(report);
  const recorded = report.files.find((file) => file.path === fallback.path)?.sha256;
  const bytes = await readFile(within(root, fallback.path));
  // The record names a build by its fallback's hash.
  const build = createHash('sha256').update(bytes).digest('hex');
  if (build !== recorded) {
    throw new Error(`prerender: ${fallback.path} in ${root} differs from the hash its report records.`);
  }
  const servedFallback = within(served, publicUrl(fallback.path).slice(1));
  const requireSameBuild = async () => {
    if (!(await readFile(servedFallback)).equals(bytes)) {
      throw new Error(
        `prerender: ${served} serves another build than ${root}, so a document from this one ` +
          'would name files that are not there.',
      );
    }
  };

  await requireSameBuild();
  if (record !== undefined && options.route !== undefined) {
    throw new Error('prerender: a record cannot vouch for reads a route hook answers.');
  }
  if (pages && record === undefined) {
    throw new Error(
      'prerender: --pages needs --record. It keeps the list, and a page that left the list ' +
        'would otherwise stay on the host.',
    );
  }
  const upstreams = options.upstreams ?? [];
  const artifact = { ...report, root, fallback };
  const refusalOf = await routeAdmission(artifact, upstreams);
  requireAdmitted(named, refusalOf);

  const shell = bytes.toString('utf8');
  const ask = asker(upstreams, documentLanguage(shell));
  const previous = record === undefined ? { documents: {}, list: null } : await readRecord(record, build);
  const renderer = documentRenderer(artifact, { ...options, recordReads: record !== undefined });
  /** @param {string} route */
  const fileOf = (route) => publicUrl(documentPath(route)).slice(1);
  try {
    const listed = pages ? await listedPages(report, previous.list, { renderer, ask }) : null;
    // Asking can take a while, and a deploy may have landed.
    if (listed !== null) await requireSameBuild();
    // A page that can have no document never had one.
    const left = (listed?.left ?? []).filter(([route]) => !named.includes(route) && refusalOf(route) === null);
    const ofBuild = renderedBy(shell, report.security.pins);
    /** @type {RefreshedDocument[]} */
    const withdrawn = [];
    for (const [route, pattern] of left) {
      const gone = await withdraw(served, fileOf(route), { home: route === '/' ? bytes : null, ofBuild });
      if (gone === null) continue;
      const reason = `it left the list of ${pattern}${gone ? '' : ', and its document is not one srl wrote'}`;
      withdrawn.push({ ...LEFT_ALONE, route, file: join(served, fileOf(route)), withdrawn: gone, reason });
    }

    const without = new Set(left.map(([route]) => route));
    const kept = Object.fromEntries(Object.entries(previous.documents).filter(([route]) => !without.has(route)));
    const list = listed?.list ?? previous.list;
    if (record !== undefined && list !== previous.list) {
      // Before any document, so a page this refresh adds is one the next can withdraw.
      await writeRecord(record, build, { documents: kept, list });
    }

    const { admitted: routes, refused } = admitListed([...new Set([...named, ...(listed?.pages ?? [])])], refusalOf);
    const reasons = await renderReasons(routes, kept, {
      ask,
      hasDocument: (route) =>
        stat(within(served, fileOf(route))).then(
          (found) => found.isFile(),
          () => false,
        ),
    });
    const outcomes = await renderer.render(routes.filter((route) => reasons.get(route) !== null));
    // A deploy can land while the pages render.
    await requireSameBuild();

    const documents = outcomes.flatMap((outcome) => (outcome.error === null ? [outcome] : []));
    for (const { route, html } of documents) await replaceWithin(served, fileOf(route), html);
    if (record !== undefined) {
      // A failed route's old entry still describes its document, which stays served.
      const rendered = documents.flatMap((document) =>
        document.record === null ? [] : [/** @type {const} */ ([document.route, document.record])],
      );
      await writeRecord(record, build, { documents: { ...kept, ...Object.fromEntries(rendered) }, list });
    }

    const ended = new Map(outcomes.map((outcome) => [outcome.route, outcome]));
    return [
      ...withdrawn,
      ...routes.map((route) => {
        const reason = reasons.get(route) ?? null;
        const { status = null, error = null } = ended.get(route) ?? {};
        const rendered = reason !== null && error === null;
        return { ...LEFT_ALONE, route, file: join(served, fileOf(route)), rendered, reason, status, error };
      }),
      ...refused.map(({ route, error }) => ({ ...LEFT_ALONE, route, error })),
      ...(listed?.failed ?? []).map(({ pattern, error }) => ({ ...LEFT_ALONE, route: pattern, error })),
    ];
  } finally {
    await renderer.close();
  }
}

/** A route nothing happened to. */
const LEFT_ALONE = Object.freeze({ file: null, rendered: false, withdrawn: false, reason: null, status: null, error: null });

/**
 * The application's list as it is now, and what became of the pages it had.
 *
 * While what the last list read answers as before, it is the same list and nothing starts
 * the application. Otherwise the application is asked.
 *
 * `pages` are the ones to refresh, and `left` the ones that were on the list, with their
 * pattern. A route whose own list failed says nothing of its pages, so they are in neither.
 * They keep their documents, and `list` still holds them for the next refresh.
 *
 * @param {ShellArtifactReport} report
 * @param {ListRecord | null} last
 * @param {{ renderer: ReturnType<typeof documentRenderer>, ask: Ask }} options
 * @returns {Promise<{ list: ListRecord, pages: readonly string[], left: ReadonlyArray<[route: string, pattern: string]>, failed: ReadonlyArray<{ pattern: string, error: string }> }>}
 */
async function listedPages(report, last, { renderer, ask }) {
  const before = new Map(
    report.documents.flatMap((document) =>
      document.fallback || document.listedBy === undefined ? [] : [/** @type {const} */ ([document.route, document.listedBy])],
    ),
  );
  for (const [route, pattern] of Object.entries(last?.pages ?? {})) before.set(route, pattern);

  /** @param {ListRecord} list */
  const leftOf = ({ pages }) => [...before].filter(([route]) => !Object.hasOwn(pages, route));
  if (last !== null && last.asked !== null && (await whatChanged(last.asked, ask)) === null) {
    return { list: last, pages: Object.keys(last.pages), left: leftOf(last), failed: [] };
  }

  const { lists, record } = await renderer.list();
  const failed = lists.flatMap(({ pattern, error }) => (error === null ? [] : [{ pattern, error: listFailed(error) }]));
  const now = patternsOf(lists);
  const unknown = [...before].filter(
    ([route, pattern]) => !now.has(route) && failed.some((list) => list.pattern === pattern),
  );
  const list = {
    asked: failed.length === 0 ? record : null,
    pages: Object.fromEntries([...now, ...unknown]),
  };
  return { list, pages: [...now.keys()], left: leftOf(list), failed };
}

/**
 * Take a page's document off the host. True when it went, false when it stays because this
 * build didn't render it, and null when there was none.
 *
 * `/` has an `index.html` in every build. Without a render it is a copy of the fallback,
 * which `home` holds, so it goes back to that. ADR-0158.
 *
 * @param {string} served
 * @param {string} file
 * @param {{ home: Buffer | null, ofBuild: (html: string) => string | null }} options
 * @returns {Promise<boolean | null>}
 */
async function withdraw(served, file, { home, ofBuild }) {
  const entry = await entryWithin(served, file);
  if (entry === null) return null;
  const found = entry.isFile() ? await readFile(within(served, file)) : null;
  if (home !== null && found?.equals(home) === true) return null;
  if (found === null || ofBuild(found.toString('utf8')) !== null) return false;
  if (home === null) await removeWithin(served, file);
  else await replaceWithin(served, file, home);
  return true;
}

const USAGE =
  'usage: srl prerender --artifact <dir> --out <served directory> (--route <route>... | --pages) ' +
  '[--proxy <prefix>=<origin>]... [--record <file>] [--renderer chrome|node] [--concurrency <n>] [--json]';

/* Guarded CLI adapter. */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const { values } = parseArgs({
      options: {
        artifact: { type: 'string' },
        out: { type: 'string' },
        route: { type: 'string', multiple: true, default: [] },
        pages: { type: 'boolean', default: false },
        proxy: { type: 'string', multiple: true, default: [] },
        record: { type: 'string' },
        concurrency: { type: 'string' },
        renderer: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    if (values.artifact === undefined || values.out === undefined || (values.route.length === 0 && !values.pages)) {
      throw new Error(USAGE);
    }
    const concurrency = parseConcurrency(values.concurrency);
    const renderer = parseRenderer(values.renderer);
    const refreshed = await refreshDocuments({
      artifactRoot: values.artifact,
      servedDir: values.out,
      routes: values.route,
      pages: values.pages,
      upstreams: values.proxy.map(parseUpstream),
      ...(values.record === undefined ? {} : { record: resolve(values.record) }),
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(renderer === undefined ? {} : { renderer }),
    });
    if (values.json) {
      console.log(JSON.stringify(refreshed));
    } else {
      for (const { route, file, rendered, withdrawn, reason, error } of refreshed) {
        const why = values.record === undefined || reason === null ? '' : ` (${reason})`;
        if (error !== null) console.error(`prerender: ${route}: ${error}`);
        else if (withdrawn) console.log(`${route} withdrawn${why}`);
        else if (rendered) console.log(`${route} -> ${String(file)}${why}`);
        else console.log(`${route} unchanged${why}`);
      }
    }
    if (refreshed.some(({ error }) => error !== null)) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
