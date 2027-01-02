/**
 * The render record. What each prerendered document read, so a refresh renders only
 * the documents that would come out different. ADR-0155.
 *
 * A route's document follows from three things: the build, the answers to the reads
 * its page made, and the clock. The record names the build once. For each document
 * it keeps every read the page sent through an upstream, with the page's headers and
 * a digest of the answer, and whether the page read the wall clock.
 *
 * One function asks a read, for the prerender and for a refresh, so their digests
 * compare. The prerender asks before it forwards the page's own request. A write that
 * lands in between leaves the record older than the document, and the next refresh
 * renders it again.
 *
 * A refresh asks each recorded read again, several at once, so one slow answer holds up
 * only the routes that wait on it. A route renders again when the record has
 * no render of it, its document is gone, its page read the clock, or any answer
 * differs. A page that gets the same answers makes the same reads, so the recorded
 * reads are enough to compare. An answer that changes which reads follow changes
 * itself first.
 *
 * Files of the build aren't recorded, because the record names the build.
 *
 * The record also holds the pages the application listed last, with what it read to list
 * them. While those reads answer as before the list is the same one, and nothing has to
 * start the application to ask it. ADR-0167.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

import { askUpstream, upstreamFor } from '../origin/forwarding.mjs';
import { limited } from './limit.mjs';
import { replaceWithin } from './output-tree.mjs';

/** @import { IncomingHttpHeaders } from 'node:http' */
/** @import { Upstream } from '../origin/forwarding.mjs' */

/** The record file's shape. A file of another version is read as empty. */
const VERSION = 1;

/** How long one read may take to answer. */
const ASK_TIMEOUT_MS = 10_000;

/** How many reads wait for an answer at once. The upstream may be one small process. */
const ASKS_AT_ONCE = 8;

/**
 * Request headers the record leaves out. The browser sets them on every request, or
 * they belong to one connection, so a read asked from Node can't send them as the
 * page did.
 */
const BROWSER_HEADERS = new Set([
  'accept-encoding',
  'cache-control',
  'connection',
  'content-length',
  'cookie',
  'dnt',
  'host',
  'if-modified-since',
  'if-none-match',
  'origin',
  'pragma',
  'priority',
  'referer',
  'upgrade-insecure-requests',
  'user-agent',
]);

/**
 * A read the page sent through an upstream. `digest` is null when nothing answered,
 * and a null digest never matches.
 *
 * @typedef {{ href: string, headers: Readonly<Record<string, string>>, digest: string | null }} RecordedRead
 */

/**
 * What one document's render depended on.
 *
 * @typedef {{ clock: boolean, reads: readonly RecordedRead[] }} DocumentRecord
 */

/**
 * The pages an application listed, each with the pattern of its route. `asked` is what the
 * list depended on, and is null when a route's own list failed, so the next refresh asks
 * the application again.
 *
 * @typedef {{ asked: DocumentRecord | null, pages: Readonly<Record<string, string>> }} ListRecord
 */

/** @typedef {{ documents: Readonly<Record<string, DocumentRecord>>, list: ListRecord | null }} RenderRecord */

/** @typedef {(read: Pick<RecordedRead, 'href' | 'headers'>) => Promise<string | null>} Ask */

/**
 * Whether a request the page sent is a read whose answer can reach the render: a
 * `fetch`, an XHR or a script. Images, fonts and stylesheets can't, and an event
 * stream never ends. A request without `Sec-Fetch-Dest` counts.
 *
 * @param {string} method
 * @param {IncomingHttpHeaders} headers
 * @returns {boolean}
 */
export function isPageRead(method, headers) {
  const destination = headers['sec-fetch-dest'];
  return (
    method === 'GET' &&
    (destination === undefined || destination === 'empty' || destination === 'script') &&
    !String(headers.accept ?? '').includes('text/event-stream')
  );
}

/**
 * The headers a page sent with a read, as the record keeps them.
 *
 * @param {IncomingHttpHeaders | Readonly<Record<string, string>>} headers
 * @returns {Record<string, string>}
 */
export function recordedHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(/** @returns {entry is [string, string | string[]]} */ (entry) => entry[1] !== undefined)
      .map(([name, value]) => /** @type {const} */ ([name.toLowerCase(), [value].flat().join(', ')]))
      .filter(([name]) => !BROWSER_HEADERS.has(name) && !name.startsWith('sec-') && !name.startsWith(':'))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * The digest of one answer. Status and `Vary` count, because a document's head hints
 * a read by its `Vary` header. ADR-0153.
 *
 * @param {number} status
 * @param {string | null} vary
 * @param {Uint8Array} body
 * @returns {string}
 */
export function answerDigest(status, vary, body) {
  return createHash('sha256')
    .update(`${String(status)}\n${vary ?? ''}\n`)
    .update(body)
    .digest('hex');
}

/**
 * A function that asks a read through its upstream, as the prerender's forwarding
 * sends the page's request: the same path to the same upstream, with the page's
 * headers and the document's language. It resolves to the answer's digest, or null
 * when nothing answered. Each read is asked once, and at most `ASKS_AT_ONCE` wait at a
 * time.
 *
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {string | null} lang
 * @returns {Ask}
 */
export function asker(upstreams, lang) {
  /** @type {Map<string, Promise<string | null>>} */
  const asked = new Map();
  const limit = limited(ASKS_AT_ONCE);
  // Taken now, because a thread that renders pages replaces the global with the page's.
  const request = globalThis.fetch;
  return (read) => {
    const key = JSON.stringify([read.href, read.headers]);
    let answer = asked.get(key);
    if (answer === undefined) {
      answer = limit(() => askOnce(read, upstreams, lang, request));
      asked.set(key, answer);
    }
    return answer;
  };
}

/**
 * @param {Pick<RecordedRead, 'href' | 'headers'>} read
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {string | null} lang
 * @param {typeof globalThis.fetch} request
 * @returns {Promise<string | null>}
 */
async function askOnce(read, upstreams, lang, request) {
  const upstream = upstreamFor(new URL(read.href, 'http://origin.invalid').pathname, upstreams);
  if (upstream === null) return null;
  const headers = { ...(lang === null ? {} : { 'accept-language': lang }), ...read.headers };
  try {
    const signal = AbortSignal.timeout(ASK_TIMEOUT_MS);
    const response = await askUpstream(upstream, { href: read.href, headers, signal }, request);
    const body = new Uint8Array(await response.arrayBuffer());
    return answerDigest(response.status, response.headers.get('vary'), body);
  } catch {
    return null;
  }
}

/**
 * The record of `build` in `file`. A file that is missing, unreadable, of another
 * version or of another build reads as no record, so every route renders.
 *
 * @param {string} file
 * @param {string} build
 * @returns {Promise<RenderRecord>}
 */
export async function readRecord(file, build) {
  const none = { documents: {}, list: null };
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return none;
  }
  const { version, build: recorded, documents, list = null } = /** @type {Record<string, unknown>} */ (parsed ?? {});
  if (version !== VERSION || recorded !== build || documents === null || typeof documents !== 'object') {
    return none;
  }
  return /** @type {RenderRecord} */ ({ documents, list });
}

/**
 * Write the record of `build` to `file`, renamed into place.
 *
 * @param {string} file
 * @param {string} build
 * @param {RenderRecord} record
 */
export async function writeRecord(file, build, { documents, list }) {
  const written = {
    version: VERSION,
    build,
    ...(list === null ? {} : { list: { ...list, pages: sorted(list.pages) } }),
    documents: sorted(documents),
  };
  await replaceWithin(dirname(file), basename(file), `${JSON.stringify(written, null, 2)}\n`);
}

/** @template T @param {Readonly<Record<string, T>>} byRoute */
function sorted(byRoute) {
  return Object.fromEntries(Object.entries(byRoute).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Why each route has to render again, or null for a route whose document would come
 * out the same. A read many documents share is asked once.
 *
 * @param {readonly string[]} routes
 * @param {Readonly<Record<string, DocumentRecord>>} documents
 * @param {{ ask: Ask, hasDocument: (route: string) => Promise<boolean> }} options
 * @returns {Promise<Map<string, string | null>>}
 */
export async function renderReasons(routes, documents, options) {
  const reasons = await Promise.all(routes.map((route) => reasonFor(route, documents[route], options)));
  return new Map(routes.map((route, at) => [route, reasons[at] ?? null]));
}

/**
 * @param {string} route
 * @param {DocumentRecord | undefined} entry
 * @param {{ ask: Ask, hasDocument: (route: string) => Promise<boolean> }} options
 * @returns {Promise<string | null>}
 */
async function reasonFor(route, entry, { ask, hasDocument }) {
  if (entry === undefined) return 'the record has no render of it';
  if (!(await hasDocument(route))) return 'its document is missing';
  return whatChanged(entry, ask);
}

/**
 * Why a page would come out different from what it read then, or null when it wouldn't. It is
 * the first reason in the order the page read, however the answers arrive.
 *
 * @param {DocumentRecord} entry
 * @param {Ask} ask
 * @returns {Promise<string | null>}
 */
export async function whatChanged(entry, ask) {
  if (entry.clock) return 'its page reads the clock';
  const unanswered = entry.reads.find((read) => read.digest === null);
  if (unanswered !== undefined) return `${unanswered.href} had no answer to record`;
  const digests = await Promise.all(entry.reads.map(ask));
  for (const [at, read] of entry.reads.entries()) {
    if (digests[at] === null) return `${read.href} did not answer`;
    if (digests[at] !== read.digest) return `${read.href} changed`;
  }
  return null;
}
