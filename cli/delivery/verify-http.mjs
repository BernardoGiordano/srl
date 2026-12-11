/** Verify bytes and headers served from one published browser artifact. */

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { REPORT, isRemoteReport, readReport } from './artifact-report.mjs';

/** @import { ArtifactFile } from './artifact-report.mjs' */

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
  const base = isRemoteReport(report) ? report.base : '/';
  const documents = isRemoteReport(report) ? [] : report.documents;
  const documentPaths = new Set(documents.map((document) => document.path));
  const csp = isRemoteReport(report) ? null : report.security.csp;

  let checked = 0;
  for (const file of report.files) {
    if (!file.path.startsWith('public/')) continue;
    const pathname = `${base}${file.path.slice('public/'.length)}`;
    const response = await request(new URL(pathname, origin), {
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Accept-Encoding': 'identity' },
    });
    if (!response.ok) {
      throw new Error(`http-verify: ${pathname} answered ${String(response.status)}.`);
    }
    await verifyBody(response, file, pathname);
    const expectedCache = report.cache[file.cache];
    if (typeof expectedCache !== 'string' || response.headers.get('cache-control') !== expectedCache) {
      throw new Error(`http-verify: Cache-Control differs for ${pathname}.`);
    }
    if (documentPaths.has(file.path) && response.headers.get('content-security-policy') !== csp) {
      throw new Error(`http-verify: served CSP for ${pathname} differs from artifact security metadata.`);
    }
    checked += 1;
  }

  // A document is reached at its route, not its file name, so the host's directory
  // index has to answer each route with the document built for it. ADR-0144.
  const files = new Map(report.files.map((file) => [file.path, file]));
  for (const document of documents) {
    const file = /** @type {ArtifactFile} */ (files.get(document.path));
    const response = await request(new URL(document.route, origin), {
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'text/html', 'Accept-Encoding': 'identity' },
    });
    if (!response.ok) {
      throw new Error(`http-verify: route ${document.route} answered ${String(response.status)}.`);
    }
    await verifyBody(response, file, document.route);
    if (response.headers.get('content-security-policy') !== csp) {
      throw new Error(`http-verify: served CSP for ${document.route} differs from artifact security metadata.`);
    }
  }

  const forbidden = isRemoteReport(report)
    ? [REPORT, 'release.json', 'THIRD_PARTY_LICENSES.md', 'assets/not-a-module.js']
    : [
        REPORT,
        'release.json',
        'THIRD_PARTY_LICENSES.md',
        'assets/not-a-module.js',
        'src/not-a-module.js',
        'lib/not-a-module.js',
        'components/not-a-module.js',
      ];
  for (const relativePath of forbidden) {
    const pathname = `${base}${relativePath}`;
    const response = await request(new URL(pathname, origin), { redirect: 'error' });
    if (response.status !== 404) {
      throw new Error(`http-verify: forbidden or missing path ${pathname} answered ${String(response.status)}.`);
    }
  }
  return {
    app: report.app,
    ...(isRemoteReport(report) ? { kind: 'remote', name: report.name, base } : {}),
    files: checked,
    commit: report.release.commit,
  };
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
