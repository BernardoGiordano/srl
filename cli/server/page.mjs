/**
 * One page a server renders, and the browser globals its code reads. ADR-0162.
 *
 * The library and the application name `document`, `location` or `fetch` as they do in a
 * tab. On a server many pages render in one process, so each of those globals answers for
 * the page whose work is running, which an `AsyncLocalStorage` carries through every
 * `await`. The library's own state follows the same page through its application scope.
 * ADR-0152.
 *
 * Code that belongs to no visitor, such as a module every page shares, reads a resting
 * page. It holds the fallback, sends no visitor's headers and shows nothing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { format } from 'node:util';

import { rootRelative } from '@srljs/core/lib/core/foundation/paths.js';

import { forwardRead, upstreamFor } from '../origin/forwarding.mjs';
import { contentType } from '../package/interface.mjs';
import { isPageRead, recordedHeaders } from '../delivery/render-record.mjs';
import { within } from '../delivery/output-tree.mjs';
import { PageLeftError } from '../delivery/page-render.mjs';
import { MODULE_ORIGIN } from './chunk-copy.mjs';
import { formEntries } from './controls.mjs';
import { CookieJar } from './cookies.mjs';
import {
  ServerComment,
  ServerDocumentNode,
  ServerElement,
  ServerEventTarget,
  ServerFragment,
  ServerHTMLElement,
  ServerNode,
  ServerNodeIterator,
  ServerSVGElement,
  ServerText,
  ServerTreeWalker,
  copy,
  createElement,
  documentOf,
  elementClasses,
  errors,
  markup,
  namespaceOf,
  registry,
} from './dom.mjs';
import { eventClasses, eventOf } from './events.mjs';
import { escapeIdentifier, validElement, validQualified } from './names.mjs';
import { TrustedHTML, TrustedScript, TrustedScriptURL, trustedTypesUnder } from './trusted-types.mjs';

/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { RouteRead } from '../delivery/document-head.mjs' */
/** @import { PageRequest as Asked } from '../delivery/page-render.mjs' */
/** @import { Ask, RecordedRead } from '../delivery/render-record.mjs' */

/**
 * What every page of one artifact shares. `csp` is the policy its documents carry.
 *
 * @typedef {{ publicDir: string, shell: string, csp: string, upstreams: readonly Upstream[], ask: Ask | null }} Site
 */

/**
 * How long a page that has ended waits for a read to reject. Code that catches the error
 * and reads again at once would otherwise never yield the thread.
 */
const LATE_READ_MS = 1_000;

/**
 * How many of those reads reject. One after them never settles, so code that reads again
 * whatever comes stops there and leaves memory.
 */
const LATE_READS = 3;

/** How many redirects a read follows, which is the browser's own limit. */
const MOST_REDIRECTS = 20;

/** The statuses whose `Location` a read follows. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** @type {AsyncLocalStorage<Page>} */
const running = new AsyncLocalStorage();

/** Node's own, before the page's replace them. */
const native = {
  fetch: globalThis.fetch,
  performance: globalThis.performance,
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
  clearTimeout: globalThis.clearTimeout,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  queueMicrotask: globalThis.queueMicrotask,
  MessageChannel: globalThis.MessageChannel,
  Request: globalThis.Request,
  FormData: globalThis.FormData,
};

/** @type {Set<Page>} */
const open = new Set();

/**
 * Where the number of the page that runs is written, so the pool can tell which one held a
 * thread that stopped. It is the last one that used a global, which is close enough for a
 * first guess.
 */
let ran = new Int32Array(new SharedArrayBuffer(4));

/** A key-value store with the interface of `localStorage`. */
class PageStorage {
  /** @type {Map<string, string>} */
  #values = new Map();

  get length() {
    return this.#values.size;
  }

  /** @param {number} index */
  key(index) {
    return [...this.#values.keys()][index] ?? null;
  }

  /** @param {string} key */
  getItem(key) {
    return this.#values.get(String(key)) ?? null;
  }

  /** @param {string} key @param {unknown} value */
  setItem(key, value) {
    this.#values.set(String(key), String(value));
  }

  /** @param {string} key */
  removeItem(key) {
    this.#values.delete(String(key));
  }

  clear() {
    this.#values.clear();
  }
}

export class Page {
  /** The address, which a navigation of the page's router moves. */
  url;

  /** @readonly */
  headers;

  root;
  window = new ServerEventTarget();

  /** The library's state for this page. @type {Map<object, object> | undefined} */
  scope;

  /** Whether startup is done, so its elements may upgrade. */
  started = false;

  documentEvents = new ServerEventTarget();
  cookies;
  localStorage = new PageStorage();
  sessionStorage = new PageStorage();

  /** @type {unknown} */
  activeElement = null;

  /** What `history.state` holds. @type {unknown} */
  state = null;

  /** The Trusted Types policies it made. @type {Set<string>} */
  policies = new Set();

  /** What the page asked for, for its document's head. @type {RouteRead[]} */
  reads = [];

  /** The reads that went to an upstream, for the render record. @type {Map<string, Promise<RecordedRead>>} */
  recorded = new Map();

  /** The upstreams that didn't answer. @type {string[]} */
  unreachable = [];

  /** What the page logged as errors. @type {string[]} */
  logged = [];

  /** The chunks a dynamic import named. @type {Set<string>} */
  imported = new Set();

  /** Whether the page read the wall clock. */
  clock = false;

  /** Who waits for the application's routes, while it is asked which pages it has. @type {unknown} */
  asked;

  /** How many reads it started after its end. */
  lateReads = 0;

  site;

  /** The pool's number for it, and 0 for the resting page. @readonly */
  id;

  /** @type {Set<NodeJS.Timeout>} */
  #timers = new Set();

  #end = new AbortController();

  /** @type {Array<{ name: string, entryType: string, startTime: number, duration: number, detail: unknown }>} */
  #entries = [];

  /** @type {Set<(entry: { name: string, detail: unknown }) => void>} */
  #watching = new Set();

  /** @type {(error: Error) => void} */
  #fail = () => {};

  /** Rejects with the first error the page didn't catch. @type {Promise<never>} */
  failed = new Promise((_resolve, reject) => {
    this.#fail = reject;
  });

  /**
   * @param {Asked} request
   * @param {Site} site
   * @param {number} [id]
   */
  constructor(request, site, id = 0) {
    this.id = id;
    this.url = new URL(request.url);
    this.headers = request.headers;
    this.cookies = new CookieJar(request.headers.cookie);
    this.site = site;
    this.root = documentOf(site.shell);
    this.root.beyond = [this.documentEvents, this.window];
    this.failed.catch(() => undefined);
    open.add(this);
  }

  /**
   * Run `body` as this page. Everything it starts keeps reading this page.
   *
   * @template T
   * @param {() => T} body
   * @returns {T}
   */
  run(body) {
    return running.run(this, () => {
      this.runs();
      return body();
    });
  }

  /** Note that this page's code runs now. */
  runs() {
    Atomics.store(ran, 0, this.id);
  }

  /** Keep a read for the document's head. The resting page has no document. @param {RouteRead} read */
  keepRead(read) {
    if (this !== resting) this.reads.push(read);
  }

  /** An upstream didn't answer a read. @param {string} line */
  unanswered(line) {
    if (this === resting) this.fail(new Error(`no upstream answered ${line}`));
    else this.unreachable.push(line);
  }

  /** @param {unknown} error */
  fail(error) {
    this.#fail(error instanceof Error ? error : new Error(String(error)));
  }

  /** @param {string} selector @returns {ServerElement} */
  part(selector) {
    const found = this.root.querySelector(selector);
    if (found === null) throw new Error(`The page has no <${selector}>.`);
    return found;
  }

  /** Aborts when the page closes, which the resting page never does. */
  get ended() {
    return this.#end.signal;
  }

  /** End the page. Its timers stop, its reads abort, and it can start no other. */
  close() {
    open.delete(this);
    this.#end.abort(new DOMException('The page has ended.', 'AbortError'));
    for (const timer of this.#timers) native.clearTimeout(timer);
    this.#timers.clear();
  }

  /** @param {{ name: string, entryType: string, startTime: number, duration: number, detail: unknown }} entry */
  addEntry(entry) {
    this.#entries.push(entry);
    for (const watch of this.#watching) watch(entry);
  }

  /** @param {string} name */
  entries(name) {
    return this.#entries.filter((entry) => entry.name === name);
  }

  /** @returns {typeof this.entries extends (name: string) => infer T ? T : never} */
  allEntries() {
    return [...this.#entries];
  }

  /**
   * Resolves with the detail of the newest entry of that name, once one exists.
   *
   * @param {string} name
   * @returns {Promise<unknown>}
   */
  entry(name) {
    const found = this.entries(name).at(-1);
    if (found !== undefined) return Promise.resolve(found.detail);
    return new Promise((resolve) => {
      /** @param {{ name: string, detail: unknown }} entry */
      const watch = (entry) => {
        if (entry.name !== name) return;
        this.#watching.delete(watch);
        resolve(entry.detail);
      };
      this.#watching.add(watch);
    });
  }

  /**
   * A page that has ended gets a timer that never fires.
   *
   * @param {typeof setTimeout | typeof setInterval} start
   * @param {(...args: unknown[]) => void} callback
   * @param {number | undefined} delay
   * @param {readonly unknown[]} args
   */
  timer(start, callback, delay, args) {
    const timer = start(() => {
      if (start === native.setTimeout) this.#timers.delete(timer);
      this.attempt(() => { callback(...args); });
    }, delay);
    if (this.ended.aborted) native.clearTimeout(timer);
    else this.#timers.add(timer);
    return timer;
  }

  /** Run a callback of the page, whose error fails it. @param {() => void} callback */
  attempt(callback) {
    this.runs();
    try {
      callback();
    } catch (error) {
      this.fail(error);
    }
  }
}

/**
 * Node has `setImmediate` where a browser has none, and schedulers prefer it.
 *
 * @param {(...args: unknown[]) => void} callback
 * @param {...unknown} args
 */
function pageImmediate(callback, ...args) {
  const page = visitorPage();
  if (page === undefined) return native.setImmediate(callback, ...args);
  return native.setImmediate(() => {
    if (!page.ended.aborted) page.attempt(() => { callback(...args); });
  });
}

/**
 * A microtask's error reaches the process without the page that queued it.
 *
 * @param {() => void} callback
 */
function pageMicrotask(callback) {
  const page = visitorPage();
  native.queueMicrotask(page === undefined ? callback : () => { page.attempt(callback); });
}

/** A request, whose URL may be relative to the page. */
class PageRequest extends native.Request {
  /** @param {string | URL | Request} input @param {RequestInit} [init] */
  constructor(input, init) {
    super(input instanceof native.Request ? input : new URL(String(input), currentPage().url), init);
  }
}

/** The fields of a form, which Node's own class doesn't read. */
class PageFormData extends native.FormData {
  /** @param {ServerElement} [form] */
  constructor(form) {
    super();
    if (form !== undefined) for (const [name, value] of formEntries(form)) this.append(name, value);
  }
}

/** A channel whose ports close with the page that made it, because an open port stays in memory. */
class PageChannel extends native.MessageChannel {
  constructor() {
    super();
    const page = visitorPage();
    if (page === undefined) return;
    const close = () => { this.port1.close(); };
    if (page.ended.aborted) close();
    else page.ended.addEventListener('abort', close, { once: true });
  }
}

/** The page whose work is running, or the resting one. @returns {Page} */
export function currentPage() {
  const page = running.getStore() ?? resting;
  page.runs();
  return page;
}

/** @type {Page} */
let resting;

/**
 * Run `body` as no visitor's page. What it starts and awaits reads the resting page, and
 * outlives every visitor's.
 *
 * @template T
 * @param {() => T} body
 * @returns {T}
 */
export function outsidePages(body) {
  return resting.run(body);
}

/** The visitor's page whose work is running, if one is. */
function visitorPage() {
  const page = running.getStore();
  return page === resting ? undefined : page;
}

/* ── Requests ──────────────────────────────────────────────────────────── */

/**
 * A page's `fetch`. A path under an upstream's prefix goes there by the one forwarding
 * rule, and any other path is a file of the build. ADR-0149.
 *
 * Nothing beyond the page's own origin answers, because a server must not fetch what a page
 * happens to name. That holds for each redirect too, which is followed here as a browser
 * follows it.
 *
 * A read ends with its page, and one that starts later rejects without being sent.
 *
 * @param {string | URL | Request} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
async function pageFetch(input, init) {
  const page = currentPage();
  if (page.ended.aborted) {
    page.lateReads += 1;
    await new Promise((resolve) => {
      if (page.lateReads <= LATE_READS) native.setTimeout(resolve, LATE_READ_MS);
    });
    throw page.ended.reason;
  }
  let url = ownUrl(page, new URL(input instanceof native.Request ? input.url : String(input), page.url));
  const request = new native.Request(url, input instanceof native.Request ? new native.Request(input, init) : withoutPin(init));
  // The resting page has no end to follow, and `any` holds memory until its sources abort.
  const signal = page === resting ? request.signal : AbortSignal.any([request.signal, page.ended]);

  for (let redirects = 0; ; redirects += 1) {
    const response = await answerTo(page, url, request, signal);
    const location = REDIRECTS.has(response.status) ? response.headers.get('location') : null;
    if (location === null) return asFetched(response, { url: url.href, redirected: redirects > 0 });
    if (request.redirect === 'manual') {
      return asFetched(new Response(null), { type: 'opaqueredirect', url: url.href, status: 0, ok: false });
    }
    if (request.redirect === 'error') throw new TypeError(`${rootRelative(url)} redirects, and this read follows no redirect.`);
    if (redirects === MOST_REDIRECTS) throw new TypeError(`${rootRelative(url)} redirects too many times.`);
    url = ownUrl(page, new URL(location, url));
  }
}

/** @param {Page} page @param {URL} url */
function ownUrl(page, url) {
  if (url.origin === page.url.origin || url.origin === MODULE_ORIGIN) return url;
  throw new TypeError(`A page rendered on a server reads only its own origin, and asked for ${url.origin}.`);
}

/** A response as `fetch` returns one, which a script can't construct. @param {Response} response @param {object} facts */
function asFetched(response, facts) {
  return Object.defineProperties(
    response,
    Object.fromEntries(Object.entries({ type: 'basic', ...facts }).map(([name, value]) => [name, { value, configurable: true }])),
  );
}

/**
 * What one request is answered with, before any redirect is followed.
 *
 * @param {Page} page
 * @param {URL} url
 * @param {Request} request
 * @param {AbortSignal} signal
 * @returns {Promise<Response>}
 */
async function answerTo(page, url, request, signal) {
  if (upstreamFor(url.pathname, page.site.upstreams) === null) return fileResponse(page, url.pathname, request.method, signal);

  const href = rootRelative(url);
  const headers = new Headers(request.headers);
  if (!headers.has('accept')) headers.set('accept', '*/*');
  // A browser sends its own cookies and no others.
  headers.delete('cookie');
  const named = request.credentials !== 'omit';
  for (const [name, value] of Object.entries(page.headers)) {
    if (name !== 'cookie' && !headers.has(name) && (named || name !== 'authorization')) headers.set(name, value);
  }
  await recordRead(page, request.method, href, headers, signal);
  const cookie = page.cookies.header(url.pathname);
  if (named && cookie !== '') headers.set('cookie', cookie);

  // Outside the page, because Node's networking reads the clock and starts timers that
  // aren't the page's.
  const answer = await running.exit(() =>
    forwardRead(
      page.site.upstreams,
      { href, method: request.method, headers, signal },
      { fetch: native.fetch, log: (line, ...values) => { page.unanswered(format(line, ...values).trim().replace(/\s+/gu, ' ')); } },
    ),
  );
  page.runs();
  const { status, statusText, headers: sent, body } = /** @type {NonNullable<typeof answer>} */ (answer);
  if (request.method === 'GET') page.keepRead({ href, as: 'fetch', vary: sent.get('vary') });
  if (named && page !== resting) for (const line of sent.getSetCookie()) page.cookies.receive(line, url, wallClock());
  const shown = new Headers(sent);
  // No script of a browser reads this header.
  shown.delete('set-cookie');
  const empty = typeof body !== 'string' && body.byteLength === 0;
  return new Response(empty ? null : body, { status, statusText, headers: shown });
}

/** The time of day, which the page doesn't count as its own read of the clock. */
function wallClock() {
  return native.performance.timeOrigin + native.performance.now();
}

/** The build proved every file when it wrote it. @param {RequestInit} [init] */
function withoutPin(init = {}) {
  const { integrity: _pin, ...rest } = init;
  return rest;
}

/** @param {Page} page @param {string} pathname @param {string} method @param {AbortSignal} signal */
async function fileResponse(page, pathname, method, signal) {
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' } });
  }
  try {
    const file = within(page.site.publicDir, decodeURIComponent(pathname).slice(1));
    const body = await readFile(file, { signal });
    if (method === 'GET') page.keepRead({ href: pathname, as: 'fetch', vary: null });
    return new Response(method === 'GET' ? body : null, { headers: { 'Content-Type': contentType(file) } });
  } catch {
    signal.throwIfAborted();
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  }
}

/**
 * Ask the read once more for the record, before the page's own request, so the answer
 * the record holds is never newer than the page's. ADR-0155.
 *
 * @param {Page} page
 * @param {string} method
 * @param {string} href
 * @param {Headers} sent
 * @param {AbortSignal} signal
 */
async function recordRead(page, method, href, sent, signal) {
  const { ask } = page.site;
  const asked = Object.fromEntries(sent);
  if (ask === null || !isPageRead(method, asked)) return;
  const headers = recordedHeaders(asked);
  const key = JSON.stringify([href, headers]);
  let read = page.recorded.get(key);
  if (read === undefined) {
    read = running.exit(() => ask({ href, headers }).then((digest) => ({ href, headers, digest })));
    page.recorded.set(key, read);
  }
  // A read the page gives up rejects at once, and the record still learns its answer.
  const given = new Promise((resolve) => {
    signal.addEventListener('abort', resolve, { once: true });
  });
  await Promise.race([read, given]);
  signal.throwIfAborted();
}

/* ── Globals ───────────────────────────────────────────────────────────── */

/** `document`, answering for the running page. */
class PageDocument extends ServerDocumentNode {
  /** @type {unknown[]} */
  adoptedStyleSheets = [];
  readyState = 'complete';
  visibilityState = 'visible';
  hidden = false;
  currentScript = null;
  referrer = '';

  /** @override */
  get firstChild() {
    return currentPage().root.firstChild;
  }

  /** @override */
  get lastChild() {
    return currentPage().root.lastChild;
  }

  /** @override */
  get childNodes() {
    return currentPage().root.childNodes;
  }

  /** @override @param {ServerNode | null} other @returns {boolean} */
  contains(other) {
    return other === this || currentPage().root.contains(other);
  }

  get documentElement() {
    return currentPage().part('html');
  }

  get head() {
    return currentPage().part('head');
  }

  get body() {
    return currentPage().part('body');
  }

  get title() {
    return (this.head.querySelector('title')?.textContent ?? '').replace(/\s+/gu, ' ').trim();
  }

  set title(text) {
    let title = this.head.querySelector('title');
    if (title === null) {
      title = createElement('title');
      this.head.append(title);
    }
    title.textContent = text;
  }

  get baseURI() {
    return currentPage().url.href;
  }

  get URL() {
    return currentPage().url.href;
  }

  /** The visitor's cookies, so a preference kept in one shows in the first render. */
  get cookie() {
    const page = currentPage();
    return page.cookies.readable(page.url.pathname);
  }

  set cookie(line) {
    const page = currentPage();
    page.cookies.write(String(line), page.url, wallClock());
  }

  /** An element that left the page has lost the focus. */
  get activeElement() {
    const { activeElement } = currentPage();
    return activeElement instanceof ServerElement && activeElement.isConnected ? activeElement : this.body;
  }

  set activeElement(element) {
    currentPage().activeElement = element;
  }

  get defaultView() {
    return globalThis;
  }

  hasFocus() {
    return true;
  }

  get location() {
    return pageLocation;
  }

  get forms() {
    return this.getElementsByTagName('form');
  }

  get scrollingElement() {
    return this.documentElement;
  }

  /** @param {string} name */
  createElement(name) {
    return createElement(validElement(name).toLowerCase());
  }

  /** @param {string | null} namespace @param {string} name */
  createElementNS(namespace, name) {
    return createElement(validQualified(name, validElement), namespaceOf(namespace));
  }

  /** @param {unknown} data */
  createTextNode(data) {
    return new ServerText(data);
  }

  /** @param {unknown} data */
  createComment(data) {
    return new ServerComment(data);
  }

  createDocumentFragment() {
    return new ServerFragment();
  }

  /** @param {ServerNode} node @param {boolean} [deep] */
  importNode(node, deep = false) {
    return copy(node, deep, true);
  }

  /** @param {ServerNode} node */
  adoptNode(node) {
    node.remove();
    return node;
  }

  /** @param {ServerNode} root @param {number} [whatToShow] */
  createTreeWalker(root, whatToShow) {
    return new ServerTreeWalker(root, whatToShow);
  }

  /** @param {ServerNode} root @param {number} [whatToShow] */
  createNodeIterator(root, whatToShow) {
    return new ServerNodeIterator(root, whatToShow);
  }

  /** @override @param {string} type @param {never} listener @param {never} [options] */
  addEventListener(type, listener, options) {
    currentPage().documentEvents.addEventListener(type, listener, options);
  }

  /** @override @param {string} type @param {never} listener @param {never} [options] */
  removeEventListener(type, listener, options) {
    currentPage().documentEvents.removeEventListener(type, listener, options);
  }

  /** @override @param {Event} event */
  dispatchEvent(event) {
    return currentPage().documentEvents.dispatchEvent(event);
  }
}

/** `location`, over the running page's address. */
const pageLocation = {
  assign: go,
  replace: go,
  reload: () => {
    const page = currentPage();
    page.fail(new PageLeftError(page.url.href));
  },
  toString: () => currentPage().url.href,
};
for (const name of /** @type {const} */ (['hash', 'host', 'hostname', 'pathname', 'port', 'protocol', 'search'])) {
  Object.defineProperty(pageLocation, name, {
    get: () => currentPage().url[name],
    set: (value) => {
      const to = new URL(currentPage().url);
      to[name] = String(value);
      go(to);
    },
    enumerable: true,
  });
}
Object.defineProperty(pageLocation, 'origin', { get: () => currentPage().url.origin, enumerable: true });
Object.defineProperty(pageLocation, 'href', { get: () => currentPage().url.href, set: go, enumerable: true });

/**
 * A page that moves only its hash stays. Any other URL is another document, which isn't
 * loaded here, so the render ends.
 *
 * @param {string | URL} href
 */
function go(href) {
  const page = currentPage();
  const to = new URL(href, page.url);
  if (to.hash === '' || to.href.split('#', 1)[0] !== page.url.href.split('#', 1)[0]) {
    page.fail(new PageLeftError(to.href));
    return;
  }
  const [oldURL, newURL] = [page.url.href, to.href];
  if (oldURL === newURL) return;
  page.url = to;
  page.state = null;
  page.window.dispatchEvent(eventOf('PopStateEvent', 'popstate', { state: null }));
  page.timer(native.setTimeout, () => page.window.dispatchEvent(eventOf('HashChangeEvent', 'hashchange', { oldURL, newURL })), 0, []);
}

/**
 * A page can take only an address of its own origin, as in a browser.
 *
 * @param {unknown} state
 * @param {string} _title
 * @param {string | URL | null} [href]
 */
function move(state, _title, href) {
  const page = currentPage();
  if (href !== undefined && href !== null) {
    const to = URL.canParse(href, page.url.href) ? new URL(href, page.url) : null;
    if (to === null || to.origin !== page.url.origin || to.username !== page.url.username || to.password !== page.url.password) {
      throw new DOMException(`A history entry can't have the URL ${String(href)} on ${page.url.origin}.`, 'SecurityError');
    }
    page.url = to;
  }
  page.state = structuredClone(state);
}

/** `history`, which only moves the address. */
const pageHistory = {
  get state() {
    return currentPage().state;
  },
  length: 1,
  scrollRestoration: 'auto',
  pushState: move,
  replaceState: move,
  back: () => {},
  forward: () => {},
  go: () => {},
};

/** `performance`, whose marks and measures belong to a page and end with it. */
const pagePerformance = {
  timeOrigin: native.performance.timeOrigin,
  now: () => native.performance.now(),
  /** @param {string} name @param {{ detail?: unknown, startTime?: number }} [options] */
  mark: (name, options = {}) => {
    const entry = {
      name,
      entryType: 'mark',
      startTime: options.startTime ?? native.performance.now(),
      duration: 0,
      detail: options.detail ?? null,
    };
    currentPage().addEntry(entry);
    return entry;
  },
  /** @param {string} name @param {{ start?: number, end?: number, detail?: unknown }} [options] */
  measure: (name, options = {}) => {
    const { start = 0, end = native.performance.now(), detail = null } = typeof options === 'object' ? options : {};
    const entry = { name, entryType: 'measure', startTime: start, duration: end - start, detail };
    currentPage().addEntry(entry);
    return entry;
  },
  /** @param {string} name @param {string} [type] */
  getEntriesByName: (name, type) =>
    currentPage()
      .entries(name)
      .filter((entry) => type === undefined || entry.entryType === type),
  /** @param {string} type */
  getEntriesByType: (type) => currentPage().allEntries().filter((entry) => entry.entryType === type),
  getEntries: () => currentPage().allEntries(),
  clearMarks: () => {},
  clearMeasures: () => {},
};

/** An observer that never sees anything, because nothing is laid out. */
class QuietObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

/** `new Image()`. @param {number} [width] @param {number} [height] */
function imageOf(width, height) {
  const image = createElement('img');
  if (width !== undefined) image.setAttribute('width', width);
  if (height !== undefined) image.setAttribute('height', height);
  return image;
}

/** `new Option()`. @param {string} [text] @param {string} [value] @param {boolean} [initially] @param {boolean} [selected] */
function optionOf(text = '', value, initially = false, selected = false) {
  const option = createElement('option');
  if (text !== '') option.textContent = text;
  if (value !== undefined) option.setAttribute('value', value);
  if (initially) option.setAttribute('selected', '');
  return Object.assign(option, { selected });
}

/** A connection that never opens. A render reads once, and a stream never ends. */
class QuietConnection extends ServerEventTarget {
  readyState = 0;
  close() {}
  send() {}
}

/** @param {string} query */
function pageMedia(query) {
  const wants = /prefers-color-scheme:\s*(dark|light)/u.exec(query)?.[1];
  const hint = currentPage().headers['sec-ch-prefers-color-scheme']?.replaceAll('"', '').trim() ?? 'light';
  return Object.assign(new ServerEventTarget(), { matches: wants === hint, media: query });
}

/** @param {string} name @param {'localStorage' | 'sessionStorage'} property */
function pageProperty(name, property) {
  Object.defineProperty(globalThis, name, { get: () => currentPage()[property], configurable: true });
}

/**
 * Give this process the browser's globals. Call it once, before any of the application's
 * modules loads.
 *
 * @param {Site} site
 * @param {Int32Array<SharedArrayBuffer>} cell Where the number of the page that runs goes
 */
export function installGlobals(site, cell) {
  ran = cell;
  resting = new Page({ url: `${MODULE_ORIGIN}/`, headers: {} }, site);
  open.delete(resting);

  // No visitor waits for the resting page, so its errors go to the server's log.
  const log = console.error;
  resting.fail = (error) => {
    log('render: outside any page:', error);
  };
  console.error = (...values) => {
    const page = visitorPage();
    if (page === undefined) log(...values);
    else page.logged.push(values.map((value) => (value instanceof Error ? value.message : String(value))).join(' '));
  };

  errors.report = (error) => {
    currentPage().fail(error);
  };
  registry.upgradePages = (_name, upgradeIn) => {
    for (const page of open) {
      if (!page.started && page !== running.getStore()) continue;
      page.run(() => {
        upgradeIn(page.root);
      });
    }
  };

  /** @param {typeof setTimeout | typeof setInterval} start */
  const timers =
    (start) =>
    (/** @type {(...args: unknown[]) => void} */ callback, /** @type {number} */ delay, /** @type {unknown[]} */ ...args) => {
      const page = visitorPage();
      return page === undefined ? start(callback, delay, ...args) : page.timer(start, callback, delay, args);
    };
  const setPageTimeout = timers(native.setTimeout);

  const { factory, markup: trustedMarkup } = trustedTypesUnder(site.csp, () => currentPage().policies);
  markup.read = trustedMarkup;

  /** @type {Record<string, unknown>} */
  const globals = {
    window: globalThis,
    self: globalThis,
    document: new PageDocument(),
    location: pageLocation,
    history: pageHistory,
    performance: pagePerformance,
    customElements: registry,
    fetch: pageFetch,
    navigator: {
      get language() {
        return languagesOf(currentPage())[0] ?? 'en';
      },
      get languages() {
        return languagesOf(currentPage());
      },
      onLine: true,
      cookieEnabled: true,
      maxTouchPoints: 0,
      userAgent: 'srl server render',
    },
    isSecureContext: false,
    devicePixelRatio: 1,
    innerWidth: 0,
    innerHeight: 0,
    scrollX: 0,
    scrollY: 0,
    addEventListener: (/** @type {string} */ type, /** @type {never} */ listener, /** @type {never} */ options) => {
      currentPage().window.addEventListener(type, listener, options);
    },
    removeEventListener: (/** @type {string} */ type, /** @type {never} */ listener, /** @type {never} */ options) => {
      currentPage().window.removeEventListener(type, listener, options);
    },
    dispatchEvent: (/** @type {Event} */ event) => currentPage().window.dispatchEvent(event),
    scrollTo: () => {},
    scrollBy: () => {},
    matchMedia: pageMedia,
    getComputedStyle: (/** @type {ServerElement} */ element) => element.style,
    requestAnimationFrame: (/** @type {(now: number) => void} */ callback) =>
      setPageTimeout(() => {
        callback(native.performance.now());
      }, 16),
    cancelAnimationFrame: native.clearTimeout,
    requestIdleCallback: (/** @type {() => void} */ callback) => setPageTimeout(callback, 1),
    cancelIdleCallback: native.clearTimeout,
    setTimeout: setPageTimeout,
    setInterval: timers(native.setInterval),
    setImmediate: pageImmediate,
    queueMicrotask: pageMicrotask,
    MessageChannel: PageChannel,
    reportError: (/** @type {unknown} */ error) => {
      currentPage().fail(error);
    },
    trustedTypes: factory,
    TrustedHTML,
    TrustedScript,
    TrustedScriptURL,
    CSS: { escape: escapeIdentifier },
    Request: PageRequest,
    FormData: PageFormData,
    Image: imageOf,
    Option: optionOf,
    EventTarget: ServerEventTarget,
    Node: ServerNode,
    Element: ServerElement,
    HTMLElement: ServerHTMLElement,
    SVGElement: ServerSVGElement,
    Document: PageDocument,
    DocumentFragment: ServerFragment,
    // No element here has one, so each `instanceof` is false.
    ShadowRoot: class extends ServerFragment {},
    Text: ServerText,
    Comment: ServerComment,
    NodeFilter: { SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_COMMENT: 128 },
    CSSStyleSheet: class {
      replaceSync() {}
      replace() {
        return Promise.resolve(this);
      }
    },
    ResizeObserver: QuietObserver,
    IntersectionObserver: QuietObserver,
    MutationObserver: QuietObserver,
    EventSource: QuietConnection,
    WebSocket: QuietConnection,
    BroadcastChannel: class extends QuietConnection {
      postMessage() {}
    },
    ...elementClasses,
  };
  for (const [name, event] of Object.entries(eventClasses)) globals[name] = event;
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
  }
  pageProperty('localStorage', 'localStorage');
  pageProperty('sessionStorage', 'sessionStorage');

  process.on('uncaughtException', failPage);
  process.on('unhandledRejection', failPage);
}

/**
 * An error nothing caught fails the page it came from. Without one, every open page
 * fails, because any of them may be broken.
 *
 * @param {unknown} error
 */
function failPage(error) {
  const page = running.getStore();
  for (const one of page === undefined ? open : [page]) one.fail(error);
}

/** The languages the visitor accepts, most preferred first. @param {Page} page */
export function languagesOf(page) {
  return (page.headers['accept-language'] ?? '')
    .split(',')
    .map((range) => {
      const [tag = '', ...parameters] = range.split(';').map((part) => part.trim());
      const q = parameters.find((parameter) => parameter.startsWith('q='));
      return { tag, weight: q === undefined ? 1 : Number(q.slice(2)) };
    })
    .filter(({ tag, weight }) => tag !== '' && tag !== '*' && weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(({ tag }) => tag);
}
