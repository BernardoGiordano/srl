/**
 * The prerender document stage, and the Chrome it drives. ADR-0148. `srl prerender`
 * renders the same documents again after the build. ADR-0151.
 *
 * The stage serves the sealed fallback through the application origin and opens each
 * declared route in headless Chrome. It waits for the router's navigation measure,
 * then for the rendered tree to settle, and reads the live `<app-root>`. Each route's
 * document is the fallback's bytes with that element in place of the empty one, so the
 * head, the import map and the entry hints are the fallback's own.
 *
 * Every route is read before any document is written, so the origin answers every
 * navigation with the fallback.
 *
 * A page's reads reach an API through the forwarding rule `srl serve --proxy` uses,
 * with GET and HEAD only, so a prerender never writes. ADR-0149.
 *
 * Chrome is driven through `puppeteer-core` and found by `chrome-launcher`. Both are
 * optional peers of the toolchain and load only when a build prerenders.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { format } from 'node:util';

import { forwarding, upstreamFor } from '../origin/forwarding.mjs';
import { send, serveOrigin } from '../origin/index.mjs';
import { LIB } from '../package/interface.mjs';
import { PUBLIC, documentPath, isDocumentRoute } from './artifact-report.mjs';
import { within, writeWithin } from './output-tree.mjs';
import { WORKER } from './service-worker.mjs';

/** @import { ArtifactDocument } from './artifact-report.mjs' */
/** @import { DocumentStage, ServableArtifact } from './build.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */

/**
 * The router's measure name. Repeated because the stage reads the page's timeline,
 * and importing the router would load the browser runtime into Node. A rename that
 * misses this line makes every prerender time out.
 */
const NAVIGATION_MEASURE = 'srl:navigation';

/** Where the prerender origin serves the settle helper the page imports. */
const SETTLED_URL = '/__srl-prerender/settled.js';

/** The library's own settle helper. ADR-0079. */
const SETTLED_FILE = join(LIB, 'core', 'elements', 'settled.js');

/** How long one route may take to settle before the build fails. */
const ROUTE_TIMEOUT_MS = 30_000;

/** The fallback's empty root, which each route's render replaces. */
const EMPTY_ROOT = '<app-root></app-root>';

/**
 * @typedef {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, url: URL) => Promise<boolean>} PrerenderRoute
 *
 * `upstreams` forwards a page's reads under each prefix, as `--proxy` does. `route`
 * is an origin `route` hook for any other request beyond the artifact, consulted
 * before the upstreams and the artifact's files.
 * @typedef {{ timeout?: number, upstreams?: ReadonlyArray<Upstream>, route?: PrerenderRoute }} PrerenderOptions
 */

/**
 * A document stage that prerenders `routes`. The returned documents are the fallback
 * first, then one per route in the order given.
 *
 * @param {readonly string[]} routes
 * @param {PrerenderOptions} [options]
 * @returns {DocumentStage}
 */
export function prerenderStage(routes, options = {}) {
  return async (artifact) => {
    /** @type {ArtifactDocument[]} */
    const documents = [artifact.fallback];
    for (const { path, route, html } of await renderDocuments(routes, artifact, options)) {
      await writeWithin(artifact.root, path, html);
      documents.push({ path, route, fallback: false });
    }
    return documents;
  };
}

/**
 * The document of each route in order, rendered from a servable artifact. It writes
 * nothing, so a route that fails leaves no document of another behind.
 *
 * `artifact.documents` names the documents the artifact already holds, which a build's
 * own stage has none of. Their directories may be rendered into again.
 *
 * @param {readonly string[]} routes
 * @param {ServableArtifact & { documents?: readonly ArtifactDocument[] }} artifact
 * @param {PrerenderOptions} [options]
 * @returns {Promise<Array<{ route: string, path: string, html: string }>>}
 */
export async function renderDocuments(routes, { root, fallback, csp, documents = [] }, options = {}) {
  const upstreams = options.upstreams ?? [];
  const publicDir = join(root, PUBLIC);
  await admitRoutes(routes, publicDir, upstreams, documents);
  const shell = await readFile(within(root, fallback.path), 'utf8');
  if (shell.split(EMPTY_ROOT).length !== 2) {
    throw new Error(`${fallback.path} must hold one empty ${EMPTY_ROOT}.`);
  }

  const renders = await renderRoutes(routes, {
    publicDir,
    shell,
    documents: new Set(documents.map((document) => document.route)),
    fallbackFile: within(root, fallback.path),
    csp,
    timeout: options.timeout ?? ROUTE_TIMEOUT_MS,
    respond: options.route ?? (() => Promise.resolve(false)),
    upstreams,
    lang: /<html\b[^>]*\slang="([^"]+)"/u.exec(shell)?.[1] ?? null,
  });
  return [...renders].map(([route, render]) => ({
    route,
    path: documentPath(route),
    html: shell.split(EMPTY_ROOT).join(render),
  }));
}

/**
 * Refuse a route list the artifact can't serve, before Chrome starts.
 *
 * `/` is the fallback, which stays empty because it answers every URL no document
 * names. A first segment that names a file or directory the build emits would put a
 * document inside it, or collide with the worker written after this stage. A
 * forwarded path belongs to the upstream, so the page never loads there.
 *
 * @param {readonly string[]} routes
 * @param {string} publicDir
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {readonly ArtifactDocument[]} documents the documents already in `publicDir`
 */
async function admitRoutes(routes, publicDir, upstreams, documents) {
  const taken = new Set([...(await readdir(publicDir)), WORKER]);
  for (const { route } of documents) taken.delete(route.split('/')[1] ?? '');
  const seen = new Set();
  for (const route of routes) {
    if (route === '/') {
      throw new Error('prerender: / is the fallback document, which stays empty.');
    }
    if (!isDocumentRoute(route)) {
      throw new Error(
        `prerender: ${route} is not a plain path. Each segment is lowercase letters, digits, ` +
          'dots, dashes or underscores, and the path stays outside /assets/.',
      );
    }
    const first = route.split('/')[1] ?? '';
    if (taken.has(first)) {
      throw new Error(`prerender: ${route} would sit inside /${first}, which the build emits.`);
    }
    const upstream = upstreamFor(route, upstreams);
    if (upstream !== null) {
      throw new Error(`prerender: ${route} is forwarded to ${upstream.origin.origin}, so it has no document.`);
    }
    if (seen.has(route)) throw new Error(`prerender: ${route} is listed twice.`);
    seen.add(route);
  }
}

/**
 * Open each route in Chrome and return its rendered `<app-root>`.
 *
 * `lang` is the fallback's `<html lang>`. Each page reads it as the visitor's only
 * language, so the render agrees with the document it is written into rather than
 * with the machine that built it.
 *
 * The routes render one at a time, so `unreachable` holds only the current route's
 * failed forwards.
 *
 * `documents` are the routes the artifact already holds a document for. The origin
 * answers those with `shell`, the fallback's bytes, because a directory on disk would
 * otherwise answer with its own document and the page would start on an old render.
 *
 * @param {readonly string[]} routes
 * @param {{ publicDir: string, shell: string, documents: ReadonlySet<string>, fallbackFile: string, csp: string, timeout: number, respond: PrerenderRoute, upstreams: ReadonlyArray<Upstream>, lang: string | null }} options
 * @returns {Promise<Map<string, string>>}
 */
async function renderRoutes(
  routes,
  { publicDir, shell, documents, fallbackFile, csp, timeout, respond, upstreams, lang },
) {
  const settledModule = await readFile(SETTLED_FILE);
  /** @type {string[]} */
  const unreachable = [];
  const forwards = forwarding(upstreams, {
    readOnly: true,
    log: (line, ...values) => unreachable.push(format(line, ...values).trim().replace(/\s+/gu, ' ')),
  });
  const origin = await serveOrigin({
    mounts: [['/', publicDir]],
    fallback: fallbackFile,
    headers: (_pathname, file) => ({
      'Cache-Control': 'no-store',
      ...(file === fallbackFile ? { 'Content-Security-Policy': csp } : {}),
    }),
    route: async (request, response, url) => {
      if (url.pathname === SETTLED_URL) {
        send(response, { type: 'text/javascript; charset=utf-8', body: settledModule });
        return true;
      }
      if (documents.has(url.pathname)) {
        send(response, {
          type: 'text/html; charset=utf-8',
          body: Buffer.from(shell),
          headers: { 'Content-Security-Policy': csp },
        });
        return true;
      }
      return (await respond(request, response, url)) || forwards.route(request, response, url);
    },
  });
  /** @type {import('puppeteer-core').Browser | undefined} */
  let browser;
  try {
    browser = await launchChrome(origin.url);
    /** @type {Map<string, string>} */
    const renders = new Map();
    for (const route of routes) {
      unreachable.length = 0;
      const url = `${origin.url}${route}`;
      renders.set(route, await renderRoute(browser, url, route, { timeout, lang, unreachable }));
    }
    return renders;
  } finally {
    await browser?.close();
    await origin.close();
  }
}

/**
 * One route in a fresh browser context, so no route reads another's storage. The
 * first uncaught error in the page fails the route, as the timeout does. A failure
 * names any upstream that didn't answer, because a page that saw a 502 reports only
 * a failed navigation.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {string} url
 * @param {string} route
 * @param {{ timeout: number, lang: string | null, unreachable: readonly string[] }} options
 * @returns {Promise<string>}
 */
async function renderRoute(browser, url, route, { timeout, lang, unreachable }) {
  const context = await browser.createBrowserContext();
  /** @type {string[]} */
  const logged = [];
  /** @type {(error: Error) => void} */
  let fail = () => {};
  /** @type {Promise<never>} */
  const failed = new Promise((_resolve, reject) => {
    fail = reject;
  });
  // A failure after the capture has nobody racing it.
  failed.catch(() => undefined);
  const timer = setTimeout(() => {
    fail(new Error(`no navigation settled within ${String(timeout)} ms`));
  }, timeout);
  try {
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      fail(new Error(`the page threw ${error instanceof Error ? error.message : String(error)}`));
    });
    page.on('console', (message) => {
      if (message.type() === 'error') logged.push(message.text());
    });
    if (lang !== null) {
      const session = await page.createCDPSession();
      await session.send('Network.setUserAgentOverride', {
        userAgent: await browser.userAgent(),
        acceptLanguage: lang,
      });
      await session.send('Emulation.setLocaleOverride', { locale: lang });
    }
    const capture = await Promise.race([
      page
        .goto(url, { waitUntil: 'load', timeout })
        .then(() => page.evaluate(captureRoot, NAVIGATION_MEASURE, SETTLED_URL)),
      failed,
    ]);
    return admitCapture(route, capture);
  } catch (cause) {
    const notes = [
      ...(logged.length === 0 ? [] : [`The console logged: ${logged.join(' | ')}.`]),
      ...(unreachable.length === 0 ? [] : [`No upstream answered: ${unreachable.join(' | ')}.`]),
    ];
    throw new Error(
      [`prerender: ${route}: ${cause instanceof Error ? cause.message : String(cause)}.`, ...notes].join(' '),
      { cause },
    );
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

/**
 * @typedef {{ failed: boolean, path: string, root: string | null, scripts: number }} Capture
 */

/**
 * Runs in the page. Waits for the newest navigation's measure, then for the root and
 * everything it rendered, and reads the root back.
 *
 * @param {string} measure
 * @param {string} settledUrl
 * @returns {Promise<Capture>}
 */
async function captureRoot(measure, settledUrl) {
  /** @type {{ failed: boolean }} */
  const detail = await new Promise((resolve) => {
    const observer = new PerformanceObserver((list) => {
      const entry = /** @type {PerformanceMeasure | undefined} */ (list.getEntriesByName(measure)[0]);
      if (entry === undefined) return;
      observer.disconnect();
      resolve(entry.detail);
    });
    observer.observe({ type: 'measure', buffered: true });
  });
  const root = document.querySelector('app-root');
  if (root !== null) {
    const { settled } = /** @type {{ settled: (element: Element) => Promise<void> }} */ (
      await import(settledUrl)
    );
    await settled(root);
  }
  return {
    failed: detail.failed,
    path: location.pathname,
    root: root?.outerHTML ?? null,
    scripts: root?.querySelectorAll('script').length ?? 0,
  };
}

/**
 * The route's render, or a refusal when the page did not draw this route.
 *
 * @param {string} route
 * @param {Capture} capture
 * @returns {string}
 */
function admitCapture(route, capture) {
  if (capture.failed) throw new Error('its navigation failed');
  if (capture.path !== route) {
    throw new Error(`it redirected to ${capture.path}, so it has no document of its own`);
  }
  if (capture.root === null) throw new Error('the page has no <app-root>');
  if (capture.scripts > 0) throw new Error('its render holds a <script>');
  return capture.root;
}

/**
 * A headless Chrome that resolves only `origin`'s host and reaches nothing else.
 *
 * `CHROME_PATH` names the executable. Without it, the first installation
 * `chrome-launcher` finds is used.
 *
 * @param {string} origin
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
export async function launchChrome(origin) {
  const { Launcher, puppeteer } = await chromeDriver();
  const executablePath = process.env.CHROME_PATH ?? Launcher.getInstallations()[0];
  if (executablePath === undefined || executablePath === '') {
    throw new Error('No Chrome installation found. Set CHROME_PATH to a Chrome executable.');
  }
  const host = new URL(origin).hostname;
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${host}`,
      '--proxy-server=http://127.0.0.1:1',
      `--proxy-bypass-list=${host}`,
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
}

/** The two optional peers, or a refusal that names them. */
async function chromeDriver() {
  try {
    const [{ Launcher }, { default: puppeteer }] = await Promise.all([
      import('chrome-launcher'),
      import('puppeteer-core'),
    ]);
    return { Launcher, puppeteer };
  } catch (cause) {
    throw new Error(
      'Driving Chrome needs puppeteer-core and chrome-launcher. Install the versions ' +
        '@srljs/cli names as peers.',
      { cause },
    );
  }
}
