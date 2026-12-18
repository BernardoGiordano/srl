/** Verify bytes and headers served from one published browser artifact. */

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { REPORT, isRemoteReport, readReport } from './artifact-report.mjs';

/** @import { ArtifactDocument, ArtifactFile, ArtifactReport } from './artifact-report.mjs' */

/** Paths no artifact may serve. */
const HIDDEN = [REPORT, 'release.json', 'THIRD_PARTY_LICENSES.md', 'assets/not-a-module.js'];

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
 * @param {{ artifactRoot: string, origin: string, fetch?: typeof globalThis.fetch }} options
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

  let checked = 0;
  for (const file of report.files) {
    if (!file.path.startsWith('public/')) continue;
    const pathname = `${served.base}${file.path.slice('public/'.length)}`;
    const response = await fetchServed(request, new URL(pathname, origin), file, pathname);
    const expectedCache = report.cache[file.cache];
    if (typeof expectedCache !== 'string' || response.headers.get('cache-control') !== expectedCache) {
      throw new Error(`http-verify: Cache-Control differs for ${pathname}.`);
    }
    if (documentPaths.has(file.path)) verifyCsp(response, served.csp, pathname);
    checked += 1;
  }

  // A document is reached at its route, not its file name, so the host's directory
  // index has to answer each route with the document built for it. ADR-0144.
  const files = new Map(report.files.map((file) => [file.path, file]));
  for (const document of served.documents) {
    const file = /** @type {ArtifactFile} */ (files.get(document.path));
    const url = new URL(document.route, origin);
    const response = await fetchServed(request, url, file, `route ${document.route}`, {
      Accept: 'text/html',
    });
    verifyCsp(response, served.csp, document.route);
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
  };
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
 * @param {typeof globalThis.fetch} request
 * @param {URL} url
 * @param {ArtifactFile} file
 * @param {string} what how a refusal names the request, such as `/app.js` or `route /login`
 * @param {Record<string, string>} [headers]
 * @returns {Promise<Response>}
 */
async function fetchServed(request, url, file, what, headers = {}) {
  const response = await request(url, {
    cache: 'no-store',
    redirect: 'error',
    headers: { ...headers, 'Accept-Encoding': 'identity' },
  });
  if (!response.ok) {
    throw new Error(`http-verify: ${what} answered ${String(response.status)}.`);
  }
  await verifyBody(response, file, url.pathname);
  return response;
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
 */
async function verifyBody(response, file, pathname) {
  const body = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(body).digest('hex');
  if (body.byteLength !== file.bytes || hash !== file.sha256) {
    throw new Error(`http-verify: served bytes differ for ${pathname}.`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const artifactRoot = process.argv[2];
    const origin = process.argv[3];
    if (artifactRoot === undefined || origin === undefined) {
      throw new Error('usage: node verify-http.mjs <artifact-directory> <https-origin>');
    }
    const result = await verifyHttpArtifact({ artifactRoot, origin });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  }
}
