/**
 * The thread that renders pages. ADR-0162.
 *
 * It runs an artifact's own chunks, so a server render executes what the browser
 * executes. The chunks are copied to a temporary directory first, because Node loads a
 * module by its file. In the copy, `import.meta.url` is the URL the page knows the chunk
 * by, and each dynamic import goes through this thread, which notes the chunk it names
 * for the document's head.
 *
 * `startApplication` finds this thread under `Symbol.for('srl.server')` and hands its
 * spec over instead of starting. Each page then starts the application in a scope of its
 * own. ADR-0152.
 *
 * With `isolated`, each page loads the modules anew, as a browser does for each document,
 * so nothing an earlier page left in a module reaches a later one. Otherwise every page
 * shares one copy, and only the scope keeps visitors apart. A shared module evaluates
 * outside any page, because it keeps what it read for every visitor after the first.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

import { admitCapture, documentLanguage, unsettled, watchClock, withNotes } from '../delivery/prerender.mjs';
import { asker } from '../delivery/render-record.mjs';
import { within } from '../delivery/output-tree.mjs';
import { LIB } from '../package/interface.mjs';
import { registry } from './dom.mjs';
import { MODULE_ORIGIN, Page, currentPage, installGlobals, languagesOf, outsidePages } from './page.mjs';

/** @import { ArtifactChunk } from '../delivery/artifact-report.mjs' */
/** @import { HeadTag, RouteRead } from '../delivery/document-head.mjs' */
/** @import { Ended } from '../delivery/prerender.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { ServerElement } from './dom.mjs' */
/** @import { PageRequest, Site } from './page.mjs' */

/**
 * What the thread renders from. `upstreams` name their origin as text, because a `URL`
 * doesn't cross to a thread.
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
 * }} RenderJob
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

/** Each chunk's source, ready to run here. */
const sources = await Promise.all(
  job.chunks.map(async ({ path }) => [path, prepared(path, await readFile(within(job.publicDir, path), 'utf8'))]),
);

/** Where the copies go. The parent removes it, because a thread that is stopped runs no cleanup. */
const directory = await mkdtemp(join(tmpdir(), 'srl-render-'));

installGlobals(site);
Object.defineProperty(globalThis, IMPORTED, {
  value: (/** @type {string} */ path, /** @type {() => Promise<unknown>} */ load) => {
    currentPage().imported.add(path);
    return job.isolated ? load() : outsidePages(load);
  },
});
Object.defineProperty(globalThis, Symbol.for(CLOCK_READ), {
  get: () => currentPage().clock,
  set: (read) => {
    currentPage().clock = Boolean(read);
  },
});
if (job.recordReads) watchClock(CLOCK_READ);

/**
 * A chunk as Node runs it.
 *
 * @param {string} path
 * @param {string} source
 */
function prepared(path, source) {
  return source
    .replaceAll('import.meta.url', JSON.stringify(`${MODULE_ORIGIN}/${path}`))
    .replace(/\bimport\(\s*([`'"])(\.{1,2}\/[^`'"]+\.js)\1\s*\)/gu, (whole, _quote, specifier) => {
      const named = new URL(String(specifier), `${MODULE_ORIGIN}/${path}`).pathname.slice(1);
      if (!chunkOf.has(named)) return whole;
      return `globalThis[Symbol.for('srl.imported')](${JSON.stringify(named)},()=>${whole})`;
    });
}

let copies = 0;

/**
 * Load the application's modules and wait for its spec.
 *
 * The entry module never finishes, because `startApplication` doesn't return here. What
 * an application does after it, such as registering a service worker, is a tab's.
 *
 * @returns {Promise<{ application: ServedApplication, unload: () => Promise<void> }>}
 */
async function load() {
  copies += 1;
  const copy = join(directory, String(copies));
  await mkdir(copy);
  await writeFile(join(copy, 'package.json'), '{"type":"module"}');
  await Promise.all(
    sources.map(async ([path, source]) => {
      const file = within(copy, String(path));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, String(source));
    }),
  );
  const application = await new Promise((resolve, reject) => {
    Object.defineProperty(globalThis, SERVER, { value: { serve: resolve }, configurable: true });
    import(pathToFileURL(join(copy, job.entry)).href).then(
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
  });
  return { application: served, unload: () => rm(copy, { recursive: true, force: true }) };
}

const shared = job.isolated ? null : outsidePages(load);
shared?.catch(() => undefined);

/**
 * @param {PageRequest} request
 * @returns {Promise<PageRender>}
 */
async function render(request) {
  if (job.isolated) registry.reset();
  const page = new Page(request, site);
  const late = setTimeout(() => {
    page.fail(unsettled(job.timeout, page.entries(ROUTER_MARK).length > 0));
  }, job.timeout);
  /** @type {(() => Promise<void>) | undefined} */
  let unload;
  try {
    return await Promise.race([
      page.run(async () => {
        const loaded = await (shared ?? load());
        if (job.isolated) unload = loaded.unload;
        return start(page, loaded.application);
      }),
      page.failed,
    ]);
  } catch (cause) {
    throw withNotes(cause, page);
  } finally {
    // A timer holds its page until it fires.
    clearTimeout(late);

    page.close();

    // Elements that leave stop their effects, so the page can be collected. They leave a
    // page that has ended, so what they do as they go starts nothing.
    page.run(() => page.root.querySelector('app-root')?.remove());
    await unload?.();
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

/** Pages render one after another when each loads its own modules. */
let turn = Promise.resolve();

parentPort?.on('message', (/** @type {{ id: number, request: PageRequest }} */ { id, request }) => {
  const answer = () =>
    render(request).then(
      (result) => {
        parentPort?.postMessage({ id, result });
      },
      (/** @type {unknown} */ error) => {
        parentPort?.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
      },
    );
  if (job.isolated) turn = turn.then(answer);
  else void answer();
});
parentPort?.postMessage({ ready: directory });
