/**
 * The prerender document stage, and the Chrome it drives. ADR-0148. `srl prerender`
 * renders the same documents again after the build. ADR-0151.
 *
 * The stage serves the sealed fallback through the application origin and opens each
 * declared route in headless Chrome, several at once. ADR-0160. It waits for the router's navigation measure,
 * then for the rendered tree to settle, and reads the live `<app-root>`. Each route's
 * document is the fallback with that element in place of the empty one. Its import map
 * is the fallback's, and its head names what the page requested on the way. ADR-0153.
 * Its title and `<meta>` tags are the ones the router wrote for the route. ADR-0157.
 *
 * Every route is read before any document is written, so the origin answers every
 * navigation with the fallback. A route that fails doesn't stop the others, and neither
 * does one that answers 400 or above, which gets no document. ADR-0163.
 * `renderDocuments` returns each route's outcome, and the build's stage fails when any
 * route did. ADR-0151.
 *
 * A page's reads reach an API through the forwarding rule `srl serve --proxy` uses,
 * with GET and HEAD only, so a prerender never writes. ADR-0149.
 *
 * With `recordReads`, each document comes with its render record: the answers its
 * page read through an upstream, and whether the page read the clock. ADR-0155.
 *
 * Chrome is driven through `puppeteer-core` and found by `chrome-launcher`. Both are
 * optional peers of the toolchain and load only when a build prerenders.
 */

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'node:util';

import { rootRelative } from '@srljs/core/lib/core/foundation/paths.js';

import { formatLine, warning } from '../diagnostics/index.mjs';
import { forwarding, upstreamFor } from '../origin/forwarding.mjs';
import { send, serveOrigin } from '../origin/index.mjs';
import { LIB } from '../package/interface.mjs';
import { PUBLIC, documentPath, isDocumentRoute } from './artifact-report.mjs';
import { withRouteHead } from './document-head.mjs';
import { within, writeWithin } from './output-tree.mjs';
import { asker, isPageRead, recordedHeaders } from './render-record.mjs';
import { WORKER } from './service-worker.mjs';

/** @import { ArtifactDocument, ArtifactSecurity } from './artifact-report.mjs' */
/** @import { DocumentStage, ServableArtifact } from './build.mjs' */
/** @import { HeadFacts, HeadTag, RouteHead, RouteRead } from './document-head.mjs' */
/** @import { Ask, DocumentRecord, RecordedRead } from './render-record.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */

/**
 * The router's measure name. Repeated because the stage reads the page's timeline,
 * and importing the router would load the browser runtime into Node. A rename that
 * misses this line makes every prerender time out.
 */
const NAVIGATION_MEASURE = 'srl:navigation';

/** The mark the router leaves once it is attached. Repeated likewise. */
const ROUTER_MARK = 'srl:router';

/** Where the prerender origin serves the settle helper the page imports. */
const SETTLED_URL = '/__srl-prerender/settled.js';

/** The library's own settle helper. ADR-0079. */
const SETTLED_FILE = join(LIB, 'core', 'elements', 'settled.js');

/** How long one route may take to settle before the build fails. */
const ROUTE_TIMEOUT_MS = 30_000;

/** How long a page that ran out of time has to say whether it has a router. */
const LAST_WORD_MS = 1_000;

/**
 * How many routes render in one tab before a new one replaces it. A tab's process grows
 * with each route it loads.
 */
const ROUTES_PER_TAB = 10;

/**
 * How many routes a build renders at once by default, on a machine with as many cores.
 * A build often reads an API over a network, and the wait for its answers overlaps.
 */
const BUILD_CONCURRENCY = 4;

/** Where every prerender origin listens, and the one host Chrome resolves. */
const HOST = '127.0.0.1';

/** The fallback's empty root, which each route's render replaces. */
const EMPTY_ROOT = '<app-root></app-root>';

/** The page's flag for a read of the wall clock, under `Symbol.for`. */
const CLOCK_READ = 'srl.prerender.clock';

/** The mark the library leaves for each thing a takeover lost. Repeated likewise. */
const TAKEOVER_MARK = 'srl:takeover';

/**
 * The attribute the router's head module marks each element it wrote with. Repeated
 * for the reason `NAVIGATION_MEASURE` is.
 */
const HEAD_MARK = 'data-srl-head';

/** The attributes each element the head module writes may carry. */
const HEAD_ATTRIBUTES = new Map([
  ['title', new Set([HEAD_MARK])],
  ['meta', new Set(['name', 'property', 'content', HEAD_MARK])],
]);

/**
 * @typedef {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, url: URL) => Promise<boolean>} PrerenderRoute
 *
 * `upstreams` forwards a page's reads under each prefix, as `--proxy` does. `route`
 * is an origin `route` hook for any other request beyond the artifact, consulted
 * before the upstreams and the artifact's files. `recordReads` gives each document
 * its render record, which asks each read once more and watches the page's clock.
 * `concurrency` is how many routes render at once, one unless given. `checkTakeover`
 * loads each finished document once and reports what its takeover lost. `renderer` is what
 * runs the pages, Chrome unless given. Node takes no `route` hook, renders one route at a
 * time, and can't check a takeover. ADR-0162.
 * @typedef {{ renderer?: 'chrome' | 'node', timeout?: number, upstreams?: ReadonlyArray<Upstream>, route?: PrerenderRoute, recordReads?: boolean, concurrency?: number, checkTakeover?: boolean }} PrerenderOptions
 */

/**
 * One route's render. A route that failed has no `html` or `record`, and `error` says
 * why. `status` is what a server answers the page with, and is null when the page never
 * got to its answer. `losses` is what the document showed that the live page didn't keep,
 * when the takeover was checked.
 *
 * @typedef {{ route: string, path: string, html: string, record: DocumentRecord | null, losses: readonly string[], status: number, error: null }
 *   | { route: string, path: string, html: null, record: null, losses: readonly string[], status: number | null, error: string }} RouteOutcome
 */

/**
 * A document stage that prerenders `routes`. The returned documents are the fallback
 * first, then one per route in the order given. A route that fails fails the build,
 * which names every route that did. Several routes render at once unless `options` says
 * otherwise. ADR-0160. A document whose takeover loses something ships with a warning.
 * ADR-0161.
 *
 * @param {readonly string[]} routes
 * @param {PrerenderOptions} [options]
 * @returns {DocumentStage}
 */
export function prerenderStage(routes, options = {}) {
  return async (artifact) => {
    const outcomes = await renderDocuments(routes, artifact, {
      checkTakeover: true,
      ...options,
      concurrency: options.concurrency ?? Math.min(BUILD_CONCURRENCY, availableParallelism()),
    });
    const rendered = outcomes.flatMap((outcome) => (outcome.error === null ? [outcome] : []));
    if (rendered.length < outcomes.length) {
      const failures = outcomes.flatMap(({ route, error }) => (error === null ? [] : [`prerender: ${route}: ${error}`]));
      throw new Error(failures.join('\n'));
    }
    for (const { route, losses } of rendered) {
      for (const loss of losses) console.warn(formatLine(warning('runtime/takeover', `${route}: ${loss}`)));
    }
    /** @type {ArtifactDocument[]} */
    const documents = [artifact.fallback];
    for (const { path, route, html } of rendered) {
      await writeWithin(artifact.root, path, html);
      documents.push({ path, route, fallback: false });
    }
    return documents;
  };
}

/**
 * Each route's document in order, rendered from a servable artifact, or why the route
 * failed. A route that fails doesn't stop the others. Nothing is written, so the caller
 * decides what a failure leaves behind.
 *
 * `artifact.documents` names the documents the artifact already holds, which a build's
 * own stage has none of. Their directories may be rendered into again.
 *
 * @param {readonly string[]} routes
 * @param {ServableArtifact & { documents?: readonly ArtifactDocument[] }} artifact
 * @param {PrerenderOptions} [options]
 * @returns {Promise<RouteOutcome[]>}
 */
export async function renderDocuments(routes, artifact, options = {}) {
  const { root, fallback, security, documents = [] } = artifact;
  const upstreams = options.upstreams ?? [];
  const publicDir = join(root, PUBLIC);
  await admitRoutes(routes, publicDir, upstreams, documents);
  const shell = await readFile(within(root, fallback.path), 'utf8');
  if (shell.split(EMPTY_ROOT).length !== 2) {
    throw new Error(`${fallback.path} must hold one empty ${EMPTY_ROOT}.`);
  }

  const renderer = options.renderer ?? 'chrome';
  if (renderer === 'node' && options.route !== undefined) {
    throw new Error('prerender: a page rendered in Node reads its upstreams, and no route hook.');
  }
  const stylesheets = await emittedStylesheets(publicDir, security);
  const render = renderer === 'node' ? renderInNode(artifact) : renderRoutes;
  const renders = await render(routes, {
    publicDir,
    shell,
    documents: new Set(documents.flatMap(({ route }) => (route === null ? [] : [route]))),
    fallbackFile: within(root, fallback.path),
    csp: security.csp,
    timeout: options.timeout ?? ROUTE_TIMEOUT_MS,
    respond: options.route ?? (() => Promise.resolve(false)),
    upstreams,
    lang: documentLanguage(shell),
    recordReads: options.recordReads ?? false,
    concurrency: options.concurrency ?? 1,
    checkTakeover: options.checkTakeover ?? false,
    compose: (page) => composeDocument(shell, artifact, { ...page, stylesheets }),
  });
  return renders.map((render, index) => {
    const route = /** @type {string} */ (routes[index]);
    const path = documentPath(route);
    return render.error === null
      ? { route, path, ...render }
      : { route, path, html: null, record: null, losses: [], ...render };
  });
}

/**
 * A route's whole document, which is the fallback with the route's head and its render in
 * place of the empty root.
 *
 * @param {string} shell
 * @param {HeadFacts} artifact
 * @param {{ root: string } & RouteHead} page
 * @returns {string}
 */
export function composeDocument(shell, artifact, { root, ...head }) {
  const html = withRouteHead(shell, artifact, head);
  // The body's root is the last one, whatever the inlined stylesheet says.
  const at = html.lastIndexOf(EMPTY_ROOT);
  return html.slice(0, at) + root + html.slice(at + EMPTY_ROOT.length);
}

/**
 * A document's `<html lang>`, or null.
 *
 * @param {string} html
 * @returns {string | null}
 */
export function documentLanguage(html) {
  return /<html\b[^>]*\slang="([^"]+)"/u.exec(html)?.[1] ?? null;
}

/**
 * The text of each stylesheet the build emitted, by URL. The browser checks a linked
 * stylesheet against its pin, and an inlined one has no such check, so it happens here.
 *
 * @param {string} publicDir
 * @param {ArtifactSecurity} security
 * @returns {Promise<Map<string, string>>}
 */
export async function emittedStylesheets(publicDir, security) {
  const emitted = security.pins.filter(({ path }) => /^\/assets\/[^?]+\.css$/u.test(path));
  return new Map(
    await Promise.all(
      emitted.map(async ({ path, integrity }) => {
        const bytes = await readFile(within(publicDir, path.slice(1)));
        if (`sha384-${createHash('sha384').update(bytes).digest('base64')}` !== integrity) {
          throw new Error(`prerender: ${path} differs from the digest the import map pins.`);
        }
        return /** @type {[string, string]} */ ([path, bytes.toString('utf8')]);
      }),
    ),
  );
}

/**
 * Refuse a route list the artifact can't serve, before Chrome starts.
 *
 * A first segment that names a file or directory the build emits would put a document
 * inside it, or collide with the worker and the home page written after this stage. A
 * forwarded path belongs to the upstream, so the page never loads there.
 *
 * @param {readonly string[]} routes
 * @param {string} publicDir
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {readonly ArtifactDocument[]} documents the documents already in `publicDir`
 */
export async function admitRoutes(routes, publicDir, upstreams, documents) {
  const taken = new Set([...(await readdir(publicDir)), WORKER, 'index.html']);
  for (const { route } of documents) taken.delete(route?.split('/')[1] ?? '');
  const seen = new Set();
  for (const route of routes) {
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
 * What every route's render shares. `documents` are the routes the artifact already
 * holds a document for, and `lang` is the fallback's `<html lang>`. `compose` writes a
 * route's whole document around what its page rendered.
 *
 * @typedef {{
 *   publicDir: string,
 *   shell: string,
 *   documents: ReadonlySet<string>,
 *   fallbackFile: string,
 *   csp: string,
 *   timeout: number,
 *   respond: PrerenderRoute,
 *   upstreams: ReadonlyArray<Upstream>,
 *   lang: string | null,
 *   recordReads: boolean,
 *   checkTakeover: boolean,
 *   compose: (page: { root: string, head: HeadTag[], reads: RouteRead[] }) => string,
 * }} RenderSite
 */

/**
 * @typedef {{ html: string, record: DocumentRecord | null, losses: readonly string[], status: number, error: null }
 *   | { status: number | null, error: string }} RouteRender
 */

/**
 * Open each route in Chrome and return its document, or why the route failed.
 *
 * `concurrency` workers take routes from one list, and each renders in a tab it keeps,
 * because opening a tab costs more than rendering most routes. A tab whose route failed
 * is replaced. ADR-0160.
 *
 * @param {readonly string[]} routes
 * @param {RenderSite & { concurrency: number }} site
 * @returns {Promise<RouteRender[]>} one per route, in the order given
 */
async function renderRoutes(routes, { concurrency, ...site }) {
  const settledModule = await readFile(SETTLED_FILE);
  // Shared, so a read many pages make is asked once for all their records.
  const ask = site.recordReads ? asker(site.upstreams, site.lang) : null;
  const browser = await launchChrome(`http://${HOST}`);
  /** @type {RouteRender[]} */
  const renders = [];
  const waiting = routes.entries();
  const work = async () => {
    /** @type {Tab | null} */
    let tab = null;
    let rendered = 0;
    for (const [index, route] of waiting) {
      const origin = await routeOrigin(site, settledModule, ask);
      try {
        tab ??= await openTab(browser, site);
        renders[index] = await renderRoute(tab, origin, route, site);
        await tab.forget(origin);
        rendered += 1;
        if (rendered % ROUTES_PER_TAB === 0) {
          await tab.close();
          tab = null;
        }
      } catch (error) {
        renders[index] ??= { status: null, error: error instanceof Error ? error.message : String(error) };
        await tab?.close();
        tab = null;
      } finally {
        await origin.close();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, routes.length) }, work));
    return renders;
  } finally {
    await browser.close();
  }
}

/**
 * The renderer that needs no browser. It runs the artifact's chunks in a thread, and each
 * route loads them anew. ADR-0162.
 *
 * @param {ServableArtifact} artifact
 * @returns {(routes: readonly string[], site: RenderSite) => Promise<RouteRender[]>}
 */
function renderInNode({ entry, chunks }) {
  return async (routes, { publicDir, shell, lang, upstreams, recordReads, timeout, compose }) => {
    // Loaded here, because the server's modules import this one.
    const { renderThread } = await import('../server/renderer.mjs');
    const thread = renderThread({ publicDir, shell, entry, chunks, upstreams, isolated: true, recordReads, timeout });
    /** @type {RouteRender[]} */
    const renders = [];
    try {
      for (const route of routes) {
        try {
          const { url, status, reason, root, head, reads, record } = await thread.render({
            url: `http://${HOST}${route}`,
            headers: lang === null ? {} : { 'accept-language': lang },
          });
          const { pathname } = new URL(url);
          if (pathname !== route) throw new Error(`${redirected(pathname)}.`);
          renders.push(
            hasDocument(status)
              ? { html: compose({ root, head, reads }), record, losses: [], status, error: null }
              : { status, error: withoutDocument(status, reason) },
          );
        } catch (error) {
          renders.push({ status: null, error: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      await thread.close();
    }
    return renders;
  };
}

/** @typedef {Awaited<ReturnType<typeof openTab>>} Tab */
/** @typedef {Awaited<ReturnType<typeof routeOrigin>>} RouteOrigin */

/**
 * A page in a browser context of its own, ready to load one route after another.
 *
 * The page reads `lang` as the visitor's only language, so the render agrees with the
 * document it is written into rather than with the machine that built it. For the same
 * reason it prefers a light theme, whatever that machine shows.
 *
 * `forget` makes the next load a first visit. It ends the last document, so nothing that
 * document still does reaches the next one, then deletes what it stored. Each route has an
 * origin of its own, but a cookie belongs to a host whatever its port, and a port can come
 * back.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {RenderSite} site
 */
async function openTab(browser, { lang, recordReads }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const session = await page.createCDPSession();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  if (recordReads) await page.evaluateOnNewDocument(watchClock, CLOCK_READ);
  if (lang !== null) {
    await session.send('Network.setUserAgentOverride', {
      userAgent: await browser.userAgent(),
      acceptLanguage: lang,
    });
    await session.send('Emulation.setLocaleOverride', { locale: lang });
  }
  return {
    page,
    /** @param {RouteOrigin} origin */
    forget: async (origin) => {
      await page.evaluate(() => {
        sessionStorage.clear();
      });
      await page.goto('about:blank');
      await session.send('Storage.clearDataForOrigin', { origin: origin.url, storageTypes: 'all' });
    },
    close: () => context.close(),
  };
}

/**
 * The origin one route's page loads from. Each render has its own, so every request it
 * answers belongs to that route. `unreachable` holds the route's failed forwards, and
 * `recorded` its reads, by request.
 *
 * It answers a route that already has a document with `shell`, the fallback's bytes. A
 * directory on disk would otherwise answer with its own document, and the page would
 * start on an old render. `answer` gives the route its finished document instead.
 *
 * With `ask`, it asks each read the page sends through an upstream before it forwards
 * the page's own request, so the record's answer is never newer than the page's.
 *
 * @param {RenderSite} site
 * @param {Buffer} settledModule
 * @param {Ask | null} ask
 */
async function routeOrigin({ publicDir, shell, documents, fallbackFile, csp, respond, upstreams }, settledModule, ask) {
  /** @type {string[]} */
  const unreachable = [];
  /** @type {Map<string, Promise<RecordedRead>>} */
  const recorded = new Map();
  /** @type {{ route: string, html: string } | null} */
  let answered = null;
  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {URL} url
   */
  const record = async (request, url) => {
    if (
      ask === null ||
      upstreamFor(url.pathname, upstreams) === null ||
      !isPageRead(request.method ?? '', request.headers)
    ) {
      return;
    }
    const href = rootRelative(url);
    const headers = recordedHeaders(request.headers);
    const key = JSON.stringify([href, headers]);
    let read = recorded.get(key);
    if (read === undefined) {
      read = ask({ href, headers }).then((digest) => ({ href, headers, digest }));
      recorded.set(key, read);
    }
    await read;
  };
  const forwards = forwarding(upstreams, {
    readOnly: true,
    log: (line, ...values) => unreachable.push(format(line, ...values).trim().replace(/\s+/gu, ' ')),
  });
  const origin = await serveOrigin(
    {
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
        if (url.pathname === answered?.route || documents.has(url.pathname)) {
          send(response, {
            type: 'text/html; charset=utf-8',
            body: Buffer.from(url.pathname === answered?.route ? answered.html : shell),
            headers: { 'Content-Security-Policy': csp },
          });
          return true;
        }
        if (await respond(request, response, url)) return true;
        await record(request, url);
        return forwards.route(request, response, url);
      },
    },
    { host: HOST },
  );
  return {
    url: origin.url,
    unreachable,
    recorded,
    /** @param {string} route @param {string} html */
    answer: (route, html) => {
      answered = { route, html };
    },
    close: origin.close,
  };
}

/**
 * One route's render. The first uncaught error in the page fails the route, as the
 * timeout does. A failure names any upstream that didn't answer, because a page that saw
 * a 502 reports only a failed navigation.
 *
 * With `checkTakeover`, the page then loads the finished document as a first visit does.
 *
 * The capture waits for the render itself, so the page loads only to
 * `DOMContentLoaded`. Nothing the capture reads needs the `load` event.
 *
 * @param {Tab} tab
 * @param {RouteOrigin} origin
 * @param {string} route
 * @param {RenderSite} site
 * @returns {Promise<RouteRender>}
 */
async function renderRoute({ page, forget }, origin, route, { timeout, recordReads, checkTakeover, compose }) {
  /** @type {string[]} */
  const logged = [];
  /** @type {RouteRead[]} */
  const reads = [];
  /** @type {(error: Error) => void} */
  let fail = () => {};
  /** @type {Promise<never>} */
  const failed = new Promise((_resolve, reject) => {
    fail = reject;
  });
  // A failure after the capture has nobody racing it.
  failed.catch(() => undefined);
  const timer = setTimeout(() => {
    // A page that never yields can't say, so nothing waits for it long.
    void Promise.race([
      page.evaluate((mark) => performance.getEntriesByName(mark, 'mark').length > 0, ROUTER_MARK).catch(() => true),
      delay(LAST_WORD_MS, true),
    ]).then((attached) => {
      fail(unsettled(timeout, attached));
    });
  }, timeout);

  /** @param {unknown} error */
  const onError = (error) => {
    const thrown = error instanceof Error ? error.message : String(error);
    // An application that doesn't catch its router's failure throws it. The measure is
    // there by then, and names the cause without the stack.
    void page.evaluate(lastOutcome, NAVIGATION_MEASURE).then(
      (ended) => {
        const same = ended?.failed === true && ended.reason !== null && thrown.includes(ended.reason);
        fail(new Error(same ? navigationFailed(ended.reason) : `the page threw ${thrown}`));
      },
      () => {
        fail(new Error(`the page threw ${thrown}`));
      },
    );
  };
  /** @param {import('puppeteer-core').ConsoleMessage} message */
  const onConsole = (message) => {
    if (message.type() === 'error') logged.push(message.text());
  };
  /** @param {import('puppeteer-core').HTTPResponse} response */
  const onResponse = (response) => {
    const read = readOf(response, origin.url);
    if (read !== null) reads.push(read);
  };
  page.on('pageerror', onError).on('console', onConsole).on('response', onResponse);
  const load = () =>
    Promise.race([
      page
        .goto(`${origin.url}${route}`, { waitUntil: 'domcontentloaded', timeout })
        .then(() =>
          page.evaluate(captureRoot, NAVIGATION_MEASURE, SETTLED_URL, CLOCK_READ, HEAD_MARK, TAKEOVER_MARK),
        ),
      failed,
    ]);
  try {
    const capture = await load();
    const { root, head } = admitCapture(route, capture);
    const { status, reason } = capture;
    if (!hasDocument(status)) return { status, error: withoutDocument(status, reason) };
    const record = recordReads
      ? { clock: capture.clock, reads: await Promise.all(origin.recorded.values()) }
      : null;
    const html = compose({ root, head, reads: [...reads] });
    if (!checkTakeover) return { html, record, losses: [], status, error: null };

    // The document is good whatever its takeover does, so nothing here fails the route.
    origin.answer(route, html);
    await forget(origin);
    const losses = await load().then(
      (live) =>
        live.failed
          ? [`The navigation that takes the document over failed${because(live.reason)}.`, ...live.losses]
          : live.losses,
      (cause) => [`The takeover did not finish, because ${cause instanceof Error ? cause.message : String(cause)}.`],
    );
    return { html, record, losses, status, error: null };
  } catch (cause) {
    throw withNotes(cause, { logged, unreachable: origin.unreachable });
  } finally {
    clearTimeout(timer);
    page.off('pageerror', onError).off('console', onConsole).off('response', onResponse);
  }
}

/**
 * Why a route failed, with what its page logged and the upstreams that didn't answer.
 *
 * @param {unknown} cause
 * @param {{ logged: readonly string[], unreachable: readonly string[] }} notes
 * @returns {Error}
 */
export function withNotes(cause, { logged, unreachable }) {
  const said = [
    `${cause instanceof Error ? cause.message : String(cause)}.`,
    ...(logged.length === 0 ? [] : [`The console logged: ${logged.join(' | ')}.`]),
    ...(unreachable.length === 0 ? [] : [`No upstream answered: ${unreachable.join(' | ')}.`]),
  ];
  return new Error(said.join(' '), { cause });
}

/**
 * An answered request as a read the route's head may name, or null.
 *
 * Images, fonts and stylesheets are left out, because the document itself names them. An
 * event stream is left out because it never ends, and a write because a hint only reads.
 *
 * @param {import('puppeteer-core').HTTPResponse} response
 * @param {string} origin
 * @returns {RouteRead | null}
 */
function readOf(response, origin) {
  const request = response.request();
  const type = request.resourceType();
  const url = new URL(request.url());
  if (request.method() !== 'GET' || url.origin !== origin || url.pathname === SETTLED_URL) return null;
  if (type !== 'script' && type !== 'fetch' && type !== 'xhr') return null;
  return {
    href: rootRelative(url),
    as: type === 'script' ? 'script' : 'fetch',
    vary: response.headers().vary ?? null,
  };
}

/**
 * Runs in the page before any of its scripts. Sets `Symbol.for(key)` on the page to true
 * once it reads the wall clock: `Date.now()`, a `Date` made with no arguments,
 * `Date()` called as a function, or `Temporal.Now`. A `Date` made from a value reads
 * no clock.
 *
 * @param {string} key
 */
export function watchClock(key) {
  const flag = Symbol.for(key);
  const page = /** @type {Record<symbol, unknown>} */ (globalThis);
  page[flag] ??= false;
  const note = () => {
    page[flag] = true;
  };
  const RealDate = Date;
  const now = () => {
    note();
    return RealDate.now();
  };
  /** @type {DateConstructor} */
  const watched = new Proxy(RealDate, {
    apply: (target, self, args) => {
      note();
      return /** @type {unknown} */ (Reflect.apply(target, self, args));
    },
    construct: (target, args, newTarget) => {
      if (args.length === 0) note();
      /** @type {object} */
      const made = Reflect.construct(target, args, newTarget === watched ? target : newTarget);
      return made;
    },
    get: (target, name) => (name === 'now' ? now : /** @type {unknown} */ (Reflect.get(target, name))),
  });
  globalThis.Date = watched;
  const clock = /** @type {Record<string, unknown> | undefined} */ (
    /** @type {{ Temporal?: { Now?: Record<string, unknown> } }} */ (globalThis).Temporal?.Now
  );
  if (clock === undefined) return;
  for (const name of Object.getOwnPropertyNames(clock)) {
    const original = clock[name];
    if (typeof original !== 'function' || name === 'timeZoneId') continue;
    const call = /** @type {(...args: unknown[]) => unknown} */ (original);
    clock[name] = function (/** @type {unknown[]} */ ...args) {
      note();
      return call.apply(this, args);
    };
  }
}

/**
 * What a page shows once its navigation ended. `failed`, `status` and `reason` are the
 * router's own `NavigationOutcome`.
 *
 * @typedef {{ failed: boolean, status: number, reason: string | null, path: string, root: string | null, head: HeadTag[], scripts: number, clock: boolean, losses: string[] }} Capture
 */

/** @typedef {Pick<Capture, 'failed' | 'status' | 'reason'>} Ended */

/**
 * Runs in the page. How its newest navigation ended, or null while none has.
 *
 * @param {string} measure
 * @returns {Ended | null}
 */
function lastOutcome(measure) {
  const entry = /** @type {PerformanceMeasure | undefined} */ (performance.getEntriesByName(measure, 'measure').at(-1));
  return entry === undefined ? null : /** @type {Ended} */ (entry.detail);
}

/**
 * Runs in the page. Waits for the newest navigation's measure, then for the root and
 * everything it rendered, and reads the root back with each head element the router
 * wrote. A navigation that failed has no render to wait for.
 *
 * @param {string} measure
 * @param {string} settledUrl
 * @param {string} clockRead the key `watchClock` flags under
 * @param {string} headMark the attribute the router marks a head element with
 * @param {string} takeoverMark the mark each loss of a takeover leaves
 * @returns {Promise<Capture>}
 */
export async function captureRoot(measure, settledUrl, clockRead, headMark, takeoverMark) {
  /** @type {Ended} */
  const { failed, status, reason } = await new Promise((resolve) => {
    const observer = new PerformanceObserver((list) => {
      const entry = /** @type {PerformanceMeasure | undefined} */ (list.getEntriesByName(measure).at(-1));
      if (entry === undefined) return;
      observer.disconnect();
      resolve(entry.detail);
    });
    observer.observe({ type: 'measure', buffered: true });
  });
  const root = document.querySelector('app-root');
  if (root !== null && !failed) {
    const { settled } = /** @type {{ settled: (element: Element) => Promise<void> }} */ (
      await import(settledUrl)
    );
    await settled(root);
  }
  return {
    failed,
    status,
    reason,
    path: location.pathname,
    root: root?.outerHTML ?? null,
    head: [...document.head.querySelectorAll(`[${headMark}]`)].map((element) => ({
      name: element.localName,
      attrs: [...element.attributes].map(({ name, value }) => ({ name, value })),
      text: element.localName === 'title' ? (element.textContent ?? '') : null,
    })),
    scripts: root?.querySelectorAll('script').length ?? 0,
    clock: /** @type {Record<symbol, unknown>} */ (globalThis)[Symbol.for(clockRead)] === true,
    losses: performance
      .getEntriesByName(takeoverMark, 'mark')
      .map((mark) => /** @type {{ detail: { message: string } }} */ (/** @type {unknown} */ (mark)).detail.message),
  };
}

/** @param {string} path */
function redirected(path) {
  return `it redirected to ${path}, so it has no document of its own`;
}

/**
 * Whether a route that answers `status` may have a document. A file server answers every
 * document with 200, so one for a page that answers an error would call it a good page.
 *
 * @param {number} status
 */
function hasDocument(status) {
  return status < 400;
}

/** @param {number} status @param {string | null} reason */
function withoutDocument(status, reason) {
  return `${answered(status, reason)}, so it has no document of its own.`;
}

/**
 * What a page answered, for a build's output or a server's log.
 *
 * @param {number} status
 * @param {string | null} reason
 */
export function answered(status, reason) {
  return `it answered ${String(status)}${reason === null ? '' : ` (${clause(reason)})`}`;
}

/** @param {string | null} reason */
function navigationFailed(reason) {
  return `its navigation failed${because(reason)}`;
}

/** @param {string | null} reason */
function because(reason) {
  return reason === null ? '' : `, because ${clause(reason)}`;
}

/** A reason as part of a longer sentence. @param {string} reason */
function clause(reason) {
  return reason.trim().replace(/\.$/u, '');
}

/**
 * Why a page that ran out of time gave no answer.
 *
 * @param {number} timeout
 * @param {boolean} attached whether the application attached a router
 */
export function unsettled(timeout, attached) {
  return new Error(
    `no navigation settled within ${String(timeout)} ms` +
      (attached ? '' : ', because the application attached no router'),
  );
}

/**
 * The route's render and head, or a refusal when the page did not draw this route.
 *
 * A marked head element is admitted only as the router writes one, because the
 * document carries it to every visitor.
 *
 * @param {string} route
 * @param {Capture} capture
 * @returns {{ root: string, head: HeadTag[] }}
 */
export function admitCapture(route, capture) {
  if (capture.failed) throw new Error(navigationFailed(capture.reason));
  if (capture.path !== route) throw new Error(redirected(capture.path));
  if (capture.root === null) throw new Error('the page has no <app-root>');
  if (capture.scripts > 0) throw new Error('its render holds a <script>');
  for (const { name, attrs } of capture.head) {
    const allowed = HEAD_ATTRIBUTES.get(name);
    const named = attrs.filter((attr) => attr.name === 'name' || attr.name === 'property').length;
    if (allowed === undefined || attrs.some((attr) => !allowed.has(attr.name)) || (name === 'meta' && named !== 1)) {
      throw new Error(`its head marks a <${name}> the router doesn't write`);
    }
  }
  return { root: capture.root, head: capture.head };
}

/**
 * A headless Chrome that resolves only `origin`'s host and reaches nothing else.
 *
 * `CHROME_PATH` names the executable. Without it, the first installation
 * `chrome-launcher` finds is used. Listing every installation takes seconds on macOS.
 *
 * @param {string} origin
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
export async function launchChrome(origin) {
  const { Launcher, puppeteer } = await chromeDriver();
  const executablePath = process.env.CHROME_PATH ?? Launcher.getFirstInstallation();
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

/**
 * A `--concurrency` value as a count, or undefined when the flag is absent.
 *
 * @param {string | undefined} value
 * @returns {number | undefined}
 */
export function parseConcurrency(value) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d?$/u.test(value)) throw new Error(`--concurrency must be a number from 1 to 99: ${value}`);
  return Number(value);
}

/**
 * A `--renderer` value, or undefined when the flag is absent.
 *
 * @param {string | undefined} value
 * @returns {'chrome' | 'node' | undefined}
 */
export function parseRenderer(value) {
  if (value === undefined || value === 'chrome' || value === 'node') return value;
  throw new Error(`--renderer must be chrome or node: ${value}`);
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
