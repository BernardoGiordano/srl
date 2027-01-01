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

import { admitCapture, documentLanguage, unsettled, watchClock, withNotes } from '../delivery/prerender.mjs';
import { asker } from '../delivery/render-record.mjs';
import { LIB } from '../package/interface.mjs';
import { APPLICATION } from './chunk-copy.mjs';
import { registry } from './dom.mjs';
import { Page, currentPage, installGlobals, languagesOf, outsidePages } from './page.mjs';

/** @import { ArtifactChunk } from '../delivery/artifact-report.mjs' */
/** @import { HeadTag, RouteRead } from '../delivery/document-head.mjs' */
/** @import { Ended } from '../delivery/prerender.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { ServerElement } from './dom.mjs' */
/** @import { PageRequest, Site } from './page.mjs' */

/**
 * What the thread renders from. `upstreams` name their origin as text, because a `URL`
 * doesn't cross to a thread. `directory` holds the copy of the chunks, and `memory` is how
 * many MB of heap the thread may use, or null for as many as Node allows. The thread writes
 * the number of the page that runs to `ran`.
 *
 * @typedef {{
 *   publicDir: string,
 *   shell: string,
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
 * application, another thread should take over, a page is done, or it still turns.
 *
 * @typedef {{ loaded: true } | { failed: string } | { worn: true } | { beat: true }
 *   | { id: number, result: PageRender, error?: undefined }
 *   | { id: number, result?: undefined, error: string }} ThreadMessage
 */

/**
 * A render the router finished, with what the page asked for.
 *
 * `url` is where the navigation ended, which is another path when a guard or a redirect
 * sent the visitor on. `status` and `reason` are the router's own `NavigationOutcome`, and
 * the reason is for the log alone. `attributes` are what startup wrote on `<html>`, such
 * as the language and the theme.
 *
 * @typedef {{
 *   url: string,
 *   status: number,
 *   reason: string | null,
 *   root: string,
 *   head: HeadTag[],
 *   attributes: Array<{ name: string, value: string }>,
 *   reads: RouteRead[],
 *   record: import('../delivery/render-record.mjs').DocumentRecord | null,
 * }} PageRender
 */

/** What an application hands over. `source/lib/core/application/types.d.ts` types it. */
/** @typedef {import('@srljs/core/lib/core/application/types.js').ServedApplication} ServedApplication */

/** The router's measure and the library's marks. Repeated as `prerender.mjs` does. */
const NAVIGATION_MEASURE = 'srl:navigation';
const ROUTER_MARK = 'srl:router';
const HEAD_MARK = 'data-srl-head';
const CLOCK_READ = 'srl.prerender.clock';
const SERVER = Symbol.for('srl.server');
const IMPORTED = Symbol.for('srl.imported');

const job = /** @type {RenderJob} */ (workerData);
const { settled } = /** @type {{ settled: (element: unknown) => Promise<void> }} */ (
  await import(pathToFileURL(join(LIB, 'core', 'elements', 'settled.js')).href)
);

const upstreams = /** @type {Upstream[]} */ (
  job.upstreams.map(({ prefix, origin }) => ({ prefix, origin: new URL(origin) }))
);
/** @type {Site} */
const site = {
  publicDir: job.publicDir,
  shell: job.shell,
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
 * @param {number} id
 * @param {PageRequest} request
 * @returns {Promise<PageRender>}
 */
async function render(id, request) {
  if (job.isolated) registry.reset();
  const page = new Page(request, site, id);
  pages.set(id, page);
  const late = setTimeout(() => {
    page.fail(unsettled(job.timeout, page.entries(ROUTER_MARK).length > 0));
  }, job.timeout);
  copies += 1;
  const own = join(job.directory, `page-${String(threadId)}-${String(copies)}`);
  try {
    return await Promise.race([
      page.run(async () => {
        const application = shared ?? (await loadAnew(own));
        page.ended.throwIfAborted();
        return start(page, application);
      }),
      page.failed,
    ]);
  } catch (cause) {
    throw withNotes(cause, page);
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
 * @param {Page} page
 * @param {ServedApplication} application
 * @returns {Promise<PageRender>}
 */
async function start(page, application) {
  const html = page.part('html');
  const written = new Map(html.attributes.map(({ name, value }) => [name, value]));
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
    documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ (html)),
  });
  page.started = true;
  registry.upgrade(page.root);

  const { failed, status, reason } = /** @type {Ended} */ (await page.entry(NAVIGATION_MEASURE));
  const root = page.root.querySelector('app-root');
  // A navigation that failed has no render to wait for, and its own error comes next.
  if (root !== null && !failed) await settled(root);

  const path = page.url.pathname;
  const admitted = admitCapture(path, {
    failed,
    status,
    reason,
    path,
    root: root === null ? null : root.outerHTML,
    head: page.root.querySelectorAll(`head [${HEAD_MARK}]`).map(headTag),
    scripts: root?.querySelectorAll('script').length ?? 0,
    clock: page.clock,
    losses: [],
  });
  return {
    url: page.url.href,
    status,
    reason,
    ...admitted,
    attributes: html.attributes
      .filter(({ name, value }) => written.get(name) !== value)
      .map(({ name, value }) => ({ name, value })),
    reads: [...scriptReads(page), ...page.reads],
    record: job.recordReads ? { clock: page.clock, reads: await Promise.all(page.recorded.values()) } : null,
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
 * What the pool asks, which is a page, the end of one its visitor left, or a sign of life.
 *
 * @typedef {{ id: number, request: PageRequest } | { leave: number } | { beat: true }} PoolMessage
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
  const { id, request } = message;
  render(id, request).then(
    (result) => {
      say({ id, result });
    },
    (/** @type {unknown} */ error) => {
      say({ id, error: textOf(error) });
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
