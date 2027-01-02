/**
 * The origin under measurement, one adapter over `cli/origin/`. ADR-0075.
 *
 * A built artifact goes out by the cache classes and the policy of its own report, which
 * `artifactOrigin` reads as a production host does. ADR-0164. This adds what a measurement
 * needs differently.
 *
 *   1. No live-reload injection.
 *   2. A production cache policy for source delivery too, so /lib/vendor is immutable and
 *      everything else is `no-cache`. Warm startup then revalidates as a production reload
 *      does.
 *   3. gzip, at nginx's default level, cached per file.
 *
 * One extra mount exists, at /__benchmark/, because the workload modules have to arrive over
 * the same origin as the code they measure. The harness page is generated, because its
 * import map is the application's own, read from its index.html at start-up.
 *
 * The port is ephemeral, so a running dev server doesn't get in the way.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

import { readText } from '../../cli/layout.mjs';
import { send, serveOrigin } from '../../cli/origin/index.mjs';
import { MOUNTS, PROBE_CSP, contentType, extractImportMap } from '../../cli/package/interface.mjs';
import { artifactOrigin } from '../../cli/server/host.mjs';
import { artifactDeclaration } from './declaration.mjs';

/** Browser-side workload modules, served at /__benchmark/. */
const BROWSER_DIR = resolve(fileURLToPath(new URL('./browser', import.meta.url)));

/** Where the generated harness page lives on the origin. */
export const HARNESS_PATH = '/__benchmark/harness.html';

/** nginx's configured gzip types. text/html is compressed by nginx by default. */
const GZIP_TYPES = new Set([
  'text/html; charset=utf-8',
  'text/javascript; charset=utf-8',
  'application/javascript; charset=utf-8',
  'application/json; charset=utf-8',
  'text/css; charset=utf-8',
  'image/svg+xml',
]);

/**
 * The page's Content-Security-Policy, built the way a production deployment
 * builds its own.
 *
 *   1. An inline import map is an inline script, so `script-src 'self'` alone
 *      blocks it. This hashes the map it just generated.
 *   2. The Trusted Types policy list is the production one. The test runner adds
 *      `test-harness` for its fixture strings, and a benchmark does without.
 *
 * @param {string} importMap The exact inline script content, which is what is hashed.
 * @returns {string}
 */
function contentSecurityPolicy(importMap) {
  const hash = createHash('sha256').update(importMap, 'utf8').digest('base64');
  return (
    `default-src 'self'; script-src 'self' 'sha256-${hash}' ${PROBE_CSP}; style-src 'self' 'unsafe-inline'; ` +
    "img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
    'trusted-types lit-html ui-test ui-test-template; require-trusted-types-for \'script\''
  );
}

/**
 * @param {{ name: string, dir: string }} app
 * @param {{ artifact?: { report: import('../../cli/delivery/artifact-report.mjs').ShellArtifactReport, publicDir: string, assets?: readonly string[] } }} [options]
 * @returns {Promise<import('./types.js').BenchmarkOrigin>}
 */
export async function startOrigin(app, options = {}) {
  const html = await readText(join(app.dir, 'index.html'));
  const { body: importMap } = extractImportMap(html, `${app.name}/index.html`);
  const harness = Buffer.from(harnessPage(importMap), 'utf8');

  const { artifact } = options;
  const delivered = artifact === undefined ? sourceDelivery(app.dir) : artifactOrigin(artifact);

  /** Encoded representations, keyed by file. */
  /** @type {Map<string, Buffer>} */
  const compressed = new Map();
  const applicationBackend = await createApplicationBackend(app, artifact);
  const releases = createReleaseSimulation(artifact);

  const running = await serveOrigin(
    {
      ...delivered,
      mounts: [...MOUNTS, ['/__benchmark/', BROWSER_DIR], ...delivered.mounts],

      // gzip and nothing else, because the bytes are the artifact's. Only measured
      // artifacts are compressed, because only they are what nginx would serve.
      transform: async (file, { request, stats }) => {
        if (artifact === undefined || stats.size < 512) return null;
        if (!(request.headers['accept-encoding'] ?? '').includes('gzip')) return null;
        if (!GZIP_TYPES.has(contentType(file))) return null;

        let body = compressed.get(file);
        if (body === undefined) {
          // nginx defaults to gzip level 1. Cache the encoded representation so the
          // benchmark measures browser delivery, not repeated compression work.
          body = gzipSync(await readFile(file), { level: 1 });
          compressed.set(file, body);
        }
        return { body, headers: { 'Content-Encoding': 'gzip' } };
      },

      route: async (request, response, url) => {
        if (url.pathname === HARNESS_PATH) {
          send(response, { type: 'text/html; charset=utf-8', body: harness });
          return true;
        }

        const wantsHtml = (request.headers.accept ?? '').includes('text/html');
        if (applicationBackend !== null && request.method === 'GET' && wantsHtml) {
          await applicationBackend.reset(
            url.searchParams.get('__benchmark_session') === 'authenticated',
          );
        }

        if (
          applicationBackend !== null &&
          (url.pathname.startsWith('/auth/') || url.pathname.startsWith('/api/'))
        ) {
          await applicationBackend.handle(request, response, url);
          return true;
        }

        // A static origin still needs the browser-facing half of the application's
        // backend seam, and neither adapter runs the application's server. Signed
        // out is the deterministic startup state, because the real endpoint 401s and
        // the BFF store admits that as an ordinary visitor rather than a startup
        // failure.
        //
        // Both adapters, because without it there is no page at all rather than an
        // unauthenticated one. The session restore is a startup step, a 404 is not a
        // refusal any store may interpret, and `startApplication` correctly turns it
        // into an ApplicationStartupError, so the source origin would fail every
        // startup and delivery sample it took rather than measuring a slower boot.
        if (url.pathname === '/auth/session' && request.method === 'GET') {
          send(response, {
            status: 401,
            type: 'application/json; charset=utf-8',
            body: Buffer.from('{"error":"no_session"}\n'),
          });
          return true;
        }

        if (releases !== null && url.pathname.startsWith('/assets/') && !releases.admit(url.pathname)) {
          response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Asset is not retained');
          return true;
        }

        return false;
      },
    },
    {
      port: 0,
      host: '127.0.0.1',
      failed: (cause) => `Benchmark origin failed: ${String(cause)}`,
    },
  );

  return {
    url: running.url,
    ...(releases === null ? {} : { switchRelease: releases.switchRelease }),
    close: running.close,
  };
}

/**
 * The application's source files, with the cache policy a deployment gives them. The one
 * `index.html` answers every navigation.
 *
 * @param {string} dir
 * @returns {ReturnType<typeof artifactOrigin>}
 */
function sourceDelivery(dir) {
  return {
    mounts: [['/', dir]],
    fallback: join(dir, 'index.html'),
    headers: (pathname) => ({
      'Cache-Control': pathname.startsWith('/lib/vendor/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    }),
  };
}

/**
 * The page micro-workloads run in, carrying the application's import map, the
 * production Trusted Types policy list, and nothing else. No application module is
 * loaded, because a workload that measures template compilation should not be paying
 * for a router, a session restore and a mock backend first.
 *
 * @param {string} importMap
 * @returns {string}
 */
function harnessPage(importMap) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(importMap)}" />
    <title>benchmark harness</title>
    <script type="importmap">${importMap}</script>
  </head>
  <body></body>
</html>
`;
}

/**
 * Model only the publication fact the stale-tab workload needs, which is that a new
 * release stops referencing selected old hashes while the shared asset store still
 * retains them. The files are still read from the verified artifact, and this changes
 * serving eligibility rather than artifact bytes.
 *
 * Kept inside the origin implementation, so the benchmark crosses one small switch
 * interface and does not learn server routing state.
 *
 * @param {{ assets?: readonly string[] } | undefined} artifact
 */
function createReleaseSimulation(artifact) {
  if (artifact?.assets === undefined) return null;

  const all = new Set(artifact.assets);
  let current = new Set(all);
  let retained = new Set();
  /** @type {string[]} */
  let hits = [];

  return {
    /** @param {string} pathname */
    admit: (pathname) => {
      if (current.has(pathname)) return true;
      if (!retained.has(pathname)) return false;
      hits.push(pathname);
      return true;
    },
    /** @param {readonly string[]} replacedAssets */
    switchRelease: (replacedAssets) => {
      if (retained.size > 0) {
        throw new Error('The benchmark origin already has an active simulated release switch.');
      }
      for (const path of replacedAssets) {
        if (!all.has(path)) {
          throw new Error(`Cannot replace unreported artifact asset ${path}.`);
        }
      }

      retained = current;
      current = new Set([...all].filter((path) => !replacedAssets.includes(path)));
      hits = [];
      let active = true;
      return {
        retainedRequests: () => [...hits],
        restore() {
          if (!active) return;
          current = new Set(all);
          retained = new Set();
          hits = [];
          active = false;
        },
      };
    },
  };
}

/**
 * An artifact workload that walks lazy application routes needs the application's
 * backend answering behind this origin. It reuses the browser suite's HTTP fake, so delivery
 * numbers depend on no database or live account.
 *
 * An application points `backend` in its benchmark.json at a module exporting
 * `installFakeServer`, normally the one its browser suite installs. An application that
 * declares none runs against static bytes alone.
 *
 * An application that wants the authenticated variant exports
 * `benchmarkSignIn(fetch, origin)` beside it. A workload that asks to be signed in against an
 * application without one fails and names the missing export.
 *
 * @param {{ name: string, dir: string }} app
 * @param {{ publicDir: string } | undefined} artifact
 */
async function createApplicationBackend(app, artifact) {
  if (artifact === undefined) return null;

  const declared = artifactDeclaration(app)?.backend;
  if (declared === undefined) return null;
  const fakeServer = join(app.dir, declared);

  const module = /** @type {{ installFakeServer: (options?: { origin?: string }) => () => void, benchmarkSignIn?: (fetch: typeof globalThis.fetch, origin: string) => Promise<void> }} */ (
    await import(pathToFileURL(fakeServer).href)
  );
  const origin = 'http://benchmark.invalid';
  /** @type {typeof fetch} */
  let fakeFetch = globalThis.fetch;

  /** @param {boolean} authenticated */
  const reset = async (authenticated) => {
    const restore = module.installFakeServer({ origin });
    fakeFetch = globalThis.fetch;
    restore();
    if (authenticated) {
      if (module.benchmarkSignIn === undefined) {
        throw new Error(
          `${app.name} asks for an authenticated benchmark but ${declared} exports no benchmarkSignIn(fetch, origin).`,
        );
      }
      await module.benchmarkSignIn(fakeFetch, origin);
    }
  };

  await reset(false);

  return {
    reset,
    /**
     * @param {import('node:http').IncomingMessage} request
     * @param {import('node:http').ServerResponse} response
     * @param {URL} url
     */
    handle: async (request, response, url) => {
      const method = request.method ?? 'GET';
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      /** @type {RequestInit} */
      const init = { method, headers };
      if (method !== 'GET' && method !== 'HEAD') init.body = await requestBody(request);

      const result = await fakeFetch(new Request(`${origin}${url.pathname}${url.search}`, init));
      const body = Buffer.from(await result.arrayBuffer());
      response.writeHead(result.status, {
        ...Object.fromEntries(result.headers),
        'Cache-Control': 'no-store',
        'Content-Length': String(body.byteLength),
      });
      response.end(body);
    },
  };
}

/** @param {import('node:http').IncomingMessage} request */
async function requestBody(request) {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
