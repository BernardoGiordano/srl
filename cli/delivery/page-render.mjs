/**
 * What a page's render is, whichever renderer runs the page. ADR-0166.
 *
 * Chrome runs a page in `chrome-renderer.mjs`, and Node in `cli/server/pool.mjs`. Each is a
 * `PageRenderer`, and neither knows the other. What both must agree on is here.
 *
 * - The names the library leaves in a page for whoever renders it.
 * - Which render may become a document, and how the document is written around it.
 * - How a read of the wall clock is noticed.
 * - The words that say why a page has no document.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LIB } from '../package/interface.mjs';
import { withRouteHead } from './document-head.mjs';
import { within } from './output-tree.mjs';
import { misread } from './read-back.mjs';

/** @import { ArtifactSecurity } from './artifact-report.mjs' */
/** @import { HeadFacts, HeadTag, RouteHead, RouteRead } from './document-head.mjs' */
/** @import { PageListing } from './page-list.mjs' */
/** @import { DocumentRecord } from './render-record.mjs' */

/* ── The interface ─────────────────────────────────────────────────────── */

/**
 * One way to run an artifact's pages.
 *
 * `render` resolves once the page's navigation has ended and its render has settled. It
 * rejects when the page gave no answer, because its navigation failed, it threw, it ran out
 * of time, or its render may not become a document. A page that leaves for another document
 * rejects with a `PageLeftError`. Once `signal` aborts, the page ends and the call rejects
 * with the signal's reason.
 *
 * `pages` starts the application on a page and asks its routes which pages they have,
 * without drawing one. It rejects when the application gave its routes to nobody, and a
 * route whose own list fails is part of the answer. ADR-0167.
 *
 * `checkTakeover` loads a route's finished document as a first visit does, and resolves to
 * what its takeover lost. ADR-0161. A renderer that can't load a document leaves it out.
 *
 * @typedef {{
 *   render: (request: PageRequest, signal?: AbortSignal) => Promise<PageRender>,
 *   pages: (request: PageRequest) => Promise<PageListing>,
 *   checkTakeover?: (route: string, html: string) => Promise<readonly string[]>,
 *   close: () => Promise<void>,
 * }} PageRenderer
 */

/**
 * A page to render. Chrome renders for no visitor, so it reads `accept-language` and
 * refuses a request with any other header.
 *
 * @typedef {{ url: string, headers: Readonly<Record<string, string>> }} PageRequest
 */

/**
 * A page whose navigation ended, with what it asked for.
 *
 * `url` is where the navigation ended, which is another path when a guard or a redirect
 * sent the visitor on. `status` and `reason` are the router's own `NavigationOutcome`, and
 * the reason is for the log alone. `logged` holds the errors the page logged, and
 * `unreachable` the reads no upstream answered.
 *
 * `attributes` are what the page wrote on `<html>`, such as the language and the theme, and
 * `cookies` the `Set-Cookie` lines its reads were answered with. They belong to one
 * visitor's document, so Chrome leaves both empty.
 *
 * @typedef {{
 *   url: string,
 *   status: number,
 *   reason: string | null,
 *   root: string,
 *   head: HeadTag[],
 *   reads: RouteRead[],
 *   record: DocumentRecord | null,
 *   attributes: Array<{ name: string, value: string }>,
 *   cookies: readonly string[],
 * } & PageNotes} PageRender
 */

/** @typedef {{ logged: readonly string[], unreachable: readonly string[] }} PageNotes */

/** A page that gave no answer, with the cookies its reads were answered with until then. */
export class PageError extends Error {
  /** @type {readonly string[]} */
  cookies = [];
}

/** The page loads another document, so nothing it drew is its answer. */
export class PageLeftError extends PageError {
  /** @param {string} href Where it goes */
  constructor(href) {
    super(`it left for ${href}, so it has no document of its own.`);
    this.href = href;
  }
}

/* ── The page protocol ─────────────────────────────────────────────────── */

/**
 * The names the library leaves in a page. They are repeated here, because importing the
 * router would load the browser runtime into Node. A rename that misses this file makes
 * every render time out.
 */

/** The router's measure of a navigation that ended. Its detail is a `NavigationOutcome`. */
export const NAVIGATION_MEASURE = 'srl:navigation';

/** The mark the router leaves once it is attached. */
export const ROUTER_MARK = 'srl:router';

/** The mark the library leaves for each thing a takeover lost. */
export const TAKEOVER_MARK = 'srl:takeover';

/** The attribute the router's head module marks each element it wrote with. */
export const HEAD_MARK = 'data-srl-head';

/** The page's flag for a read of the wall clock, under `Symbol.for`. */
export const CLOCK_READ = 'srl.prerender.clock';

/** The library's own settle helper. ADR-0079. */
export const SETTLED_FILE = join(LIB, 'core', 'elements', 'settled.js');

/** How long a page may take to settle, unless its caller says otherwise. */
export const PAGE_TIMEOUT_MS = 30_000;

/** How a navigation ended. @typedef {{ failed: boolean, status: number, reason: string | null }} Ended */

/* ── Admission ─────────────────────────────────────────────────────────── */

/** The attributes each element the head module writes may carry. */
const HEAD_ATTRIBUTES = new Map([
  ['title', new Set([HEAD_MARK])],
  ['meta', new Set(['name', 'property', 'content', HEAD_MARK])],
]);

/**
 * What a page shows once its navigation ended. `scripts` counts the `<script>` elements in
 * its root, and `nodes` is what `nodesWritten` lists for it.
 *
 * @typedef {Ended & { root: string | null, nodes: readonly string[], head: HeadTag[], scripts: number }} Capture
 */

/**
 * The page's render and head, or a refusal when they may not become a document.
 *
 * A marked head element is admitted only as the router writes one, because the document
 * carries it to every visitor. A render is admitted only when a browser reads it back as
 * the page wrote it, so no text a page held becomes markup. ADR-0170.
 *
 * @param {Capture} capture
 * @returns {{ root: string, head: HeadTag[] }}
 */
export function admitCapture({ failed, reason, root, nodes, head, scripts }) {
  if (failed) throw new Error(navigationFailed(reason));
  if (root === null) throw new Error('the page has no <app-root>');
  if (scripts > 0) throw new Error('its render holds a <script>');
  const changed = misread(root, nodes);
  if (changed !== null) throw new Error(`its render holds ${changed}`);
  for (const { name, attrs } of head) {
    const allowed = HEAD_ATTRIBUTES.get(name);
    const named = attrs.filter((attr) => attr.name === 'name' || attr.name === 'property').length;
    if (allowed === undefined || attrs.some((attr) => !allowed.has(attr.name)) || (name === 'meta' && named !== 1)) {
      throw new Error(`its head marks a <${name}> the router doesn't write`);
    }
  }
  return { root, head };
}

/* ── Composition ───────────────────────────────────────────────────────── */

/** The fallback's empty root, which each page's render replaces. */
export const EMPTY_ROOT = '<app-root></app-root>';

/**
 * A page's whole document, which is the fallback with the page's head and its render in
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

/* ── The clock ─────────────────────────────────────────────────────────── */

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

/* ── Words ─────────────────────────────────────────────────────────────── */

/** @param {string} path */
export function redirected(path) {
  return `it redirected to ${path}, so it has no document of its own`;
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
export function navigationFailed(reason) {
  return `its navigation failed${because(reason)}`;
}

/** @param {string | null} reason */
export function because(reason) {
  return reason === null ? '' : `, because ${clause(reason)}`;
}

/** A reason as part of a longer sentence. @param {string} reason */
function clause(reason) {
  return reason.trim().replace(/\.+$/u, '');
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
 * Why a page gave no answer, with what it logged and the upstreams that didn't answer.
 *
 * @param {unknown} cause
 * @param {PageNotes} notes
 * @returns {PageError}
 */
export function withNotes(cause, { logged, unreachable }) {
  if (cause instanceof PageLeftError) return cause;
  const said = [
    `${cause instanceof Error ? cause.message : String(cause)}.`,
    ...(logged.length === 0 ? [] : [`The console logged: ${logged.join(' | ')}.`]),
    ...(unreachable.length === 0 ? [] : [`No upstream answered: ${unreachable.join(' | ')}.`]),
  ];
  return new PageError(said.join(' '), { cause });
}
