/**
 * The forwarding rule. A URL prefix goes to an upstream instead of the mounts.
 * ADR-0149.
 *
 * It is entered in two ways. `forwarding` gives an origin a `route` of its own, so the
 * origin's interface stays proxy-free (ADR-0075). `forwardRead` answers code that holds no
 * socket.
 *
 *   srl serve --proxy           every method, and upgrades. ADR-0134.
 *   srl build --proxy           a prerender's reads, GET and HEAD only, so a page that
 *                               counts a visit or saves a draft writes nothing.
 *   a page rendered in Node     its `fetch`, with the same reads and the same answers.
 *   the render record           the reads it asks again. ADR-0155.
 *
 * Each takes `<prefix>=<origin>`, repeatable. A prefix matches on a segment boundary and
 * stays in the forwarded path. Status and headers come back untouched, a redirect
 * included, and only Host is rewritten.
 *
 * Zero dependencies, like the origin it sits beside.
 */

import { STATUS_CODES, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream';

import { printable } from '../diagnostics/index.mjs';
import { admitsHost, requestUrl } from './index.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { Duplex } from 'node:stream' */

/**
 * One prefix and the upstream it forwards to.
 *
 * @typedef {{ prefix: string, origin: URL }} Upstream
 */

/** @typedef {(format: string, ...values: string[]) => void} Log */

/**
 * @typedef {object} Forwarding
 * @property {(request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean>} route
 *   An origin `route` hook. True when the request was forwarded or refused.
 * @property {(request: IncomingMessage, socket: Duplex, head: Buffer) => void} upgrade
 *   A listener for the server's `upgrade` event.
 * @property {() => void} close Ends every joined socket.
 */

/** The methods a read-only forwarding passes. */
const READS = new Set(['GET', 'HEAD']);

/** @typedef {{ status: number, headers: Record<string, string>, body: string }} OwnAnswer */

/** What a read-only forwarding answers a write. @type {OwnAnswer} */
const READ_ONLY = {
  status: 405,
  headers: { Allow: 'GET, HEAD', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: 'read_only', detail: 'this origin forwards GET and HEAD only' }),
};

/**
 * What a request gets whose upstream didn't answer.
 *
 * @param {URL} origin
 * @returns {OwnAnswer}
 */
function unanswered(origin) {
  return {
    status: 502,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ error: 'backend_unavailable', detail: `nothing answered on ${origin.origin}` }),
  };
}

/** The line a request without an answer leaves in the log. */
const UNANSWERED_LINE = '  502  %s  %s';

/**
 * `/api/=http://127.0.0.1:8001` as an upstream.
 *
 * Refused when parsed rather than at the first request, because a typo in an origin
 * is a startup error and not a 502 half an hour later. The trailing slash is dropped,
 * so `/api/` and `/api` mean the same prefix.
 *
 * @param {string} value
 * @returns {Upstream}
 */
export function parseUpstream(value) {
  const separator = value.indexOf('=');
  if (separator === -1) {
    throw new Error(
      `--proxy ${value} is not <prefix>=<origin>. For example: --proxy /api/=http://127.0.0.1:8001`,
    );
  }

  const prefix = value.slice(0, separator);
  const target = value.slice(separator + 1);
  if (!prefix.startsWith('/')) {
    throw new Error(`--proxy prefix ${prefix} does not start with "/".`);
  }

  let origin;
  try {
    origin = new URL(target);
  } catch {
    throw new Error(
      `--proxy origin ${target} is not a URL. For example: --proxy ${prefix}=http://127.0.0.1:8001`,
    );
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    throw new Error(`--proxy origin ${target} is not http or https.`);
  }

  return { prefix: prefix.endsWith('/') ? prefix.slice(0, -1) : prefix, origin };
}

/**
 * The upstream a path belongs to, or null when it belongs to the mounts.
 *
 * Matched on a segment boundary, so /api never claims /apiary. The first match
 * wins, so a more specific prefix goes first.
 *
 * @param {string} pathname
 * @param {ReadonlyArray<Upstream>} upstreams
 * @returns {Upstream | null}
 */
export function upstreamFor(pathname, upstreams) {
  for (const upstream of upstreams) {
    if (pathname === upstream.prefix || pathname.startsWith(`${upstream.prefix}/`)) return upstream;
  }
  return null;
}

/**
 * Forwarding over `upstreams`, for one origin.
 *
 * The route runs before the origin's method check and history fallback. A
 * `POST /api/session` must reach the backend, and a GET of a path the backend owns
 * must 404 from the backend, not return index.html.
 *
 * `readOnly` answers anything but GET and HEAD with a 405, and any upgrade too, so
 * the upstream never sees them.
 *
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {{ readOnly?: boolean, allowedHosts?: ReadonlyArray<string>, log?: Log }} [options]
 *   `allowedHosts` is the origin's, for the upgrade listener's Host admission.
 * @returns {Forwarding}
 */
export function forwarding(upstreams, options = {}) {
  const readOnly = options.readOnly ?? false;
  const allowedHosts = options.allowedHosts ?? [];
  const log = options.log ?? (() => undefined);

  /** @type {Set<Duplex>} */
  const tunnels = new Set();

  return {
    route: (request, response, url) => {
      const upstream = upstreamFor(url.pathname, upstreams);
      if (upstream === null) return Promise.resolve(false);
      if (readOnly && (!READS.has(request.method ?? '') || request.headers.upgrade !== undefined)) {
        response.writeHead(READ_ONLY.status, READ_ONLY.headers).end(READ_ONLY.body);
        return Promise.resolve(true);
      }
      forward(request, response, url, upstream.origin, log);
      return Promise.resolve(true);
    },

    // An upgrade skips the request handler, so it meets Host admission here.
    upgrade: (request, socket, head) => {
      socket.on('error', () => undefined);
      if (!admitsHost(request.headers.host, allowedHosts)) {
        refuseUpgrade(socket, 403);
        return;
      }
      const url = requestUrl(request);
      if (url === null) {
        refuseUpgrade(socket, 400);
        return;
      }
      const upstream = upstreamFor(url.pathname, upstreams);
      if (upstream === null) {
        refuseUpgrade(socket, 404);
        return;
      }
      if (readOnly) {
        refuseUpgrade(socket, 405);
        return;
      }
      forwardUpgrade(request, socket, head, url, upstream.origin, log, tunnels);
    },

    // A joined socket has left the server's books, so closing the server would
    // leave it open.
    close: () => {
      for (const socket of tunnels) socket.destroy();
      tunnels.clear();
    },
  };
}

/**
 * Send one read to an upstream. It rejects when nothing answers.
 *
 * A redirect comes back as one, because whoever asked follows it. Reads share the
 * connections Node keeps open. `forward` can't, because a write may be lost on one.
 *
 * @param {Upstream} upstream
 * @param {{ href: string, method?: string, headers?: HeadersInit, signal: AbortSignal }} read
 *   `href` is a path and query of the page's origin.
 * @param {typeof globalThis.fetch} fetch
 * @returns {Promise<Response>}
 */
export function askUpstream(upstream, { href, method = 'GET', headers, signal }, fetch) {
  const sent = new Headers(headers);
  sent.delete('host');
  return fetch(new URL(href, upstream.origin), { method, headers: sent, redirect: 'manual', signal });
}

/**
 * Answer a request as a read-only `route` does, for a page that has no socket to send it
 * through. Null when the path belongs to the mounts.
 *
 * The answer is read to its end. It rejects only when the signal aborts.
 *
 * @param {ReadonlyArray<Upstream>} upstreams
 * @param {{ href: string, method: string, headers: Headers, signal: AbortSignal }} request
 * @param {{ fetch: typeof globalThis.fetch, log: Log }} options
 * @returns {Promise<{ status: number, statusText: string, headers: Headers, body: ArrayBuffer | string } | null>}
 */
export async function forwardRead(upstreams, request, { fetch, log }) {
  const upstream = upstreamFor(new URL(request.href, 'http://origin.invalid').pathname, upstreams);
  if (upstream === null) return null;
  /** @param {OwnAnswer} answer */
  const own = ({ status, headers, body }) => ({
    status,
    statusText: STATUS_CODES[status] ?? '',
    headers: new Headers(headers),
    body,
  });
  if (!READS.has(request.method)) return own(READ_ONLY);
  try {
    const response = await askUpstream(upstream, request, fetch);
    const { status, statusText, headers } = response;
    return { status, statusText, headers, body: await response.arrayBuffer() };
  } catch (cause) {
    request.signal.throwIfAborted();
    // Node's `fetch` says only that it failed, and keeps the reason in its cause.
    const reason = cause instanceof Error && cause.cause !== undefined ? cause.cause : cause;
    log(UNANSWERED_LINE, printable(request.href), printable(String(reason)));
    return own(unanswered(upstream.origin));
  }
}

/**
 * The target an upstream is sent. It is the browser's own text, because a parsed URL
 * spells some paths another way. A target that is a whole URL names this origin, so only
 * its path goes on.
 *
 * @param {IncomingMessage} request
 * @param {URL} url
 * @returns {string}
 */
function targetOf(request, url) {
  return request.url?.startsWith('/') === true ? request.url : `${url.pathname}${url.search}`;
}

/**
 * Forward one request upstream and stream the answer back, headers and status
 * untouched.
 *
 * Untouched is what makes it useful. Set-Cookie arrives with whatever Path,
 * SameSite and HttpOnly the backend chose, a 401 stays a 401, and the browser
 * follows a redirect itself, so the application sees what it will see through nginx.
 * Host is rewritten, because a backend may route on it. That hides the browser's
 * Host from the backend, so the origin admits the Host before this runs.
 *
 * The body is piped, not buffered, so an upload never sits in this process's memory. The
 * headers go out before the first byte of the answer's body, so an event stream opens
 * before its first event.
 *
 * Each request has a connection of its own. An upstream may close an idle one just as the
 * next request is written to it, and a write lost that way can't be sent again.
 *
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 * @param {URL} url
 * @param {URL} origin
 * @param {Log} log
 */
function forward(request, response, url, origin, log) {
  const send = origin.protocol === 'https:' ? httpsRequest : httpRequest;

  const upstream = send(
    {
      protocol: origin.protocol,
      hostname: origin.hostname,
      port: origin.port,
      path: targetOf(request, url),
      method: request.method,
      headers: { ...request.headers, host: origin.host },
      agent: false,
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      response.flushHeaders();
      // Whichever side stops early ends the other, so a cut answer never looks whole.
      pipeline(upstreamResponse, response, () => undefined);
    },
  );

  // A browser that hangs up before the answer ends ends the upstream request too.
  // Otherwise the upstream socket stays open, paused, until the backend times it
  // out, and it holds the process open until then.
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });

  // A backend that is not running is the ordinary case, since it is a separate
  // process. It reads as one line naming the origin nothing answered on.
  upstream.on('error', (cause) => {
    if (response.destroyed) return;
    // What is left of an upload is read and dropped, so the connection can go on.
    request.unpipe(upstream);
    request.resume();
    log(UNANSWERED_LINE, printable(request.url ?? '/'), printable(String(cause)));
    const { status, headers, body } = unanswered(origin);
    if (!response.headersSent) response.writeHead(status, headers);
    response.end(body);
  });

  request.pipe(upstream);
}

/**
 * A status line and nothing else, for a socket no `ServerResponse` owns.
 *
 * @param {Duplex} socket
 * @param {number} status
 */
function refuseUpgrade(socket, status) {
  socket.end(
    `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ''}\r\n` +
      'Connection: close\r\nContent-Length: 0\r\n\r\n',
  );
}

/**
 * The head of an upstream response, as bytes for the browser's socket. Raw headers
 * keep the backend's casing and every repeated header, Set-Cookie included.
 *
 * @param {IncomingMessage} message
 * @param {ReadonlyArray<string>} [dropped] lowercase names to leave out
 * @param {string} [extra] header lines to append, each ending in CRLF
 */
function responseHead(message, dropped = [], extra = '') {
  let head = `HTTP/1.1 ${String(message.statusCode)} ${message.statusMessage ?? ''}\r\n`;
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    const name = message.rawHeaders[index] ?? '';
    if (dropped.includes(name.toLowerCase())) continue;
    head += `${name}: ${message.rawHeaders[index + 1] ?? ''}\r\n`;
  }
  return `${head}${extra}\r\n`;
}

/**
 * Forward one upgrade upstream and, once the backend switches protocols, join the
 * two sockets byte for byte.
 *
 * A WebSocket needs it. Without this, a page developed behind `--proxy` opens its
 * socket on the backend's own origin, an address it never has once nginx serves
 * both on one.
 *
 * The rules are `forward`'s. Host is rewritten after the Host admission, and Origin
 * reaches the backend untouched, so the backend's own check decides whether a page
 * may connect, as it does behind nginx. A backend that declines answers an ordinary
 * response, which reaches the browser as written.
 *
 * @param {IncomingMessage} request
 * @param {Duplex} socket
 * @param {Buffer} head bytes the browser sent after its request head
 * @param {URL} url
 * @param {URL} origin
 * @param {Log} log
 * @param {Set<Duplex>} open the joined sockets, so closing can end them
 */
function forwardUpgrade(request, socket, head, url, origin, log, open) {
  const send = origin.protocol === 'https:' ? httpsRequest : httpRequest;

  const upstream = send({
    protocol: origin.protocol,
    hostname: origin.hostname,
    port: origin.port,
    path: targetOf(request, url),
    method: request.method,
    headers: { ...request.headers, host: origin.host },
  });

  socket.on('error', () => {
    upstream.destroy();
  });

  upstream.on('upgrade', (response, tunnel, tunnelHead) => {
    open.add(socket);
    open.add(tunnel);
    const drop = () => {
      open.delete(socket);
      open.delete(tunnel);
      socket.destroy();
      tunnel.destroy();
    };
    tunnel.on('error', drop);
    tunnel.on('close', drop);
    socket.on('close', drop);

    socket.write(responseHead(response));
    if (tunnelHead.length > 0) socket.write(tunnelHead);
    if (head.length > 0) tunnel.write(head);
    tunnel.pipe(socket);
    socket.pipe(tunnel);
  });

  // The body arrives decoded, so the chunked framing goes and the connection's close
  // ends the body instead.
  upstream.on('response', (response) => {
    socket.write(responseHead(response, ['transfer-encoding', 'connection'], 'Connection: close\r\n'));
    response.pipe(socket);
  });

  upstream.on('error', (cause) => {
    log(UNANSWERED_LINE, printable(request.url ?? '/'), printable(String(cause)));
    if (socket.writable) refuseUpgrade(socket, 502);
  });

  upstream.end();
}
