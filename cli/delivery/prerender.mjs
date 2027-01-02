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
 * The routes are the ones a command names, and with `--pages` the ones the application lists
 * too. `documentRenderer` asks for the list and renders it with one renderer. ADR-0167.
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
  because,
  composeDocument,
  documentLanguage,
  emittedStylesheets,
  redirected,
  withNotes,
} from './page-render.mjs';
import { patternsOf, wholeLists } from './page-list.mjs';
import { WORKER } from './service-worker.mjs';

/** @import { ArtifactChunk, ArtifactDocument } from './artifact-report.mjs' */
/** @import { DocumentStage, ServableArtifact } from './build.mjs' */
/** @import { ChromeSite, PageRoute } from './chrome-renderer.mjs' */
/** @import { PageListing } from './page-list.mjs' */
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
 * A document stage that prerenders `named`, and with `pages` every page the application
 * lists. The returned documents are the fallback first, then one per route, those of `named`
 * first and in the order given. ADR-0167.
 *
 * A route that fails fails the build, which names every route that did, and so does a route
 * whose list fails. Several routes render at once unless `options` says otherwise. ADR-0160.
 * A document whose takeover loses something ships with a warning. ADR-0161.
 *
 * @param {readonly string[]} named
 * @param {PrerenderOptions & { pages?: boolean }} [options]
 * @returns {DocumentStage}
 */
export function prerenderStage(named, { pages = false, ...options } = {}) {
  return async (artifact) => {
    const refusalOf = await routeAdmission(artifact, options.upstreams);
    requireAdmitted(named, refusalOf);
    const renderer = documentRenderer(artifact, {
      checkTakeover: true,
      ...options,
      concurrency: options.concurrency ?? Math.min(BUILD_CONCURRENCY, availableParallelism()),
    });
    /** @type {RouteOutcome[]} */
    let outcomes;
    /** @type {ReadonlyMap<string, string>} */
    let listed = new Map();
    try {
      if (pages) listed = patternsOf(wholeLists((await renderer.list()).lists));
      const { admitted, refused } = admitListed([...new Set([...named, ...listed.keys()])], refusalOf);
      outcomes = [...(await renderer.render(admitted)), ...refused];
    } finally {
      await renderer.close();
    }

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
      const pattern = listed.get(route);
      documents.push({ path, route, fallback: false, ...(pattern === undefined ? {} : { listedBy: pattern }) });
    }
    return documents;
  };
}

/**
 * Each route's document in order, rendered from a servable artifact, or why the route
 * failed. A route that fails doesn't stop the others. Nothing is written, so the caller
 * decides what a failure leaves behind.
 *
 * @param {readonly string[]} routes
 * @param {RenderedArtifact} artifact
 * @param {PrerenderOptions} [options]
 * @returns {Promise<RouteOutcome[]>}
 */
export async function renderDocuments(routes, artifact, options = {}) {
  requireAdmitted(routes, await routeAdmission(artifact, options.upstreams));
  const renderer = documentRenderer(artifact, options);
  try {
    return await renderer.render(routes);
  } finally {
    await renderer.close();
  }
}

/**
 * An artifact to render from. `documents` names the documents it already holds, which a
 * build's own stage has none of. Their directories may be rendered into again.
 *
 * @typedef {ServableArtifact & { documents?: readonly ArtifactDocument[] }} RenderedArtifact
 */

/**
 * The documents and the pages of one artifact, from one renderer. The renderer starts with
 * the first call that needs it, so a refresh that renders nothing starts none.
 *
 * @param {RenderedArtifact} artifact
 * @param {PrerenderOptions} [options]
 */
export function documentRenderer(artifact, options = {}) {
  const { root, fallback, security, entry, chunks, documents = [] } = artifact;
  const { concurrency = 1, checkTakeover = false } = options;
  const publicDir = join(root, PUBLIC);
  const { open, routeHook, atOnce } = RENDERERS[options.renderer ?? 'chrome'];

  const start = async () => {
    const shell = await readFile(within(root, fallback.path), 'utf8');
    if (shell.split(EMPTY_ROOT).length !== 2) {
      throw new Error(`${fallback.path} must hold one empty ${EMPTY_ROOT}.`);
    }
    if (!routeHook && options.route !== undefined) {
      throw new Error('prerender: a page rendered in Node reads its upstreams, and no route hook.');
    }
    const stylesheets = await emittedStylesheets(publicDir, security);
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
      upstreams: options.upstreams ?? [],
      recordReads: options.recordReads ?? false,
    });
    const lang = documentLanguage(shell);
    /** @type {Record<string, string>} */
    const headers = lang === null ? {} : { 'accept-language': lang };
    return { renderer, shell, stylesheets, headers };
  };
  /** @type {ReturnType<typeof start> | null} */
  let started = null;

  /** @param {string} route @param {Awaited<ReturnType<typeof start>>} site @returns {Promise<RouteOutcome>} */
  const outcomeOf = async (route, { renderer, shell, stylesheets, headers }) => {
    const path = documentPath(route);
    /** @type {number | null} */
    let status = null;
    try {
      const page = await renderer.render({ url: `${PAGE_ORIGIN}${route}`, headers });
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
      return failedRoute(route, cause instanceof Error ? cause.message : String(cause), status);
    }
  };

  return {
    /**
     * Ask the application which pages it has. A route whose list failed is in the answer.
     *
     * @returns {Promise<PageListing>}
     */
    list: async () => {
      const { renderer, headers } = await (started ??= start());
      const listing = await renderer.pages({ url: `${PAGE_ORIGIN}/`, headers }).catch((/** @type {unknown} */ cause) => {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`pages: the application could not say which pages it has${because(reason)}.`, { cause });
      });
      if (listing.lists.length === 0) {
        throw new Error('pages: no route of the application has `pages`, so it lists none.');
      }
      return listing;
    },

    /** @param {readonly string[]} routes @returns {Promise<RouteOutcome[]>} */
    render: async (routes) => {
      if (routes.length === 0) return [];
      const site = await (started ??= start());
      /** @type {RouteOutcome[]} */
      const outcomes = [];
      const waiting = routes.entries();
      const work = async () => {
        for (const [index, route] of waiting) outcomes[index] = await outcomeOf(route, site);
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, atOnce, routes.length) }, work));
      return outcomes;
    },

    close: async () => {
      const site = await started?.catch(() => undefined);
      await site?.renderer.close();
    },
  };
}

/** @param {string} route @param {string} error @param {number | null} [status] @returns {RouteOutcome} */
function failedRoute(route, error, status = null) {
  return { route, path: documentPath(route), html: null, record: null, losses: [], status, error };
}

/** Why a route can't have a document in this artifact, or null. @typedef {(route: string) => string | null} RefusalOf */

/**
 * Which routes an artifact can serve a document for, decided before a renderer starts.
 *
 * A first segment that names a file or directory the build emits would put a document
 * inside it, or collide with the worker and the home page written after this stage. A
 * forwarded path belongs to the upstream, so the page never loads there.
 *
 * @param {Pick<RenderedArtifact, 'root' | 'documents'>} artifact
 * @param {ReadonlyArray<Upstream>} [upstreams]
 * @returns {Promise<RefusalOf>}
 */
export async function routeAdmission({ root, documents = [] }, upstreams = []) {
  const taken = new Set([...(await readdir(join(root, PUBLIC))), WORKER, 'index.html']);
  for (const { route } of documents) taken.delete(route?.split('/')[1] ?? '');
  return (route) => {
    if (!isDocumentRoute(route)) {
      return (
        'is not a plain path. Each segment is lowercase letters, digits, ' +
        'dots, dashes or underscores, and the path stays outside /assets/.'
      );
    }
    const first = route.split('/')[1] ?? '';
    if (taken.has(first)) return `would sit inside /${first}, which the build emits.`;
    const upstream = upstreamFor(route, upstreams);
    return upstream === null ? null : `is forwarded to ${upstream.origin.origin}, so it has no document.`;
  };
}

/**
 * Refuse a command that names a route without a document, or one route twice.
 *
 * @param {readonly string[]} routes
 * @param {RefusalOf} refusalOf
 */
export function requireAdmitted(routes, refusalOf) {
  const seen = new Set();
  for (const route of routes) {
    const refusal = refusalOf(route);
    if (refusal !== null) throw new Error(`prerender: ${route} ${refusal}`);
    if (seen.has(route)) throw new Error(`prerender: ${route} is listed twice.`);
    seen.add(route);
  }
}

/**
 * The routes that can have a document, and a failure for each of the others. A page on a list
 * comes from data, so one that can't have a document holds up no other.
 *
 * @param {readonly string[]} routes
 * @param {RefusalOf} refusalOf
 * @returns {{ admitted: string[], refused: RouteOutcome[] }}
 */
export function admitListed(routes, refusalOf) {
  const refused = routes.flatMap((route) => {
    const refusal = refusalOf(route);
    return refusal === null ? [] : [failedRoute(route, `it ${refusal}`)];
  });
  const without = new Set(refused.map(({ route }) => route));
  return { admitted: routes.filter((route) => !without.has(route)), refused };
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
