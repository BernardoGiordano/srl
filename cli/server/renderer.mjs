/**
 * Render an artifact's pages in Node, without a browser. ADR-0162.
 *
 *   import { createRenderer } from '@srljs/cli/server/renderer.mjs';
 *
 *   const renderer = await createRenderer({ artifactRoot: 'dist/web', upstreams: ['/api/=http://127.0.0.1:8001'] });
 *   const response = await renderer.respond(request);
 *
 * The pages render in threads of their own, which `pool.mjs` runs. The browser globals
 * they need stay out of the server's process, and a page that never yields stops only its
 * thread. ADR-0165.
 */

import { readFile } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

import { rootRelative } from '@srljs/core/lib/core/foundation/paths.js';

import { PUBLIC, RENDERED_CACHE, fallbackDocument, isRemoteReport, readReport } from '../delivery/artifact-report.mjs';
import { within } from '../delivery/output-tree.mjs';
import { answered, composeDocument, emittedStylesheets } from '../delivery/prerender.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { PoolBusyError, renderPool } from './pool.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { PageRequest } from './page.mjs' */
/** @import { PageRender } from './worker.mjs' */

/** How long a page may take to settle. */
const PAGE_TIMEOUT_MS = 30_000;

/** The most threads a renderer starts by itself. */
const MAX_THREADS = 4;

/** How many pages may wait for a thread, which is under a second's work for one. */
const QUEUE = 128;

/** How many MB of heap a thread may use. */
const THREAD_MEMORY_MB = 256;

/** How many seconds a visitor is asked to wait when too many others do. */
const RETRY_AFTER_S = 5;

/** Request headers a page's reads repeat, so an upstream answers the visitor. */
const VISITOR_HEADERS = ['accept-language', 'authorization', 'cookie', 'sec-ch-prefers-color-scheme'];

/**
 * A renderer for one artifact.
 *
 * `upstreams` take the `<prefix>=<origin>` a build's `--proxy` takes. Pages read them with
 * the visitor's cookie and language, and can't write to them. ADR-0149.
 *
 * `threads` is how many threads may render, `queue` how many pages may wait for one, and
 * `memory` how many MB of heap each thread may use. ADR-0165.
 *
 * @param {{ artifactRoot: string, upstreams?: readonly (string | Upstream)[], timeout?: number | undefined } & RenderLimits} options
 */
export async function createRenderer({
  artifactRoot,
  upstreams = [],
  timeout = PAGE_TIMEOUT_MS,
  threads = defaultThreads(),
  queue = QUEUE,
  memory = THREAD_MEMORY_MB,
}) {
  for (const [name, value] of Object.entries({ timeout, threads, queue, memory })) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`render: ${name} must be a whole number above 0: ${String(value)}`);
  }
  const root = resolve(artifactRoot);
  const { report } = await readReport(root);
  if (isRemoteReport(report)) throw new Error(`render: ${root} is a Remote's artifact, which has no documents.`);
  const publicDir = join(root, PUBLIC);
  const shell = await readFile(within(root, fallbackDocument(report).path), 'utf8');
  const stylesheets = await emittedStylesheets(publicDir, report.security);
  const pool = renderPool(
    {
      publicDir,
      shell,
      entry: report.entry,
      chunks: report.chunks.map(({ path, imports }) => ({ path, imports })),
      upstreams: upstreams.map((upstream) => (typeof upstream === 'string' ? parseUpstream(upstream) : upstream)),
      isolated: false,
      recordReads: false,
      timeout,
    },
    { threads, queue, memory },
  );
  return {
    /**
     * Answer a navigation with its page.
     *
     * The status is the one the navigation ended with, and a URL that names nothing is a
     * 404 with the application's own page. A navigation that ends on another path or query
     * is a redirect. A page that fails is the fallback with a 500, which the browser can
     * still start. So is a page no thread had room for, with a 503 and a `Retry-After`. The
     * reason goes to the log and never into the response. ADR-0163.
     *
     * Once the request's signal aborts, its page ends and the call rejects as `fetch` does.
     *
     * @param {Request} request
     * @returns {Promise<Response>}
     */
    respond: (request) => respond(request, { report, shell, stylesheets, render: pool.render }),
    close: pool.close,
  };
}

/** @typedef {{ threads?: number | undefined, queue?: number | undefined, memory?: number | undefined }} RenderLimits */

/**
 * One thread for each core, up to four, and no more than one for each GB of memory. Each
 * holds the application, and the API often runs on the same machine.
 */
function defaultThreads() {
  const limit = process.constrainedMemory();
  const memory = limit > 0 ? Math.min(limit, totalmem()) : totalmem();
  return Math.max(1, Math.min(MAX_THREADS, availableParallelism(), Math.round(memory / 1024 ** 3)));
}

/**
 * @param {Request} request
 * @param {{ report: ShellArtifactReport, shell: string, stylesheets: ReadonlyMap<string, string>, render: (request: PageRequest, signal: AbortSignal) => Promise<PageRender> }} site
 * @returns {Promise<Response>}
 */
async function respond(request, { report, shell, stylesheets, render }) {
  const asked = new URL(request.url);
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': report.security.csp,
    'Cache-Control': RENDERED_CACHE,
    Vary: 'Accept-Language, Cookie, Sec-CH-Prefers-Color-Scheme',
    'Accept-CH': 'Sec-CH-Prefers-Color-Scheme',
  };
  /** @param {string} html @param {number} status @param {Record<string, string>} [more] */
  const page = (html, status, more) =>
    new Response(request.method === 'HEAD' ? null : html, { status, headers: { ...headers, ...more } });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  /** @type {PageRender} */
  let rendered;
  try {
    rendered = await render(
      {
        url: asked.href,
        headers: Object.fromEntries(
          VISITOR_HEADERS.flatMap((name) => {
            const value = request.headers.get(name);
            return value === null ? [] : [[name, value]];
          }),
        ),
      },
      request.signal,
    );
    const ended = new URL(rendered.url);

    // A browser never sends the hash, so a redirect that moved only the hash would repeat.
    if (rootRelative(ended) !== rootRelative(asked)) {
      // It names no origin, because behind a proxy `request.url` can hold one the visitor
      // doesn't use.
      const location = `${rootRelative(ended)}${ended.hash}`;
      return new Response(null, { status: 302, headers: { ...headers, Location: location } });
    }

    const { root, head, reads, attributes, status, reason } = rendered;
    if (reason !== null) console.error(`render: ${asked.pathname}: ${answered(status, reason)}.`);
    return page(composeDocument(shell, report, { root, head, reads, stylesheets, attributes }), status);
  } catch (error) {
    request.signal.throwIfAborted();
    console.error(`render: ${asked.pathname}: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof PoolBusyError) return page(shell, 503, { 'Retry-After': String(RETRY_AFTER_S) });
    return page(shell, 500);
  }
}
