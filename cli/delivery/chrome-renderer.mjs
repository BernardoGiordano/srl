/**
 * The renderer that runs pages in headless Chrome. ADR-0148, ADR-0166.
 *
 * Each page loads from an origin of its own, which serves the artifact and answers every
 * navigation with the fallback. The page's reads reach an API through the forwarding rule
 * `srl serve --proxy` uses, with GET and HEAD only, so a render never writes. ADR-0149.
 *
 * It waits for the router's navigation measure, then for the rendered tree to settle, and
 * reads the live `<app-root>` back. A page renders in a tab the renderer keeps, because
 * opening a tab costs more than rendering most pages. ADR-0160.
 *
 * Chrome is driven through `puppeteer-core` and found by `chrome-launcher`. Both are
 * optional peers of the toolchain and load only when a page renders here.
 */

import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'node:util';

import { rootRelative } from '@srljs/core/lib/core/foundation/paths.js';

import { forwarding, upstreamFor } from '../origin/forwarding.mjs';
import { send, serveOrigin } from '../origin/index.mjs';
import { PAGES_HOOK, askPages, holdRoutes } from './page-list.mjs';
import {
  CLOCK_READ,
  HEAD_MARK,
  NAVIGATION_MEASURE,
  PageLeftError,
  ROUTER_MARK,
  SETTLED_FILE,
  TAKEOVER_MARK,
  admitCapture,
  because,
  documentLanguage,
  navigationFailed,
  unsettled,
  watchClock,
  withNotes,
} from './page-render.mjs';
import { ELEMENTS, nodesWritten } from './read-back.mjs';
import { asker, isPageRead, recordedHeaders } from './render-record.mjs';

/** @import { HeadTag, RouteRead } from './document-head.mjs' */
/** @import { Ended, PageRenderer, PageRequest } from './page-render.mjs' */
/** @import { Ask, RecordedRead } from './render-record.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */

/** Where the origin serves the settle helper the page imports. */
const SETTLED_URL = '/__srl-prerender/settled.js';

/** How long a page that ran out of time has to say whether it has a router. */
const LAST_WORD_MS = 1_000;

/**
 * How many pages render in one tab before a new one replaces it. A tab's process grows
 * with each page it loads.
 */
const PAGES_PER_TAB = 10;

/** Where every page's origin listens, and the one host Chrome resolves. */
const HOST = '127.0.0.1';

/** The mark `watchLeaving` leaves once the page loads another document. */
const LEAVING_MARK = 'srl:leaving';

/**
 * Answers a request a page's origin has no file for. True when it did.
 *
 * @typedef {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, url: URL) => Promise<boolean>} PageRoute
 */

/**
 * What every page loads from. `documents` are the routes the artifact already holds a
 * document for. `route` answers a request before the upstreams and the artifact's files do.
 *
 * @typedef {{
 *   publicDir: string,
 *   shell: string,
 *   documents: ReadonlySet<string>,
 *   fallbackFile: string,
 *   csp: string,
 *   timeout: number,
 *   route?: PageRoute | undefined,
 *   upstreams: ReadonlyArray<Upstream>,
 *   recordReads: boolean,
 * }} ChromeSite
 */

/**
 * @param {ChromeSite} site
 * @returns {Promise<PageRenderer & Required<Pick<PageRenderer, 'checkTakeover'>>>}
 */
export async function chromeRenderer(site) {
  const settledModule = await readFile(SETTLED_FILE);
  // Shared, so a read many pages make is asked once for all their records.
  const ask = site.recordReads ? asker(site.upstreams, documentLanguage(site.shell)) : null;
  const browser = await launchChrome(`http://${HOST}`);

  /** The tabs no page is in. @type {Tab[]} */
  const idle = [];

  /**
   * Run `visits` in a tab and on an origin of its own. A tab whose page failed isn't used
   * again.
   *
   * @template T
   * @param {(tab: Tab, origin: PageOrigin) => Promise<T>} visits
   * @returns {Promise<T>}
   */
  const inTab = async (visits) => {
    const origin = await pageOrigin(site, settledModule, ask);
    /** @type {Tab | undefined} */
    let tab;
    let reusable = false;
    try {
      tab = idle.pop() ?? (await openTab(browser, site));
      const result = await visits(tab, origin);
      reusable = await tab.forget(origin).then(
        () => true,
        () => false,
      );
      return result;
    } finally {
      if (tab !== undefined && reusable && tab.rendered < PAGES_PER_TAB) idle.push(tab);
      else await tab?.close();
      await origin.close();
    }
  };

  return {
    render: (request, signal) =>
      inTab(async (tab, origin) => {
        const asked = new URL(request.url);
        /** @type {Heard} */
        const heard = { logged: [], reads: [] };
        tab.rendered += 1;
        await tab.speak(languageOf(request));
        try {
          const capture = await visit(tab, origin, asked, heard, { timeout: site.timeout, signal });
          const { root, head } = admitCapture(capture);
          const { status, reason, clock } = capture;
          return {
            url: askedAs(capture.href, origin, asked),
            status,
            reason,
            root,
            head,
            reads: heard.reads,
            record: site.recordReads ? { clock, reads: await Promise.all(origin.recorded.values()) } : null,
            attributes: [],
            cookies: [],
            logged: heard.logged,
            unreachable: origin.unreachable,
          };
        } catch (cause) {
          signal?.throwIfAborted();
          throw withNotes(cause, { logged: heard.logged, unreachable: origin.unreachable });
        }
      }),

    pages: (request) =>
      inTab(async (tab, origin) => {
        /** @type {Heard} */
        const heard = { logged: [], reads: [] };
        tab.rendered += 1;
        await tab.speak(languageOf(request));
        // No later page of this tab may be asked. A tab that fails is closed.
        const { identifier } = await tab.page.evaluateOnNewDocument(holdRoutes, PAGES_HOOK);
        try {
          // `askPages` keeps to the timeout twice, and says more than this limit would.
          const limits = { timeout: 3 * site.timeout };
          const { lists, clock } = await load(tab, origin, new URL(request.url), heard, limits, (page) =>
            page.evaluate(askPages, { hook: PAGES_HOOK, clockRead: CLOCK_READ, timeout: site.timeout }),
          );
          await tab.page.removeScriptToEvaluateOnNewDocument(identifier);
          return {
            lists,
            record: site.recordReads ? { clock, reads: await Promise.all(origin.recorded.values()) } : null,
          };
        } catch (cause) {
          throw withNotes(cause, { logged: heard.logged, unreachable: origin.unreachable });
        }
      }),

    // The document is good whatever its takeover does, so nothing here fails the route.
    checkTakeover: (route, html) =>
      inTab(async (tab, origin) => {
        origin.answer(route, html);
        await tab.speak(documentLanguage(site.shell));
        const live = await visit(tab, origin, new URL(route, origin.url), { logged: [], reads: [] }, site);
        return live.failed
          ? [`The navigation that takes the document over failed${because(live.reason)}.`, ...live.losses]
          : live.losses;
      }).catch((/** @type {unknown} */ cause) => [
        `The takeover did not finish, because ${(cause instanceof Error ? cause.message : String(cause)).replace(/\.$/u, '')}.`,
      ]),

    close: () => browser.close(),
  };
}

/** @param {PageRequest} request @returns {string | null} */
function languageOf({ headers }) {
  const { 'accept-language': language, ...rest } = headers;
  const [other] = Object.keys(rest);
  if (other !== undefined) throw new Error(`Chrome renders for no visitor, so it can't send ${other}.`);
  return language ?? null;
}

/** @typedef {Awaited<ReturnType<typeof openTab>>} Tab */
/** @typedef {Awaited<ReturnType<typeof pageOrigin>>} PageOrigin */

/** What a page said as it loaded. @typedef {{ logged: string[], reads: RouteRead[] }} Heard */

/**
 * A page in a browser context of its own, ready to load one document after another.
 *
 * `speak` makes the page read a language as the visitor's only one, so the render agrees
 * with the document it is written into rather than with the machine that built it. For the
 * same reason the page prefers a light theme, whatever that machine shows.
 *
 * `forget` makes the next load a first visit. It ends the last document, so nothing that
 * document still does reaches the next one, then deletes what it stored. Each load has an
 * origin of its own, but a cookie belongs to a host whatever its port, and a port can come
 * back.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {ChromeSite} site
 */
async function openTab(browser, { recordReads }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const session = await page.createCDPSession();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.evaluateOnNewDocument(watchLeaving, LEAVING_MARK);
  if (recordReads) await page.evaluateOnNewDocument(watchClock, CLOCK_READ);
  /** @type {string | null} */
  let spoken = null;
  return {
    page,
    rendered: 0,
    /** @param {string | null} lang */
    speak: async (lang) => {
      if (lang === spoken) return;
      spoken = lang;
      await session.send('Network.setUserAgentOverride', {
        userAgent: await browser.userAgent(),
        ...(lang === null ? {} : { acceptLanguage: lang }),
      });
      await session.send('Emulation.setLocaleOverride', lang === null ? {} : { locale: lang });
    },
    /** @param {PageOrigin} origin */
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
 * The origin one page loads from. Each load has its own, so every request it answers
 * belongs to that page. `unreachable` holds the page's failed forwards, and `recorded` its
 * reads, by request.
 *
 * It answers a route that already has a document with `shell`, the fallback's bytes. A
 * directory on disk would otherwise answer with its own document, and the page would
 * start on an old render. `answer` gives the route its finished document instead.
 *
 * With `ask`, it asks each read the page sends through an upstream before it forwards
 * the page's own request, so the record's answer is never newer than the page's.
 *
 * @param {ChromeSite} site
 * @param {Buffer} settledModule
 * @param {Ask | null} ask
 */
async function pageOrigin({ publicDir, shell, documents, fallbackFile, csp, route, upstreams }, settledModule, ask) {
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
        if (route !== undefined && (await route(request, response, url))) return true;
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
 * Load a URL and capture what its page shows. The capture waits for the render itself.
 *
 * @param {Tab} tab
 * @param {PageOrigin} origin
 * @param {URL} asked
 * @param {Heard} heard
 * @param {Limits} limits
 * @returns {Promise<LiveCapture>}
 */
async function visit(tab, origin, asked, heard, limits) {
  const capture = await load(tab, origin, asked, heard, limits, captureIn);
  if (typeof capture !== 'string') return capture;
  throw new PageLeftError(askedAs(capture, origin, asked));
}

/**
 * Ask a page what it shows, once its navigation ended. The two functions cross as their
 * source, because a page's policy lets it evaluate none.
 *
 * @param {Tab['page']} page
 * @returns {Promise<LiveCapture | string>}
 */
export async function captureIn(page) {
  const names = {
    measure: NAVIGATION_MEASURE,
    leavingMark: LEAVING_MARK,
    settledUrl: SETTLED_URL,
    clockRead: CLOCK_READ,
    headMark: HEAD_MARK,
    takeoverMark: TAKEOVER_MARK,
    elements: ELEMENTS,
  };
  const captured = await page.evaluate(`(${String(capturePage)})(${JSON.stringify(names)}, ${String(nodesWritten)})`);
  return /** @type {LiveCapture | string} */ (captured);
}

/** @typedef {{ timeout: number, signal?: AbortSignal | undefined }} Limits */

/**
 * Load a URL and ask its page. The first uncaught error in the page fails the call, as the
 * timeout and the caller's signal do.
 *
 * The page loads only to `DOMContentLoaded`, because nothing asked of it needs the `load`
 * event.
 *
 * @template T
 * @param {Tab} tab
 * @param {PageOrigin} origin
 * @param {URL} asked
 * @param {Heard} heard
 * @param {Limits} limits
 * @param {(page: Tab['page']) => Promise<T>} ask
 * @returns {Promise<T>}
 */
async function load({ page }, origin, asked, heard, { timeout, signal }, ask) {
  /** @type {(error: unknown) => void} */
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
  const leave = () => {
    fail(signal?.reason);
  };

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
    if (message.type() === 'error') heard.logged.push(message.text());
  };
  /** @param {import('puppeteer-core').HTTPResponse} response */
  const onResponse = (response) => {
    const read = readOf(response, origin.url);
    if (read !== null) heard.reads.push(read);
  };
  page.on('pageerror', onError).on('console', onConsole).on('response', onResponse);
  signal?.addEventListener('abort', leave, { once: true });
  try {
    signal?.throwIfAborted();
    const answer = page
      .goto(`${origin.url}${rootRelative(asked)}${asked.hash}`, { waitUntil: 'domcontentloaded', timeout })
      .then(() => ask(page));
    return await Promise.race([answer, failed]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', leave);
    page.off('pageerror', onError).off('console', onConsole).off('response', onResponse);
  }
}

/**
 * A URL of the page as its caller knows it, because the caller never sees the page's origin.
 *
 * @param {string} href
 * @param {PageOrigin} origin
 * @param {URL} asked
 */
function askedAs(href, origin, asked) {
  const url = new URL(href);
  return url.origin === origin.url ? new URL(`${rootRelative(url)}${url.hash}`, asked).href : href;
}

/**
 * An answered request as a read the page's head may name, or null.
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

/* ── In the page ───────────────────────────────────────────────────────── */

/**
 * Runs in the page before any of its scripts. A page that loads another document leaves a
 * mark with its URL, and stays. Chrome reaches nothing beyond the page's origin, so the
 * other document would only replace this one with an error.
 *
 * @param {string} mark
 */
function watchLeaving(mark) {
  if (window !== window.top) return;
  const { navigation } = /** @type {{ navigation?: EventTarget }} */ (/** @type {unknown} */ (window));
  navigation?.addEventListener('navigate', (event) => {
    const { destination } = /** @type {{ destination: { url: string, sameDocument: boolean } }} */ (
      /** @type {unknown} */ (event)
    );
    if (destination.sameDocument || !event.cancelable) return;
    event.preventDefault();
    performance.mark(mark, { detail: { href: destination.url } });
  });
}

/**
 * What a page shows once its navigation ended. `losses` is what the document showed that the
 * live page didn't keep.
 *
 * @typedef {Ended & { href: string, root: string | null, nodes: string[], head: HeadTag[], scripts: number, clock: boolean, losses: string[] }} LiveCapture
 */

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
 * wrote. A navigation that failed has no render to wait for. A page that left has no
 * answer, and only the URL it left for is returned.
 *
 * @param {{ measure: string, leavingMark: string, settledUrl: string, clockRead: string, headMark: string, takeoverMark: string, elements: typeof ELEMENTS }} names
 *   `clockRead` is the key `watchClock` flags under, and `headMark` the attribute the router
 *   marks a head element with.
 * @param {typeof nodesWritten} listNodes
 * @returns {Promise<LiveCapture | string>}
 */
async function capturePage({ measure, leavingMark, settledUrl, clockRead, headMark, takeoverMark, elements }, listNodes) {
  /** @returns {string | undefined} */
  const left = () =>
    /** @type {{ detail: { href: string } } | undefined} */ (
      /** @type {unknown} */ (performance.getEntriesByName(leavingMark, 'mark')[0])
    )?.detail.href;

  /** @type {Ended | null} */
  const ended = await new Promise((resolve) => {
    const observer = new PerformanceObserver((list) => {
      const entry = /** @type {PerformanceMeasure | undefined} */ (list.getEntriesByName(measure).at(-1));
      if (entry === undefined && left() === undefined) return;
      observer.disconnect();
      resolve(/** @type {Ended | null} */ (entry?.detail ?? null));
    });
    observer.observe({ type: 'measure', buffered: true });
    observer.observe({ type: 'mark', buffered: true });
  });
  const root = document.querySelector('app-root');
  if (root !== null && ended?.failed === false) {
    const { settled } = /** @type {{ settled: (element: Element) => Promise<void> }} */ (
      await import(settledUrl)
    );
    await settled(root);
  }
  const other = left();
  if (ended === null || other !== undefined) return String(other);
  const { failed, status, reason } = ended;
  return {
    failed,
    status,
    reason,
    href: location.href,
    root: root?.outerHTML ?? null,
    nodes: root === null ? [] : listNodes(root, elements),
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

/* ── Chrome itself ─────────────────────────────────────────────────────── */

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
