/**
 * Verify bytes and headers served from one published browser artifact.
 *
 *   srl verify-http dist/web https://example.com [--refreshed] [--rendered]
 *
 * Every file must have the bytes the report records. `srl prerender` writes a route's
 * document again after the build (ADR-0151), so a host that refreshes serves documents
 * the report never saw. `--refreshed` admits those by what they run. ADR-0159.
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

import { REPORT, RENDERED_CACHE, fallbackDocument, isRemoteReport, readReport } from './artifact-report.mjs';
import { elementsOf } from './document-reader.mjs';
import { within } from './output-tree.mjs';

/** @import { ArtifactDocument, ArtifactFile, ArtifactReport, ShellArtifactReport } from './artifact-report.mjs' */
/** @import { DocumentElement } from './document-reader.mjs' */

/** Paths no artifact may serve. */
const HIDDEN = [REPORT, 'release.json', 'THIRD_PARTY_LICENSES.md', 'assets/not-a-module.js'];

/** A path no document may answer, so a host answers it with the fallback. */
const UNKNOWN_ROUTE = '/__srl-verify/no-document';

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
 * rendered it. The result lists the routes that did. A route a refresh added is in
 * neither the report nor anything a host says, so it goes unchecked.
 *
 * With `rendered`, a URL no file has must answer with a page of this build, and so must
 * `/` while the build left the fallback's copy there. The result gives each one's status.
 *
 * @param {{ artifactRoot: string, origin: string, refreshed?: boolean, rendered?: boolean, fetch?: typeof globalThis.fetch }} options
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
  const ofBuild = judged ? await admitOfBuild(artifactRoot, report) : undefined;
  const admit = options.refreshed === true ? ofBuild : undefined;
  const admitPage = options.rendered === true ? ofBuild : undefined;

  let checked = 0;
  for (const file of report.files) {
    if (!file.path.startsWith('public/')) continue;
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
    ...(admit === undefined ? {} : { refreshed }),
    ...(admitPage === undefined ? {} : { rendered }),
  };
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
 * Whether the build in `artifactRoot` rendered a page, for a document written again and for
 * a page rendered per request alike.
 *
 * Its content is newer than the artifact, so it is judged by what it runs. Its scripts
 * must be the fallback's, which are the import map and the entry, so it belongs to this
 * build. Each module it preloads must carry the build's pin. Its root must hold a
 * render, because an empty one is the fallback.
 *
 * @param {string} artifactRoot
 * @param {ShellArtifactReport} report
 * @returns {Promise<Admit>}
 */
async function admitOfBuild(artifactRoot, report) {
  const shell = await readFile(within(artifactRoot, fallbackDocument(report).path), 'utf8');
  const pins = new Map(report.security.pins.map(({ path, integrity }) => [path, integrity]));
  const scripts = scriptsOf(elementsOf(shell));
  return (html) => {
    const elements = elementsOf(html);
    if (scriptsOf(elements) !== scripts) return "its scripts are not the build's";
    for (const { tagName, attributes } of elements) {
      const href = attributes.get('href') ?? '';
      if (
        tagName === 'link' &&
        attributes.get('rel') === 'modulepreload' &&
        pins.get(href) !== attributes.get('integrity')
      ) {
        return `it preloads ${href} without the build's pin`;
      }
    }
    const root = elements.find(({ tagName }) => tagName === 'app-root');
    return root === undefined || root.empty ? 'it holds no render' : null;
  };
}

/** @param {readonly DocumentElement[]} elements every script's attributes and text, in order */
function scriptsOf(elements) {
  return JSON.stringify(
    elements
      .filter(({ tagName }) => tagName === 'script')
      .map(({ attributes, text }) => [[...attributes], text]),
  );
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

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({
      options: {
        refreshed: { type: 'boolean', default: false },
        rendered: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
    const [artifactRoot, origin] = positionals;
    if (artifactRoot === undefined || origin === undefined || positionals.length > 2) {
      throw new Error('usage: srl verify-http <artifact-directory> <origin> [--refreshed] [--rendered]');
    }
    const result = await verifyHttpArtifact({ artifactRoot, origin, ...values });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  }
}
