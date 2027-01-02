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
import { replaceWithin, within } from './output-tree.mjs';
import { documentLanguage } from './page-render.mjs';
import { parseConcurrency, parseRenderer, renderDocuments, requireAdmitted, routeAdmission } from './prerender.mjs';
import { readRecord, renderReasons, writeRecord } from './render-record.mjs';

/** @import { PrerenderOptions } from './prerender.mjs' */

/**
 * One route of a refresh. `reason` says why it had to render, and is null for a route
 * the record left alone. `error` says why its render failed, and is null otherwise. A
 * route that failed keeps the document and the record entry it had.
 *
 * `status` is what a server answers the page with, such as 404 for a record that is gone.
 * It is null for a route the record left alone and for a page that never got to its
 * answer. ADR-0163.
 *
 * @typedef {{ route: string, file: string, rendered: boolean, reason: string | null, status: number | null, error: string | null }} RefreshedDocument
 */

/**
 * Render `routes` from the artifact at `artifactRoot` and put each document under
 * `servedDir`, where the report's documents already sit.
 *
 * `record` names the render record's file. Without one, every route renders. With
 * one, a route renders only when the record can't vouch for its document, and the
 * record is written again after the documents.
 *
 * @param {{ artifactRoot: string, servedDir: string, routes: readonly string[], record?: string } & PrerenderOptions} options
 * @returns {Promise<RefreshedDocument[]>}
 */
export async function refreshDocuments({ artifactRoot, servedDir, routes, record, ...options }) {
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
  const upstreams = options.upstreams ?? [];
  requireAdmitted(routes, await routeAdmission({ root, documents: report.documents }, upstreams));

  /** @param {string} route */
  const fileOf = (route) => publicUrl(documentPath(route)).slice(1);
  const previous = record === undefined ? {} : await readRecord(record, build);
  const reasons = await renderReasons(routes, previous, {
    upstreams,
    lang: documentLanguage(bytes.toString('utf8')),
    hasDocument: (route) =>
      stat(within(served, fileOf(route))).then(
        (found) => found.isFile(),
        () => false,
      ),
  });
  const stale = routes.filter((route) => reasons.get(route) !== null);
  const outcomes =
    stale.length === 0
      ? []
      : await renderDocuments(stale, { ...report, root, fallback }, { ...options, recordReads: record !== undefined });
  // A deploy can land while Chrome renders.
  await requireSameBuild();

  const documents = outcomes.flatMap((outcome) => (outcome.error === null ? [outcome] : []));
  const ended = new Map(outcomes.map((outcome) => [outcome.route, outcome]));
  for (const { route, html } of documents) await replaceWithin(served, fileOf(route), html);
  if (record !== undefined) {
    // A failed route's old entry still describes its document, which stays served.
    const rendered = documents.flatMap((document) =>
      document.record === null ? [] : [/** @type {const} */ ([document.route, document.record])],
    );
    await writeRecord(record, build, { ...previous, ...Object.fromEntries(rendered) });
  }
  return routes.map((route) => {
    const reason = reasons.get(route) ?? null;
    const { status = null, error = null } = ended.get(route) ?? {};
    return { route, file: join(served, fileOf(route)), rendered: reason !== null && error === null, reason, status, error };
  });
}

const USAGE =
  'usage: srl prerender --artifact <dir> --out <served directory> --route <route>... ' +
  '[--proxy <prefix>=<origin>]... [--record <file>] [--renderer chrome|node] [--concurrency <n>] [--json]';

/* Guarded CLI adapter. */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const { values } = parseArgs({
      options: {
        artifact: { type: 'string' },
        out: { type: 'string' },
        route: { type: 'string', multiple: true, default: [] },
        proxy: { type: 'string', multiple: true, default: [] },
        record: { type: 'string' },
        concurrency: { type: 'string' },
        renderer: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    if (values.artifact === undefined || values.out === undefined || values.route.length === 0) {
      throw new Error(USAGE);
    }
    const concurrency = parseConcurrency(values.concurrency);
    const renderer = parseRenderer(values.renderer);
    const refreshed = await refreshDocuments({
      artifactRoot: values.artifact,
      servedDir: values.out,
      routes: values.route,
      upstreams: values.proxy.map(parseUpstream),
      ...(values.record === undefined ? {} : { record: resolve(values.record) }),
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(renderer === undefined ? {} : { renderer }),
    });
    if (values.json) {
      console.log(JSON.stringify(refreshed));
    } else {
      for (const { route, file, rendered, reason, error } of refreshed) {
        if (error !== null) console.error(`prerender: ${route}: ${error}`);
        else if (!rendered) console.log(`${route} unchanged`);
        else console.log(`${route} -> ${file}${values.record === undefined ? '' : ` (${String(reason)})`}`);
      }
    }
    if (refreshed.some(({ error }) => error !== null)) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
