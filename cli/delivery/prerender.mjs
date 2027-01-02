/**
 * The prerender document stage. ADR-0148. `srl prerender` renders the same documents again
 * after the build. ADR-0151.
 *
 * Each declared route renders in Chrome or in Node, which `RENDERERS` names, and its
 * document is the fallback with that render in place of the empty root. Its import map is
 * the fallback's, and its head names what the page requested on the way. ADR-0153. Its
 * title and `<meta>` tags are the ones the router wrote for the route. ADR-0157.
 *
 * Every route is read before any document is written, so a page always starts on the
 * fallback. A route that fails doesn't stop the others, and neither does one that answers
 * 400 or above, which gets no document. ADR-0163. `renderDocuments` returns each route's
 * outcome, and the build's stage fails when any route did. ADR-0151.
 *
 * With `recordReads`, each document comes with its render record: the answers its
 * page read through an upstream, and whether the page read the clock. ADR-0155.
 */

import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

import { formatLine, warning } from '../diagnostics/index.mjs';
import { upstreamFor } from '../origin/forwarding.mjs';
import { renderPool } from '../server/pool.mjs';
import { PUBLIC, documentPath, isDocumentRoute } from './artifact-report.mjs';
import { chromeRenderer } from './chrome-renderer.mjs';
import { within, writeWithin } from './output-tree.mjs';
import {
  EMPTY_ROOT,
  PAGE_TIMEOUT_MS,
  answered,
  composeDocument,
  documentLanguage,
  emittedStylesheets,
  redirected,
  withNotes,
} from './page-render.mjs';
import { WORKER } from './service-worker.mjs';

/** @import { ArtifactChunk, ArtifactDocument } from './artifact-report.mjs' */
/** @import { DocumentStage, ServableArtifact } from './build.mjs' */
/** @import { ChromeSite, PageRoute } from './chrome-renderer.mjs' */
/** @import { PageRenderer } from './page-render.mjs' */
/** @import { DocumentRecord } from './render-record.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */

/**
 * How many routes a build renders at once by default, on a machine with as many cores.
 * A build often reads an API over a network, and the wait for its answers overlaps.
 */
const BUILD_CONCURRENCY = 4;

/** The origin a route's page is asked under. No document holds it. */
const PAGE_ORIGIN = 'http://127.0.0.1';

/**
 * The renderers a route can name, with what each of them can't do. `routeHook` says whether
 * a `route` hook can answer the page's requests, and `atOnce` how many pages it takes at
 * once. One that can't check a takeover has no `checkTakeover`.
 *
 * Node has no origin a hook could sit on. It renders one page at a time, because each page
 * loads the modules anew and they define their elements in the one registry of the thread.
 *
 * @type {Record<'chrome' | 'node', { open: (site: RendererSite) => PageRenderer | Promise<PageRenderer>, routeHook: boolean, atOnce: number }>}
 */
const RENDERERS = {
  chrome: { open: chromeRenderer, routeHook: true, atOnce: Infinity },
  node: { open: nodeRenderer, routeHook: false, atOnce: 1 },
};

/** @typedef {ChromeSite & { entry: string, chunks: readonly ArtifactChunk[] }} RendererSite */

/** Each page loads the modules anew, as a browser does for each document. @param {RendererSite} site */
function nodeRenderer({ publicDir, shell, csp, entry, chunks, upstreams, recordReads, timeout }) {
  return renderPool({ publicDir, shell, csp, entry, chunks, upstreams, recordReads, timeout, isolated: true });
}

/**
 * `upstreams` forwards a page's reads under each prefix, as `--proxy` does. `route`
 * is an origin `route` hook for any other request beyond the artifact, consulted
 * before the upstreams and the artifact's files. `recordReads` gives each document
 * its render record, which asks each read once more and watches the page's clock.
 * `concurrency` is how many routes render at once, one unless given. `checkTakeover`
 * loads each finished document once and reports what its takeover lost. `renderer` is what
 * runs the pages, Chrome unless given. Node takes no `route` hook, renders one route at a
 * time, and can't check a takeover. ADR-0162.
 * @typedef {{ renderer?: 'chrome' | 'node', timeout?: number, upstreams?: ReadonlyArray<Upstream>, route?: PageRoute, recordReads?: boolean, concurrency?: number, checkTakeover?: boolean }} PrerenderOptions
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
  const { root, fallback, security, entry, chunks, documents = [] } = artifact;
  const { upstreams = [], concurrency = 1, checkTakeover = false } = options;
  const publicDir = join(root, PUBLIC);
  await admitRoutes(routes, publicDir, upstreams, documents);
  const shell = await readFile(within(root, fallback.path), 'utf8');
  if (shell.split(EMPTY_ROOT).length !== 2) {
    throw new Error(`${fallback.path} must hold one empty ${EMPTY_ROOT}.`);
  }

  const { open, routeHook, atOnce } = RENDERERS[options.renderer ?? 'chrome'];
  if (!routeHook && options.route !== undefined) {
    throw new Error('prerender: a page rendered in Node reads its upstreams, and no route hook.');
  }
  const stylesheets = await emittedStylesheets(publicDir, security);
  const lang = documentLanguage(shell);
  const renderer = await open({
    publicDir,
    shell,
    entry,
    chunks,
    documents: new Set(documents.flatMap(({ route }) => (route === null ? [] : [route]))),
    fallbackFile: within(root, fallback.path),
    csp: security.csp,
    timeout: options.timeout ?? PAGE_TIMEOUT_MS,
    route: options.route,
    upstreams,
    recordReads: options.recordReads ?? false,
  });

  /** @param {string} route @returns {Promise<RouteOutcome>} */
  const outcomeOf = async (route) => {
    const path = documentPath(route);
    /** @type {number | null} */
    let status = null;
    try {
      const page = await renderer.render({
        url: `${PAGE_ORIGIN}${route}`,
        headers: lang === null ? {} : { 'accept-language': lang },
      });
      const { pathname } = new URL(page.url);
      if (pathname !== route) throw withNotes(redirected(pathname), page);
      status = page.status;
      // A file server answers every document with 200, so one for a page that answers an
      // error would call it a good page.
      if (status >= 400) throw new Error(`${answered(status, page.reason)}, so it has no document of its own.`);
      const { record, root: render, head, reads } = page;
      const html = composeDocument(shell, artifact, { root: render, head, reads, stylesheets });
      const losses = checkTakeover ? ((await renderer.checkTakeover?.(route, html)) ?? []) : [];
      return { route, path, html, record, losses, status, error: null };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      return { route, path, html: null, record: null, losses: [], status, error };
    }
  };

  /** @type {RouteOutcome[]} */
  const outcomes = [];
  const waiting = routes.entries();
  const work = async () => {
    for (const [index, route] of waiting) outcomes[index] = await outcomeOf(route);
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, atOnce, routes.length) }, work));
    return outcomes;
  } finally {
    await renderer.close();
  }
}

/**
 * Refuse a route list the artifact can't serve, before a renderer starts.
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
