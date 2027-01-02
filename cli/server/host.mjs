/**
 * Host a built artifact. ADR-0164.
 *
 *   import { serveArtifact } from '@srljs/cli/server/host.mjs';
 *
 *   const site = await serveArtifact({
 *     artifactRoot: 'dist/web',
 *     origin: 'https://example.com',
 *     upstreams: ['/api/=http://127.0.0.1:8001'],
 *     port: 8080,
 *   });
 *   process.once('SIGTERM', () => void site.close());
 *
 * Every response follows from the artifact's report. `cli/origin/` decides which file a URL
 * names and who may ask, and `forwarding.mjs` how a request reaches an upstream. This module
 * adds what the report knows, which is how long each file may be cached, the policy every
 * document carries, and which document answers a URL no file has. With `render`, that last
 * one is a page rendered for the request.
 *
 * It speaks HTTP/1.1 and compresses nothing, because TLS needs a proxy in front anyway and
 * that proxy does both.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  PUBLIC,
  documentFiles,
  fallbackDocument,
  isRemoteReport,
  publicUrl,
  readReport,
} from '../delivery/artifact-report.mjs';
import { printable } from '../diagnostics/index.mjs';
import { forwarding, parseUpstream } from '../origin/forwarding.mjs';
import { serveOrigin } from '../origin/index.mjs';
import { contentType } from '../package/interface.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { RemoteArtifactReport, ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { OriginOptions, RunningOrigin } from '../origin/types.js' */

/** Docker kills a container 10 seconds after it asks it to stop, and a host ends before that. */
const GRACE_MS = 5_000;

/**
 * A report and the directory its `public/` is served from.
 *
 * @template Report
 * @typedef {{ report: Report, publicDir: string }} Served
 */

/** @param {Buffer} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * @typedef {object} HostOptions
 * @property {string} artifactRoot The artifact a build wrote, with its `artifact.json`.
 * @property {string} [servedDir] Where the files are served from, when that isn't the
 *   artifact's own `public/`. It is the directory `srl prerender --out` names.
 * @property {readonly string[]} [remotes] The artifact of each Remote the application
 *   mounts. Each is served under the base its report names.
 * @property {string} [origin] The public origin, such as `https://example.com`. Its
 *   hostname is admitted, and a rendered page reads it as `location.origin`, so `render`
 *   needs it. It is never taken from a request, because a client writes the `Host` header
 *   and a proxy that ends TLS hides the scheme.
 * @property {readonly string[]} [allowedHosts] Other hostnames the site answers for.
 * @property {readonly (string | Upstream)[]} [upstreams] `<prefix>=<origin>`, as `--proxy`
 *   takes. Every method, cookie, stream and WebSocket under the prefix goes there.
 * @property {boolean} [render] Render a page for each URL no file has. ADR-0162.
 * @property {number} [timeout] How many milliseconds a rendered page may take.
 * @property {number} [threads] How many threads may render, which is one for each core, up
 *   to four, and no more than one for each GB of memory, unless given. ADR-0165.
 * @property {number} [queue] How many pages may wait for a thread before the next one gets
 *   a 503, 128 unless given.
 * @property {number} [memory] How many MB of heap each thread may use, 256 unless given.
 * @property {number} [port] 0, an ephemeral one, unless given.
 * @property {string} [host] The address to listen on, `127.0.0.1` unless given.
 * @property {number} [grace] How many milliseconds the answers under way may take to end
 *   once the host closes, 5000 unless given.
 */

/**
 * What an artifact's report says of the origin that serves it, as options for
 * `createOrigin`. An origin that needs a rule of its own on top, such as a test that
 * replaces a document, starts from these.
 *
 * A file the report doesn't list is one a refresh added, or one somebody put there. It is
 * revalidated, and an HTML one still carries the policy. ADR-0151.
 *
 * @param {Served<ShellArtifactReport>} application
 * @param {readonly Served<RemoteArtifactReport>[]} [remotes]
 * @returns {Required<Pick<OriginOptions, 'mounts' | 'headers'>> & { fallback: string }}
 */
export function artifactOrigin({ report, publicDir }, remotes = []) {
  /** @type {Map<string, string>} */
  const cached = new Map();
  for (const served of [{ report, publicDir }, ...remotes]) {
    for (const { path, cache } of served.report.files) {
      const header = served.report.cache[cache];
      if (header !== null) cached.set(join(served.publicDir, publicUrl(path)), header);
    }
  }
  const { files, fallback } = documentFiles(publicDir, report);
  const documents = new Set(files);
  /** @param {string} file */
  const isDocument = (file) => documents.has(file) || (!cached.has(file) && contentType(file).startsWith('text/html'));
  return {
    // `/` matches every path, so it comes last.
    mounts: [...remotes.map((remote) => /** @type {const} */ ([remote.report.base, remote.publicDir])), ['/', publicDir]],
    fallback,
    headers: (_pathname, file) => ({
      'Cache-Control': cached.get(file) ?? report.cache.revalidate,
      ...(isDocument(file) ? { 'Content-Security-Policy': report.security.csp } : {}),
    }),
  };
}

/**
 * Serve an artifact.
 *
 * It reads the report once, so start a new one with each deploy. The files are read from
 * disk for each request, so a document `srl prerender` writes again is served at once.
 *
 * `close()` stops listening, lets the answers under way finish, and ends what is left once
 * `grace` is over. An event stream or a WebSocket lasts until then. Nothing keeps the
 * process alive afterwards.
 *
 * @param {HostOptions} options
 * @returns {Promise<RunningOrigin>}
 */
export async function serveArtifact(options) {
  const { artifactRoot, servedDir, remotes = [], origin, allowedHosts = [], render = false } = options;
  const { timeout, threads, queue, memory } = options;
  const site = origin === undefined ? null : publicOrigin(origin);
  if (render && site === null) {
    throw new Error('host: a page reads the public origin, so `render` needs `origin`, such as https://example.com.');
  }

  const application = await servedApplication(resolve(artifactRoot), servedDir);
  const rules = artifactOrigin(application, await Promise.all(remotes.map(servedRemote)));
  const fallback = await readFile(rules.fallback);
  const upstreams = (options.upstreams ?? []).map((entry) => (typeof entry === 'string' ? parseUpstream(entry) : entry));
  const admitted = [...(site === null ? [] : [site.hostname]), ...allowedHosts];
  const forwards = forwarding(upstreams, { allowedHosts: admitted, log: console.error });
  const limits = { timeout, threads, queue, memory };
  const renderer = site === null || !render ? null : await pageRenderer(site, { artifactRoot, upstreams, ...limits });
  const home = join(application.publicDir, 'index.html');

  /**
   * Whether `/` has a document of its own. A build that rendered none left a copy of the
   * fallback there. A refresh can replace it at any time, and a withdrawn one is gone.
   * ADR-0158.
   */
  const hasHome = async () => {
    const found = await readFile(home).catch(() => null);
    return found !== null && !found.equals(fallback);
  };

  const close = async () => {
    forwards.close();
    await renderer?.close();
  };
  try {
    const running = await serveOrigin(
      {
        ...rules,
        revision: application.revision,
        allowedHosts: admitted,
        route: async (request, response, url) => {
          if (await forwards.route(request, response, url)) return true;
          const reads = request.method === 'GET' || request.method === 'HEAD';
          if (renderer === null || url.pathname !== '/' || !reads || (await hasHome())) return false;
          await renderer.answer(request, response, url);
          return true;
        },
        fallback: renderer?.answer ?? rules.fallback,
      },
      {
        port: options.port ?? 0,
        host: options.host ?? '127.0.0.1',
        grace: options.grace ?? GRACE_MS,
        failed: (cause, request) => {
          console.error('  500  %s  %s', printable(request.url ?? '/'), printable(String(cause)));
        },
      },
    );
    // Without an upstream nothing takes an upgrade, and Node answers the request itself.
    if (upstreams.length > 0) running.server.on('upgrade', forwards.upgrade);
    return {
      ...running,
      close: async () => {
        await running.close();
        await close();
      },
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

/**
 * @param {string} value
 * @returns {URL}
 */
function publicOrigin(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || !/^https?:$/u.test(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error(`host: origin must be the site's public origin, such as https://example.com: ${value}`);
  }
  return url;
}

/**
 * The application's report, and the directory to serve. A deploy that replaced only one of
 * the two is refused here, because each page would name files that aren't there. `revision`
 * names the build, by the report's own bytes.
 *
 * @param {string} root
 * @param {string | undefined} servedDir
 * @returns {Promise<Served<ShellArtifactReport> & { revision: string }>}
 */
async function servedApplication(root, servedDir) {
  const { report, bytes } = await readReport(root);
  if (isRemoteReport(report)) {
    throw new Error(`host: ${root} is a Remote's artifact. Serve the application that mounts it, and name it under remotes.`);
  }
  const publicDir = servedDir === undefined ? join(root, PUBLIC) : resolve(servedDir);
  const { path } = fallbackDocument(report);
  const recorded = report.files.find((file) => file.path === path)?.sha256;
  if (sha256(await readFile(join(publicDir, publicUrl(path)))) !== recorded) {
    throw new Error(`host: ${publicDir} holds another build than the one ${root} describes. Deploy the two together.`);
  }
  return { report, publicDir, revision: sha256(bytes).slice(0, 12) };
}

/**
 * @param {string} artifactRoot
 * @returns {Promise<Served<RemoteArtifactReport>>}
 */
async function servedRemote(artifactRoot) {
  const root = resolve(artifactRoot);
  const { report } = await readReport(root);
  if (!isRemoteReport(report)) throw new Error(`host: ${root} is an application's artifact, not a Remote's.`);
  return { report, publicDir: join(root, PUBLIC) };
}

/**
 * Answers a request with its page, under the site's public origin.
 *
 * @param {URL} site
 * @param {Parameters<typeof import('./renderer.mjs').createRenderer>[0]} options
 */
async function pageRenderer(site, options) {
  // Loaded here, because a host of files alone needs neither the DOM nor its parser.
  const { createRenderer } = await import('./renderer.mjs');
  const { respond, close } = await createRenderer(options);
  return {
    close,
    /** @param {IncomingMessage} request @param {ServerResponse} response @param {URL} url */
    answer: async (request, response, url) => {
      const visitor = new AbortController();
      response.once('close', () => { visitor.abort(); });
      const page = await respond(
        new Request(`${site.origin}${url.pathname}${url.search}`, {
          method: request.method ?? 'GET',
          headers: Object.entries(request.headers).map(([name, value]) => /** @type {[string, string]} */ ([name, String(value)])),
          signal: visitor.signal,
        }),
      ).catch((/** @type {unknown} */ cause) => {
        if (visitor.signal.aborted) return null;
        throw cause;
      });
      // The visitor left, so nobody reads an answer.
      if (page === null) return;
      const body = Buffer.from(await page.arrayBuffer());
      const cookies = page.headers.getSetCookie();
      response.writeHead(page.status, {
        ...Object.fromEntries(page.headers),
        // Each cookie keeps a header of its own, and the object above holds only the last.
        ...(cookies.length === 0 ? {} : { 'set-cookie': cookies }),
        // A HEAD renders its page and sends none of it, so its length isn't known here.
        ...(request.method === 'HEAD' ? {} : { 'Content-Length': String(body.byteLength) }),
      });
      response.end(body);
    },
  };
}
