/**
 * Verify bytes and headers served from one published browser artifact.
 *
 *   srl verify-http dist/web https://example.com [--refreshed [--pages]] [--rendered]
 *
 * Every file must have the bytes the report records. `srl prerender` writes a route's
 * document again after the build (ADR-0151), so a host that refreshes serves documents
 * the report never saw. `--refreshed` admits those by what they run. ADR-0159.
 *
 * `--pages` asks the application which pages it has, as the refresh did, so the host must
 * have a document for each page on the list and none for a page that left it. ADR-0167.
 *
 * A host that renders pages answers a URL no file has with a page of its own.
 * `--rendered` asks for that page in place of the fallback, and judges it the same way.
 * ADR-0164.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  REPORT,
  RENDERED_CACHE,
  documentPath,
  fallbackDocument,
  isRemoteReport,
  publicUrl,
  readReport,
} from './artifact-report.mjs';
import { renderedBy } from './document-reader.mjs';
import { within } from './output-tree.mjs';

/** @import { ArtifactDocument, ArtifactFile, ArtifactReport } from './artifact-report.mjs' */

/** Paths no artifact may serve. */
const HIDDEN = [REPORT, 'release.json', 'THIRD_PARTY_LICENSES.md', 'assets/not-a-module.js'];

/** A path no document may answer, so a host answers it with the fallback. */
const UNKNOWN_ROUTE = '/__srl-verify/no-document';

/** A check asks the host itself, and for bytes as they are on disk. */
const UNCACHED = /** @type {const} */ ({ cache: 'no-store', redirect: 'error' });

/** Paths a shell must also hide, because its source trees sit beside `public/`. */
const SHELL_HIDDEN = ['src/not-a-module.js', 'lib/not-a-module.js', 'components/not-a-module.js'];

/**
 * What an origin must serve for one report.
 *
 * @typedef {{
 *   base: string,
 *   documents: readonly ArtifactDocument[],
 *   csp: string | null,
 *   hidden: readonly string[],
 *   identity: Readonly<Record<string, string>>,
 * }} Served
 */

/**
 * Why a document that isn't the build's own bytes can't stand in for them, or null.
 *
 * @typedef {(html: string) => string | null} Admit
 */

/**
 * With `refreshed`, a route's document may differ from the report when the same build
 * rendered it. The result lists the routes that did.
 *
 * `pages` are the routes of the application's list, for a host that refreshes them. Each one
 * must have a document of this build, and the result lists the ones a refresh added. A page
 * the build listed must be gone once it left the list, and the result lists those as
 * `withdrawn`. Without `pages`, a page the build listed may be there or not. ADR-0167.
 *
 * With `rendered`, a URL no file has must answer with a page of this build, and so must
 * `/` while the build left the fallback's copy there. The result gives each one's status.
 *
 * @param {{ artifactRoot: string, origin: string, refreshed?: boolean, rendered?: boolean, pages?: readonly string[], fetch?: typeof globalThis.fetch }} options
 */
export async function verifyHttpArtifact(options) {
  const artifactRoot = resolve(options.artifactRoot);
  const request = options.fetch ?? globalThis.fetch;
  const origin = new URL(options.origin);
  if (!/^https?:$/u.test(origin.protocol) || origin.pathname !== '/') {
    throw new Error(`http-verify: origin must be an HTTP origin: ${options.origin}`);
  }
  const { report } = await readReport(artifactRoot);
  const served = servedBy(report);
  const documentPaths = new Set(served.documents.map((document) => document.path));
  const routePaths = new Set(served.documents.flatMap(({ path, fallback }) => (fallback ? [] : [path])));
  const judged = (options.refreshed === true || options.rendered === true) && !isRemoteReport(report);
  const shell = judged ? await readFile(within(artifactRoot, fallbackDocument(report).path), 'utf8') : '';
  const ofBuild = judged ? renderedBy(shell, report.security.pins) : undefined;
  const admit = options.refreshed === true ? ofBuild : undefined;
  const admitPage = options.rendered === true ? ofBuild : undefined;
  const listed = options.pages === undefined ? null : new Set(options.pages);
  if (listed !== null && admit === undefined) {
    throw new Error('http-verify: only a host that refreshes its documents follows the list, so --pages needs --refreshed.');
  }
  const withdrawn = await withdrawnPages(request, origin, { documents: served.documents, listed, refreshed: admit !== undefined, shell });
  const gonePaths = new Set(withdrawn.map((route) => documentPath(route)));

  let checked = 0;
  for (const file of report.files) {
    if (!file.path.startsWith('public/') || gonePaths.has(file.path)) continue;
    const pathname = `${served.base}${file.path.slice('public/'.length)}`;
    const { response } = await fetchServed(request, new URL(pathname, origin), file, pathname, {
      admit: routePaths.has(file.path) ? admit : undefined,
    });
    const expectedCache = report.cache[file.cache];
    if (typeof expectedCache !== 'string' || response.headers.get('cache-control') !== expectedCache) {
      throw new Error(`http-verify: Cache-Control differs for ${pathname}.`);
    }
    if (documentPaths.has(file.path)) verifyCsp(response, served.csp, pathname);
    checked += 1;
  }

  // A document is reached at its route, not its file name, so the host's directory
  // index has to answer each route with the document built for it, and its rewrite rule
  // any other navigation with the fallback. ADR-0144, ADR-0158.
  const files = new Map(report.files.map((file) => [file.path, file]));
  const fallbackHash = files.get(served.documents.find(({ fallback }) => fallback)?.path ?? '')?.sha256;
  /** @type {string[]} */
  const refreshed = [];
  /** @type {Record<string, number>} */
  const rendered = {};
  for (const document of served.documents) {
    const file = /** @type {ArtifactFile} */ (files.get(document.path));
    const route = document.route ?? UNKNOWN_ROUTE;
    if (gonePaths.has(document.path)) continue;
    if (admitPage !== undefined && file.sha256 === fallbackHash) {
      const caches = admit === undefined || document.fallback ? [RENDERED_CACHE] : [RENDERED_CACHE, report.cache.revalidate];
      rendered[route] = await verifyPage(request, new URL(route, origin), { admit: admitPage, csp: served.csp, caches });
      continue;
    }
    const { response, differs } = await fetchServed(request, new URL(route, origin), file, `route ${route}`, {
      headers: { Accept: 'text/html' },
      missing: document.fallback,
      admit: document.fallback ? undefined : admit,
    });
    verifyCsp(response, served.csp, route);
    if (differs) refreshed.push(route);
  }

  // The list names the pages a refresh added, which neither the report nor the host can.
  const known = new Set(served.documents.map(({ route }) => route));
  const added = [...(listed ?? [])].filter((route) => !known.has(route));
  for (const route of added) {
    const response = await request(new URL(route, origin), { ...UNCACHED, headers: { Accept: 'text/html' } });
    if (!response.ok) throw new Error(`http-verify: route ${route} answered ${String(response.status)}.`);
    const problem = /** @type {Admit} */ (admit)(await response.text());
    if (problem !== null) {
      throw new Error(`http-verify: ${route} is on the list and has no document of this build, because ${problem}.`);
    }
    if (response.headers.get('cache-control') !== report.cache.revalidate) {
      throw new Error(`http-verify: Cache-Control differs for ${route}.`);
    }
    verifyCsp(response, served.csp, route);
  }

  for (const relativePath of served.hidden) {
    const pathname = `${served.base}${relativePath}`;
    const response = await request(new URL(pathname, origin), { redirect: 'error' });
    if (response.status !== 404) {
      throw new Error(`http-verify: forbidden or missing path ${pathname} answered ${String(response.status)}.`);
    }
  }
  return {
    app: report.app,
    ...served.identity,
    files: checked,
    commit: report.release.commit,
    ...(admit === undefined ? {} : { refreshed, withdrawn }),
    ...(listed === null ? {} : { added }),
    ...(admitPage === undefined ? {} : { rendered }),
  };
}

/**
 * The pages the build listed whose document is gone from the host.
 *
 * A refresh withdraws a page that left the list, so its file answers a 404, or the fallback
 * where the host rewrites every unknown path. With `listed`, a page that isn't on it must be
 * gone, and one that is must be there, which the checks after this one prove.
 *
 * @param {typeof globalThis.fetch} request
 * @param {URL} origin
 * @param {{ documents: readonly ArtifactDocument[], listed: ReadonlySet<string> | null, refreshed: boolean, shell: string }} options
 * @returns {Promise<string[]>}
 */
async function withdrawnPages(request, origin, { documents, listed, refreshed, shell }) {
  /** @type {string[]} */
  const withdrawn = [];
  if (!refreshed) return withdrawn;
  for (const document of documents) {
    if (document.fallback || document.listedBy === undefined || listed?.has(document.route) === true) continue;
    const response = await request(new URL(publicUrl(document.path), origin), { ...UNCACHED, redirect: 'manual' });
    const gone = response.status === 404 || (response.ok && (await response.text()) === shell);
    if (gone) withdrawn.push(document.route);
    else if (listed !== null) {
      throw new Error(`http-verify: ${document.route} left the list of ${document.listedBy} and still has its document.`);
    }
  }
  return withdrawn;
}

/**
 * Prove that a host answers `url` with a page of its own, and return its status.
 *
 * The application decides the status, such as 404 for a URL that names nothing. A guard
 * may send the visitor on, which is an answer too while it stays on this origin. `caches`
 * are the policies the answer may carry.
 *
 * @param {typeof globalThis.fetch} request
 * @param {URL} url
 * @param {{ admit: Admit, csp: string | null, caches: readonly string[] }} expected
 * @returns {Promise<number>}
 */
async function verifyPage(request, url, { admit, csp, caches }) {
  const { pathname } = url;
  const response = await request(url, {
    cache: 'no-store',
    redirect: 'manual',
    headers: { Accept: 'text/html', 'Accept-Encoding': 'identity' },
  });
  const { status } = response;
  if (status >= 500) throw new Error(`http-verify: route ${pathname} answered ${String(status)}.`);
  const body = await response.text();
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location') ?? '';
    if (location === '' || new URL(location, url).origin !== url.origin) {
      throw new Error(`http-verify: route ${pathname} leads to ${location === '' ? 'nowhere' : location}.`);
    }
  } else {
    const problem = admit(body);
    if (problem !== null) throw new Error(`http-verify: ${pathname} is not a page of this build, because ${problem}.`);
  }
  if (!caches.includes(response.headers.get('cache-control') ?? '')) {
    throw new Error(`http-verify: Cache-Control differs for the page at ${pathname}.`);
  }
  verifyCsp(response, csp, pathname);
  return status;
}

/**
 * A Remote is served under its base, has no documents and names itself in the result.
 * A shell is served at the root and must also hide its source trees.
 *
 * @param {ArtifactReport} report
 * @returns {Served}
 */
function servedBy(report) {
  if (isRemoteReport(report)) {
    return {
      base: report.base,
      documents: [],
      csp: null,
      hidden: HIDDEN,
      identity: { kind: 'remote', name: report.name, base: report.base },
    };
  }
  return {
    base: '/',
    documents: report.documents,
    csp: report.security.csp,
    hidden: [...HIDDEN, ...SHELL_HIDDEN],
    identity: {},
  };
}

/**
 * Fetch one served file and prove the response is OK and carries the file's bytes.
 *
 * `missing` also admits a 404, which some hosts send with the fallback. `admit` judges
 * a body that differs from the file's.
 *
 * @param {typeof globalThis.fetch} request
 * @param {URL} url
 * @param {ArtifactFile} file
 * @param {string} what how a refusal names the request, such as `/app.js` or `route /login`
 * @param {{ headers?: Record<string, string>, missing?: boolean, admit?: Admit | undefined }} [options]
 * @returns {Promise<{ response: Response, differs: boolean }>}
 */
async function fetchServed(request, url, file, what, { headers = {}, missing = false, admit } = {}) {
  const response = await request(url, {
    cache: 'no-store',
    redirect: 'error',
    headers: { ...headers, 'Accept-Encoding': 'identity' },
  });
  if (!response.ok && !(missing && response.status === 404)) {
    throw new Error(`http-verify: ${what} answered ${String(response.status)}.`);
  }
  return { response, differs: await verifyBody(response, file, url.pathname, admit) };
}

/**
 * @param {Response} response
 * @param {string | null} csp
 * @param {string} pathname
 */
function verifyCsp(response, csp, pathname) {
  if (response.headers.get('content-security-policy') !== csp) {
    throw new Error(`http-verify: served CSP for ${pathname} differs from artifact security metadata.`);
  }
}

/**
 * @param {Response} response
 * @param {ArtifactFile} file
 * @param {string} pathname
 * @param {Admit | undefined} admit
 * @returns {Promise<boolean>} whether the body differs from the file and was admitted
 */
async function verifyBody(response, file, pathname, admit) {
  const body = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(body).digest('hex');
  if (body.byteLength === file.bytes && hash === file.sha256) return false;
  if (admit === undefined) throw new Error(`http-verify: served bytes differ for ${pathname}.`);
  const problem = admit(body.toString('utf8'));
  if (problem !== null) throw new Error(`http-verify: ${pathname} is not this build's document, because ${problem}.`);
  return true;
}

/**
 * The routes on the application's list. The renderers load only here, because every other
 * check needs none.
 *
 * @param {string} artifactRoot
 * @param {{ proxy: readonly string[], renderer?: string | undefined }} flags
 */
async function askedPages(artifactRoot, { proxy, renderer }) {
  const [{ listPages }, { parseUpstream }, { parseRenderer }] = await Promise.all([
    import('./list-pages.mjs'),
    import('../origin/forwarding.mjs'),
    import('./prerender.mjs'),
  ]);
  const named = parseRenderer(renderer);
  const pages = await listPages({
    artifactRoot,
    upstreams: proxy.map(parseUpstream),
    ...(named === undefined ? {} : { renderer: named }),
  });
  return pages.map(({ route }) => route);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({
      options: {
        refreshed: { type: 'boolean', default: false },
        rendered: { type: 'boolean', default: false },
        pages: { type: 'boolean', default: false },
        proxy: { type: 'string', multiple: true, default: [] },
        renderer: { type: 'string' },
      },
      allowPositionals: true,
    });
    const [artifactRoot, origin] = positionals;
    if (artifactRoot === undefined || origin === undefined || positionals.length > 2) {
      throw new Error(
        'usage: srl verify-http <artifact-directory> <origin> [--refreshed [--pages [--proxy <prefix>=<origin>]... ' +
          '[--renderer chrome|node]]] [--rendered]',
      );
    }
    if (values.pages && !values.refreshed) throw new Error('--pages checks the pages a refresh wrote, so it needs --refreshed.');
    const { refreshed, rendered } = values;
    const result = await verifyHttpArtifact({
      artifactRoot,
      origin,
      refreshed,
      rendered,
      ...(values.pages ? { pages: await askedPages(artifactRoot, values) } : {}),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  }
}
