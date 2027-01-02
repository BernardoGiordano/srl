/**
 * One thread of the pool in `pool.mjs`, which renders pages. ADR-0162.
 *
 * It runs an artifact's own chunks, from the copy `chunk-copy.mjs` writes, so a server
 * render executes what the browser executes.
 *
 * `startApplication` finds this thread under `Symbol.for('srl.server')` and hands its
 * spec over instead of starting. Each page then starts the application in a scope of its
 * own. ADR-0152.
 *
 * With `isolated`, each page loads the modules anew, as a browser does for each document,
 * so nothing an earlier page left in a module reaches a later one. Otherwise the thread
 * loads them once, before its first page, and only the scope keeps visitors apart. A
 * shared module evaluates outside any page, because it keeps what it read for every
 * visitor after the first.
 *
 * Node keeps a module that failed, and V8 keeps what an application never lets go. The
 * thread can undo neither, so it says that it is worn and the pool replaces it. ADR-0165.
 */

import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PerformanceObserver, constants } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import { parentPort, threadId, workerData } from 'node:worker_threads';

import {
  CLOCK_READ,
  HEAD_MARK,
  NAVIGATION_MEASURE,
  PageError,
  PageLeftError,
  ROUTER_MARK,
  SETTLED_FILE,
  admitCapture,
  documentLanguage,
  unsettled,
  watchClock,
  withNotes,
} from '../delivery/page-render.mjs';
import { PAGES_HOOK, askPages, holdRoutes } from '../delivery/page-list.mjs';
import { ELEMENTS, nodesWritten } from '../delivery/read-back.mjs';
import { asker } from '../delivery/render-record.mjs';
import { APPLICATION } from './chunk-copy.mjs';
import { registry } from './dom.mjs';
import { Page, currentPage, installGlobals, languagesOf, outsidePages } from './page.mjs';

/** @import { ArtifactChunk } from '../delivery/artifact-report.mjs' */
/** @import { RouteRead } from '../delivery/document-head.mjs' */
/** @import { PageListing } from '../delivery/page-list.mjs' */
/** @import { Ended, PageRender, PageRequest } from '../delivery/page-render.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { ServerElement } from './dom.mjs' */
/** @import { Site } from './page.mjs' */

/**
 * What the thread renders from. `upstreams` name their origin as text, because a `URL`
 * doesn't cross to a thread. `directory` holds the copy of the chunks, and `memory` is how
 * many MB of heap the thread may use, or null for as many as Node allows. The thread writes
 * the number of the page that runs to `ran`.
 *
 * @typedef {{
 *   publicDir: string,
 *   shell: string,
 *   csp: string,
 *   entry: string,
 *   chunks: ReadonlyArray<Pick<ArtifactChunk, 'path' | 'imports'>>,
 *   upstreams: ReadonlyArray<{ prefix: string, origin: string }>,
 *   isolated: boolean,
 *   recordReads: boolean,
 *   timeout: number,
 *   directory: string,
 *   memory: number | null,
 *   ran: Int32Array<SharedArrayBuffer>,
 * }} RenderJob
 */

/**
 * What the thread says to its pool. It is ready for pages, it couldn't load the
 * application, another thread should take over, a page is done, or it still turns. An
 * error crosses as its parts, because a class doesn't. `left` is where the page went.
 *
 * @typedef {{ loaded: true } | { failed: string } | { worn: true } | { beat: true }
 *   | { id: number, result: PageRender | PageListing, error?: undefined }
 *   | { id: number, result?: undefined, error: string, left: string | null, cookies: readonly string[] }} ThreadMessage
 */

/** What an application hands over. `source/lib/core/application/types.d.ts` types it. */
/** @typedef {import('@srljs/core/lib/core/application/types.js').ServedApplication} ServedApplication */

/** Where `startApplication` looks for a server, and a dynamic import for the thread. */
const SERVER = Symbol.for('srl.server');
const IMPORTED = Symbol.for('srl.imported');

const job = /** @type {RenderJob} */ (workerData);
const { settled } = /** @type {{ settled: (element: unknown) => Promise<void> }} */ (
  await import(pathToFileURL(SETTLED_FILE).href)
);

const upstreams = /** @type {Upstream[]} */ (
  job.upstreams.map(({ prefix, origin }) => ({ prefix, origin: new URL(origin) }))
);
/** @type {Site} */
const site = {
  publicDir: job.publicDir,
  shell: job.shell,
  csp: job.csp,
  upstreams,
  ask: job.recordReads ? asker(upstreams, documentLanguage(job.shell)) : null,
};
const chunkOf = new Map(job.chunks.map((chunk) => [chunk.path, chunk]));

/** How full the heap may stay before another thread takes over. V8 needs room to collect. */
const WORN_HEAP = 0.5;

/** @param {ThreadMessage} message */
function say(message) {
  parentPort?.postMessage(message);
}

installGlobals(site, job.ran);
Object.defineProperty(globalThis, IMPORTED, {
  value: (/** @type {string} */ path, /** @type {() => Promise<unknown>} */ load) => {
    currentPage().imported.add(path);
    if (job.isolated) return load();
    return outsidePages(() => {
      const loaded = load();
      if (!watched.has(path)) {
        watched.add(path);
        wornUnless(loaded);
      }
      return loaded;
    });
  },
});
Object.defineProperty(globalThis, Symbol.for(CLOCK_READ), {
  get: () => currentPage().clock,
  set: (read) => {
    currentPage().clock = Boolean(read);
  },
});
Object.defineProperty(globalThis, Symbol.for(PAGES_HOOK), {
  get: () => currentPage().asked,
  set: (asked) => {
    currentPage().asked = asked;
  },
});
if (job.recordReads) watchClock(CLOCK_READ);

/** The chunks whose evaluation this thread has watched. @type {Set<string>} */
const watched = new Set();

/**
 * A chunk that fails, or never finishes, does so for every later page.
 *
 * @param {Promise<unknown>} loaded
 */
function wornUnless(loaded) {
  const late = setTimeout(() => {
    say({ worn: true });
  }, job.timeout);
  late.unref();
  loaded.then(
    () => {
      clearTimeout(late);
    },
    () => {
      clearTimeout(late);
      say({ worn: true });
    },
  );
}

/**
 * Load the application's modules and wait for its spec.
 *
 * The entry module never finishes, because `startApplication` doesn't return here. What
 * an application does after it, such as registering a service worker, is a tab's.
 *
 * @param {string} directory Where the chunks are
 * @returns {Promise<ServedApplication>}
 */
async function load(directory) {
  const application = await new Promise((resolve, reject) => {
    Object.defineProperty(globalThis, SERVER, { value: { serve: resolve }, configurable: true });
    import(pathToFileURL(join(directory, job.entry)).href).then(
      () => {
        reject(new Error('its entry module ran without calling startApplication'));
      },
      (/** @type {unknown} */ error) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
  const served = /** @type {ServedApplication} */ (application);
  served.carry({
    getStore: () => currentPage().scope,
    run: (scope, body) => {
      currentPage().scope = scope;
      return body();
    },
    exit: (body) => (job.isolated ? body() : outsidePages(body)),
  });
  return served;
}

/** The chunks as the pool wrote them, which every page runs unless each loads its own. */
const chunks = join(job.directory, APPLICATION);

/** Load a copy of the chunks, because Node evaluates each file once. @param {string} directory */
async function loadAnew(directory) {
  await Promise.all(
    job.chunks.map(async ({ path }) => {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await copyFile(join(chunks, path), file);
    }),
  );
  return load(directory);
}

/** The application every page shares. @type {ServedApplication | null} */
let shared = null;

let copies = 0;

/** The pages under way, by the number the pool gave them. @type {Map<number, Page>} */
const pages = new Map();

/**
 * What a page is for. `limit` is how long it may take, and `work` runs in the page.
 *
 * @template T
 * @typedef {{ limit: number, work: (page: Page, application: ServedApplication) => Promise<T> }} Errand
 */

/**
 * @template T
 * @param {number} id
 * @param {PageRequest} request
 * @param {Errand<T>} errand
 * @returns {Promise<T>}
 */
async function open(id, request, { limit, work }) {
  if (job.isolated) registry.reset();
  const page = new Page(request, site, id);
  pages.set(id, page);
  const late = setTimeout(() => {
    page.fail(unsettled(limit, page.entries(ROUTER_MARK).length > 0));
  }, limit);
  copies += 1;
  const own = join(job.directory, `page-${String(threadId)}-${String(copies)}`);
  try {
    return await Promise.race([
      page.run(async () => {
        const application = shared ?? (await loadAnew(own));
        page.ended.throwIfAborted();
        return work(page, application);
      }),
      page.failed,
    ]);
  } catch (cause) {
    throw Object.assign(withNotes(cause, page), { cookies: page.cookies.received });
  } finally {
    // A timer holds its page until it fires.
    clearTimeout(late);

    pages.delete(id);
    page.close();

    // Elements that leave stop their effects, so the page can be collected. They leave a
    // page that has ended, so what they do as they go starts nothing.
    page.run(() => page.root.querySelector('app-root')?.remove());
    if (job.isolated) await rm(own, { recursive: true, force: true });
  }
}

/**
 * Start the application in its page.
 *
 * @param {Page} page
 * @param {ServedApplication} application
 */
async function start(page, application) {
  const scheme = page.headers['sec-ch-prefers-color-scheme']?.includes('dark') === true ? 'dark' : 'light';
  await application.start({
    get url() {
      return new URL(page.url);
    },
    get base() {
      return page.url.href;
    },
    languages: languagesOf(page),
    localStorage: page.localStorage,
    colorScheme: scheme,
    watchColorScheme: () => () => {},
    importMap: importMapOf(page),
    documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ (page.part('html'))),
  });
  page.started = true;
}

/**
 * Ask the application which pages it has. Its root attaches a router, which hands the routes
 * over.
 *
 * @param {Page} page
 * @param {ServedApplication} application
 * @returns {Promise<PageListing>}
 */
async function list(page, application) {
  holdRoutes(PAGES_HOOK);
  await start(page, application);
  registry.upgrade(page.root);
  const { lists, clock } = await askPages({ hook: PAGES_HOOK, clockRead: CLOCK_READ, timeout: job.timeout });
  return { lists, record: await recordOf(page, clock) };
}

/** What the page read, or null when the job records nothing. @param {Page} page @param {boolean} clock */
async function recordOf(page, clock) {
  return job.recordReads ? { clock, reads: await Promise.all(page.recorded.values()) } : null;
}

/**
 * @param {Page} page
 * @param {ServedApplication} application
 * @returns {Promise<PageRender>}
 */
async function render(page, application) {
  const html = page.part('html');
  const written = new Map(html.attributes.map(({ name, value }) => [name, value]));
  await start(page, application);
  // A component that writes here later writes again in the browser, as a dialog that locks
  // the scroll does.
  const style = html.getAttribute('style');
  registry.upgrade(page.root);

  const { failed, status, reason } = /** @type {Ended} */ (await page.entry(NAVIGATION_MEASURE));
  const root = page.root.querySelector('app-root');
  // A navigation that failed has no render to wait for, and its own error comes next.
  if (root !== null && !failed) await settled(root);

  const admitted = admitCapture({
    failed,
    status,
    reason,
    root: root === null ? null : root.outerHTML,
    nodes: root === null ? [] : nodesWritten(/** @type {Element} */ (/** @type {unknown} */ (root)), ELEMENTS),
    head: page.root.querySelectorAll(`head [${HEAD_MARK}]`).map(headTag),
    scripts: root?.querySelectorAll('script').length ?? 0,
  });
  return {
    url: page.url.href,
    status,
    reason,
    ...admitted,
    reads: [...scriptReads(page), ...page.reads],
    record: await recordOf(page, page.clock),
    attributes: html.attributes
      .map(({ name, value }) => ({ name, value: name === 'style' ? (style ?? '') : value }))
      .filter(({ name, value }) => value !== (written.get(name) ?? (name === 'style' ? '' : undefined))),
    cookies: page.cookies.received,
    logged: page.logged,
    unreachable: page.unreachable,
  };
}

/** @param {Page} page @returns {string | null} */
function importMapOf(page) {
  const map = page.root.querySelector('script[type="importmap"]');
  return map === null ? null : map.textContent;
}

/** @param {ServerElement} element */
function headTag(element) {
  return {
    name: element.localName,
    attrs: element.attributes.map(({ name, value }) => ({ name, value })),
    text: element.localName === 'title' ? (element.textContent ?? '') : null,
  };
}

/**
 * The chunks the page loaded, which are the ones it imported and what they import.
 *
 * @param {Page} page
 * @returns {RouteRead[]}
 */
function scriptReads(page) {
  /** @type {Set<string>} */
  const loaded = new Set();
  const queue = [...page.imported];
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (loaded.has(path)) continue;
    loaded.add(path);
    queue.push(...(chunkOf.get(path)?.imports ?? []));
  }
  return [...loaded].map((path) => ({ href: `/${path}`, as: 'script', vary: null }));
}

/**
 * What the pool asks, which is a page, the pages the application has, the end of a page its
 * visitor left, or a sign of life.
 *
 * @typedef {{ id: number, request: PageRequest, lists: boolean } | { leave: number } | { beat: true }} PoolMessage
 */

parentPort?.on('message', (/** @type {PoolMessage} */ message) => {
  if ('beat' in message) {
    say({ beat: true });
    return;
  }
  if ('leave' in message) {
    pages.get(message.leave)?.fail(new Error('its visitor left'));
    return;
  }
  const { id, request, lists } = message;
  // A page that lists keeps to the timeout twice, and says more than this limit would.
  const errand = lists ? { limit: 3 * job.timeout, work: list } : { limit: job.timeout, work: render };
  open(id, request, /** @type {Errand<PageRender | PageListing>} */ (errand)).then(
    (result) => {
      say({ id, result });
    },
    (/** @type {unknown} */ error) => {
      say({
        id,
        error: textOf(error),
        left: error instanceof PageLeftError ? error.href : null,
        cookies: error instanceof PageError ? error.cookies : [],
      });
    },
  );
});

/** @param {unknown} error */
function textOf(error) {
  return error instanceof Error ? error.message : String(error);
}

if (job.memory !== null) {
  const most = job.memory * 1024 * 1024 * WORN_HEAP;

  // Only what a whole collection leaves is held. The rest of the heap is garbage.
  new PerformanceObserver((list) => {
    const collections = /** @type {Array<{ detail?: { kind?: number } }>} */ (/** @type {unknown} */ (list.getEntries()));
    const whole = collections.some(({ detail }) => detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR);
    const { used_heap_size: heap, external_memory: buffers } = getHeapStatistics();
    if (whole && heap + buffers > most) say({ worn: true });
  }).observe({ entryTypes: ['gc'] });
}

if (job.isolated) {
  say({ loaded: true });
} else {
  outsidePages(() => load(chunks)).then(
    (application) => {
      shared = application;
      say({ loaded: true });
    },
    (/** @type {unknown} */ error) => {
      say({ failed: textOf(error) });
    },
  );
}
