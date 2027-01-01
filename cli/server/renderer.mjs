/**
 * Render an artifact's pages in Node, without a browser. ADR-0162.
 *
 *   import { createRenderer } from '@srljs/cli/server/renderer.mjs';
 *
 *   const renderer = await createRenderer({ artifactRoot: 'dist/web', upstreams: ['/api/=http://127.0.0.1:8001'] });
 *   const response = await renderer.respond(request);
 *
 * The pages render in a thread of their own. The browser globals they need stay out of
 * the server's process, and a page that never yields stops only the thread, which is then
 * replaced.
 */

import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

import { rootRelative } from '@srljs/core/lib/core/foundation/paths.js';

import { PUBLIC, fallbackDocument, isRemoteReport, readReport } from '../delivery/artifact-report.mjs';
import { within } from '../delivery/output-tree.mjs';
import { answered, composeDocument, emittedStylesheets } from '../delivery/prerender.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { PageRequest } from './page.mjs' */
/** @import { PageRender, RenderJob } from './worker.mjs' */

/** How long a page may take to settle. */
const PAGE_TIMEOUT_MS = 30_000;

/** How much longer a thread that doesn't answer may live, since a page can block it. */
const GRACE_MS = 2_000;

/** How many pages a thread renders before a new one replaces it, when each loads its modules anew. */
const PAGES_PER_THREAD = 20;

/** Request headers a page's reads repeat, so an upstream answers the visitor. */
const VISITOR_HEADERS = ['accept-language', 'authorization', 'cookie', 'sec-ch-prefers-color-scheme'];

/**
 * A thread that renders pages, started when the first one is asked for.
 *
 * @param {Omit<RenderJob, 'upstreams'> & { upstreams: readonly Upstream[] }} job
 */
export function renderThread(job) {
  /** @type {{ worker: Worker, rendered: number, directory: string | null, waiting: Map<number, { resolve: (render: PageRender) => void, reject: (error: Error) => void }> } | null} */
  let thread = null;
  let ids = 0;

  /** @param {Error} reason */
  const stop = async (reason) => {
    const stopped = thread;
    thread = null;
    if (stopped === null) return;
    for (const { reject } of stopped.waiting.values()) reject(reason);
    await stopped.worker.terminate();
    if (stopped.directory !== null) await rm(stopped.directory, { recursive: true, force: true });
  };

  const open = () => {
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { ...job, upstreams: job.upstreams.map(({ prefix, origin }) => ({ prefix, origin: origin.href })) },
      env: { NODE_ENV: 'production' },
    });
    // The thread alone doesn't keep the process alive. A render does, by its timer.
    worker.unref();
    /** @type {NonNullable<typeof thread>} */
    const opened = { worker, rendered: 0, directory: null, waiting: new Map() };
    worker.on('message', (/** @type {{ ready?: string, id: number, result?: PageRender, error?: string }} */ message) => {
      if (message.ready !== undefined) {
        opened.directory = message.ready;
        return;
      }
      const waiting = opened.waiting.get(message.id);
      opened.waiting.delete(message.id);
      if (message.result !== undefined) waiting?.resolve(message.result);
      else waiting?.reject(new Error(message.error));
    });
    worker.on('error', (error) => {
      for (const { reject } of opened.waiting.values()) reject(error instanceof Error ? error : new Error(String(error)));
      if (thread === opened) thread = null;
    });
    return opened;
  };

  return {
    /** @param {PageRequest} request @returns {Promise<PageRender>} */
    render: async (request) => {
      if (job.isolated && thread !== null && thread.rendered >= PAGES_PER_THREAD && thread.waiting.size === 0) {
        await stop(new Error('the thread was replaced'));
      }
      thread ??= open();
      const { worker, waiting } = thread;
      thread.rendered += 1;
      ids += 1;
      const id = ids;
      const late = setTimeout(() => {
        void stop(new Error(`the page did not answer within ${String(job.timeout + GRACE_MS)} ms`));
      }, job.timeout + GRACE_MS);
      try {
        return await new Promise((resolve, reject) => {
          waiting.set(id, { resolve, reject });
          worker.postMessage({ id, request });
        });
      } finally {
        clearTimeout(late);
      }
    },
    close: () => stop(new Error('the renderer closed')),
  };
}

/**
 * A renderer for one artifact.
 *
 * `upstreams` take the `<prefix>=<origin>` a build's `--proxy` takes. Pages read them with
 * the visitor's cookie and language, and can't write to them. ADR-0149.
 *
 * @param {{ artifactRoot: string, upstreams?: readonly (string | Upstream)[], timeout?: number }} options
 */
export async function createRenderer({ artifactRoot, upstreams = [], timeout = PAGE_TIMEOUT_MS }) {
  const root = resolve(artifactRoot);
  const { report } = await readReport(root);
  if (isRemoteReport(report)) throw new Error(`render: ${root} is a Remote's artifact, which has no documents.`);
  const publicDir = join(root, PUBLIC);
  const shell = await readFile(within(root, fallbackDocument(report).path), 'utf8');
  const stylesheets = await emittedStylesheets(publicDir, report.security);
  const thread = renderThread({
    publicDir,
    shell,
    entry: report.entry,
    chunks: report.chunks.map(({ path, imports }) => ({ path, imports })),
    upstreams: upstreams.map((upstream) => (typeof upstream === 'string' ? parseUpstream(upstream) : upstream)),
    isolated: false,
    recordReads: false,
    timeout,
  });
  return {
    /**
     * Answer a navigation with its page.
     *
     * The status is the one the navigation ended with, and a URL that names nothing is a
     * 404 with the application's own page. A navigation that ends on another path or query
     * is a redirect. A page that fails is the fallback with a 500, which the browser can
     * still start. The reason goes to the log and never into the response. ADR-0163.
     *
     * @param {Request} request
     * @returns {Promise<Response>}
     */
    respond: (request) => respond(request, { report, shell, stylesheets, render: thread.render }),
    close: thread.close,
  };
}

/**
 * @param {Request} request
 * @param {{ report: ShellArtifactReport, shell: string, stylesheets: ReadonlyMap<string, string>, render: (request: PageRequest) => Promise<PageRender> }} site
 * @returns {Promise<Response>}
 */
async function respond(request, { report, shell, stylesheets, render }) {
  const asked = new URL(request.url);
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': report.security.csp,
    // The page follows who asks, so no shared cache may keep it.
    'Cache-Control': 'private, no-store',
    Vary: 'Accept-Language, Cookie, Sec-CH-Prefers-Color-Scheme',
    'Accept-CH': 'Sec-CH-Prefers-Color-Scheme',
  };
  /** @param {string} html @param {number} status */
  const page = (html, status) => new Response(request.method === 'HEAD' ? null : html, { status, headers });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  /** @type {PageRender} */
  let rendered;
  try {
    rendered = await render({
      url: asked.href,
      headers: Object.fromEntries(
        VISITOR_HEADERS.flatMap((name) => {
          const value = request.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      ),
    });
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
    console.error(`render: ${asked.pathname}: ${error instanceof Error ? error.message : String(error)}`);
    return page(shell, 500);
  }
}
