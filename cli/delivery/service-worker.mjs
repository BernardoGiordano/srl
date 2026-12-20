/**
 * The cache policy the build already decided, in the one process that can act on it.
 *
 * `cacheClass()` in `build.mjs` decides `immutable` or `revalidate` for every emitted
 * file, `verifyPayload` refuses a build that leaves one unknown, and `artifact.json`
 * carries the answer to the release, the HTTP verifier and the benchmark's budgets.
 * This generator carries the same answer into the browser, so a policy stated once at
 * build time is not thrown away at the network boundary.
 *
 * It is generated rather than written. The usual arrangement is a bundler plugin that
 * walks the output directory and writes its own file list, which is a second
 * derivation of a fact this repository already derives, admits and validates. The two
 * drift the first time a naming rule changes on one side. Here the whole input is the
 * report the build just wrote, so the worker cannot precache a URL the artifact does
 * not contain and cannot miss one the entry document already preloads. Both lists come
 * from `entryClosure`, the same function `entryHints` and `groupTemplates` answer
 * with.
 *
 * A Remote's bytes belong to whoever deployed that Remote (ADR-0016, ADR-0017,
 * ADR-0026). A Remote publishes under `/remotes/<name>/<version>/` on its own cadence,
 * and a shell that cached it would hold a copy of a release it does not own past the
 * moment its deployer replaced it. The fetch handler therefore answers for exactly two
 * shapes, the shell's own hash-named `/assets/` and the fixed URLs the shell
 * revalidates, and returns without responding to everything else. API calls, the event
 * stream and every Remote stay on the network.
 *
 * The same ownership decides what activation may delete. An origin can hold caches
 * this Application never wrote, such as a second Application deployed beside it, a
 * Remote, or a cache a page opened itself. The worker retires the names under its own
 * `srl:<app>:` prefix and leaves every other name where it found it.
 *
 * A hash name says nothing about the bytes a tampered origin or CDN serves under it,
 * and a cache-first entry outlives the repair of that origin. So the worker stores
 * only bytes a fetch checked against a pin. The precache fetches each file with the
 * digest the page's import map pins for it. The cache-first handler stores a response
 * only when the page's request carried integrity, because the worker's own fetch then
 * enforces it. A request without integrity goes to the network and leaves no copy.
 * The cache name hashes each precached URL with its digest, so changed bytes get a
 * new cache even under an unchanged URL. ADR-0129.
 *
 * `retiringWorkerSource` is the kill switch. Deployed as `sw.js`, it replaces every
 * installed worker at the next navigation and deletes what they cached.
 *
 * Pure, with facts in and source out. A precache list is asserted without running Vite
 * over a real application, which is what `document-head.mjs` established for the
 * document half of the same question. ADR-0088.
 */

import { createHash } from 'node:crypto';

import { entryClosure, fallbackDocument, publicUrl } from './artifact-report.mjs';

/** @import { ArtifactDocument, ShellArtifactReport } from './artifact-report.mjs' */

/**
 * Where the worker is emitted, and the URL it must be registered from. Not
 * hash-named, and it cannot be. A registration names one URL for the lifetime of an
 * origin, and a browser that could not find last week's URL would keep last week's
 * worker. It is `revalidate` for the same reason `index.html` is.
 */
export const WORKER = 'sw.js';

/**
 * The fixed-URL files startup reads besides its document, in the order it reads them.
 * Each is `revalidate` in `cacheClass()`, which is the same statement in HTTP terms.
 * Its URL never changes, so a cached copy has to be checked before it is believed.
 *
 * `build.json` is here rather than excluded, and the distinction matters. Network
 * first means a running tab still learns about a new release from the network through
 * `@core/application/release.js`, while an offline tab reads the release it started
 * with instead of failing.
 */
const STARTUP = ['/app.manifest.json', '/build.json'];

/**
 * The facts a worker is derived from. A whole `ShellArtifactReport` satisfies the
 * first three, and so does a literal in a test, which is why the subset is named.
 *
 * `templateGroups` is the manifest's half of ADR-0081 rather than the report's. The
 * report says which templates exist and the manifest says which chunk names each, and
 * the build holds both at the moment it calls this. `null` is source delivery, which
 * has no chunks to group by and therefore no entry group to precache.
 *
 * `stylesheet` is the document's own compiled CSS, which `verifyBrowserRoot` has
 * already proved is hash-named, unique and loaded by the entry document. It is not a
 * chunk and reaches no module graph, so nothing else in the build would have named it.
 * Without it the offline shell renders unstyled until a later visit happens to put the
 * file in the cache.
 *
 * `documents` are the report's. Each is precached and revalidated, and an offline
 * navigation gets the document for its route, or the fallback. ADR-0144.
 *
 * @typedef {Pick<ShellArtifactReport, 'app' | 'entry' | 'chunks'> & {
 *   documents: ReadonlyArray<ArtifactDocument>,
 *   templateGroups: Readonly<Record<string, readonly string[]>> | null,
 *   stylesheet: string | null,
 * }} PrecacheFacts
 */

/**
 * `pins` is the page's import-map integrity block, keyed by absolute URL path. Every
 * precached file except the document must appear in it, because the install fetches
 * each one against its digest. ADR-0129.
 *
 * @typedef {PrecacheFacts & { pins: Readonly<Record<string, string>> }} WorkerFacts
 */

/**
 * Everything the worker precaches at install time, as absolute URLs.
 *
 * The precache holds four groups and nothing else: the documents, their stylesheet,
 * the module closure every document names in a `modulepreload`, and the markup those
 * modules define. A cold start on the fallback transfers that set, so an install stores
 * what the browser fetched anyway under a name a second load can find offline. A
 * prerendered document holds its stylesheet and not the other documents, so an install
 * after one fetches those.
 *
 * The stylesheet is in the precache rather than left to the fetch handler, because
 * the handler cannot reach it. A first load requests the CSS from the document, before
 * this worker is installed and controlling the page, so first-use caching would not
 * store it until the second visit and offline would not work until the third.
 *
 * Route chunks, locale bundles and every other immutable file are absent on purpose.
 * They are cached on first use by the fetch handler, which is the difference between
 * an install that costs one screen's bytes and one that costs the whole application.
 *
 * @param {PrecacheFacts} facts
 * @returns {string[]}
 */
export function precacheList(facts) {
  const closure = entryClosure(facts.entry, facts.chunks);
  if (closure.length === 0) {
    throw new Error(
      `service-worker: the report names ${facts.entry}, which is not one of its chunks.`,
    );
  }
  const templates = facts.templateGroups?.entry ?? [];
  const styles = facts.stylesheet === null ? [] : [facts.stylesheet];
  return [
    ...documentUrls(facts),
    ...styles,
    ...closure.map((path) => `/${path}`),
    ...templates,
  ];
}

/**
 * The URL each document is fetched at, the fallback first.
 *
 * @param {Pick<PrecacheFacts, 'documents'>} facts
 * @returns {string[]}
 */
function documentUrls(facts) {
  const fallback = fallbackDocument(facts);
  return [fallback, ...facts.documents.filter((document) => document !== fallback)].map(
    (document) => publicUrl(document.path),
  );
}

/**
 * Each precached URL with the digest its install fetch must match, or null for a
 * document, which is revalidated and carries no pin.
 *
 * A precached file without a pin is refused here, at build time. The worker would
 * otherwise store bytes nothing checked for as long as the cache lives. ADR-0129.
 *
 * @param {WorkerFacts} facts
 * @returns {Array<[string, string | null]>}
 */
function precacheEntries(facts) {
  const documents = new Set(documentUrls(facts));
  return precacheList(facts).map((url) => {
    if (documents.has(url)) return [url, null];
    const pin = facts.pins[url];
    if (pin === undefined) {
      throw new Error(
        `service-worker: ${url} is precached but has no pin in the import map, so the ` +
          'worker could not check the bytes it stores.',
      );
    }
    return [url, pin];
  });
}

/**
 * The worker's source, ready to be written to `public/sw.js`.
 *
 * Classic script rather than a module, because `register()` defaults to
 * `type: 'classic'` and a module worker would be one more thing an adopter's
 * registration call has to agree with the build about.
 *
 * @param {WorkerFacts} facts
 * @returns {string}
 */
export function serviceWorkerSource(facts) {
  const precache = precacheEntries(facts);
  const fallback = publicUrl(fallbackDocument(facts).path);
  const routes = Object.fromEntries(
    facts.documents.map((document) => [document.route, publicUrl(document.path)]),
  );
  const revalidate = [...documentUrls(facts), ...STARTUP];
  // The cache turns over exactly when the bytes in it do. Naming it after the
  // release would turn it over on every deploy including the ones that changed
  // nothing a visitor downloads, and a build of an uncommitted tree has no release
  // to name it after at all, because `ArtifactRelease` is null on both halves there
  // by design. Each URL and its digest are the answer, so changed bytes are a changed
  // name even where the URL stayed the same. ADR-0129.
  const version = createHash('sha256')
    .update(precache.map(([url, pin]) => (pin === null ? url : `${url} ${pin}`)).join('\n'))
    .digest('hex')
    .slice(0, 16);

  return `/*
 * Generated by @srljs/cli from artifact.json. Do not edit: the next build
 * overwrites it, and every URL below is one the build verified it emitted.
 */
'use strict';

const CACHE = ${JSON.stringify(`srl:${facts.app}:${version}`)};
const OWNED = ${JSON.stringify(`srl:${facts.app}:`)};
const FALLBACK = ${JSON.stringify(fallback)};
const ROUTES = new Map(Object.entries(${JSON.stringify(routes, null, 2)}));
const PRECACHE = ${JSON.stringify(precache, null, 2)};
const REVALIDATE = new Set(${JSON.stringify(revalidate)});
const IMMUTABLE = /^\\/assets\\//;
const LOCALE = /^\\/i18n\\/[a-z0-9-]+\\.json$/;

// Every file is fetched against the digest the page pins for it, and nothing is
// stored until all of them arrived intact. A document has no pin, because it is
// revalidated on every load.
async function precache() {
  const responses = await Promise.all(
    PRECACHE.map(async ([url, integrity]) => {
      const response = await fetch(integrity === null ? new Request(url) : new Request(url, { integrity }));
      if (!response.ok) throw new TypeError(url + ' answered ' + String(response.status));
      return [url, response];
    }),
  );
  const cache = await caches.open(CACHE);
  await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

// Which of an origin's caches this worker may delete. One Application, and an
// Application owns the names it wrote, which are \`srl:<app>:<digest>\`. Everything
// else on the origin belongs to somebody else, such as another Application deployed
// here, a Remote under its own publication base, or a cache a page opened itself. A
// worker that deleted every name it did not recognise would throw away data it never
// wrote. Retiring the predecessor is the whole job.
function retired(names) {
  return names.filter((name) => name !== CACHE && name.startsWith(OWNED));
}

// No skipWaiting. A tab running last week's modules must not have this week's
// worker answer its requests, because the two disagree about which hash names what
// and the swap belongs to a moment the application chooses. See
// @core/application/release.js, which is how a tab learns there is one to choose.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(retired(names).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached !== undefined) return cached;
  const response = await fetch(request);
  // Only bytes a pin checked, in a complete, same-origin answer. The fetch above
  // enforces the integrity the page's request carried. A request without it proves
  // nothing about the bytes, and an entry stored under an immutable name would be
  // served for a year. ADR-0129.
  const verified = typeof request.integrity === 'string' && request.integrity !== '';
  if (verified && response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  } catch (cause) {
    const cached = await cache.match(request);
    if (cached !== undefined) return cached;
    throw cause;
  }
}

// The document a route was built with, or the fallback, which boots the application
// and lets the router resolve the path itself.
function documentFor(pathname) {
  const route = pathname.length > 1 ? pathname.replace(/\\/$/, '') : pathname;
  return ROUTES.get(route) ?? FALLBACK;
}

async function shell(request) {
  try {
    return await fetch(request);
  } catch (cause) {
    const document = documentFor(new URL(request.url).pathname);
    const cached = await caches.open(CACHE).then((cache) => cache.match(document));
    if (cached !== undefined) return cached;
    throw cause;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // A navigation goes to the network first. Offline it gets the document built for
  // its route, or the fallback, because the router owns every path on this origin.
  if (request.mode === 'navigate') {
    event.respondWith(shell(request));
    return;
  }

  if (IMMUTABLE.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (REVALIDATE.has(url.pathname) || LOCALE.test(url.pathname)) {
    event.respondWith(networkFirst(request));
    return;
  }

  // Everything else goes to the network untouched, which covers the API, the event
  // stream and every Remote under its own publication base. Not responding is the
  // point, because bytes this artifact did not build are not this worker's to hold.
});
`;
}

/**
 * The kill switch, a worker whose only job is to remove this Application's workers
 * and caches.
 *
 * Deploy its output as `sw.js` when a cache may hold bytes that should not be served,
 * such as after a tampered origin is repaired. The browser revalidates the worker
 * script on every navigation, so the next visit installs this one. It skips waiting,
 * so it replaces the running worker at once instead of after the last tab closes.
 * That holds for every caching worker this module ever generated, because the
 * takeover is the browser's update rule and asks nothing of the old worker.
 *
 * Activation deletes every cache under `srl:<app>:`, unregisters, and claims the open
 * tabs. It has no fetch handler, so those tabs reach the network for everything until
 * they reload without a worker. ADR-0129.
 *
 * @param {{ app: string }} facts
 * @returns {string}
 */
export function retiringWorkerSource(facts) {
  return `/*
 * Generated by @srljs/cli. Do not edit. This worker retires the Application's service
 * worker and deletes its caches.
 */
'use strict';

const OWNED = ${JSON.stringify(`srl:${facts.app}:`)};

// Skips waiting, unlike the caching worker. It answers no request, so no tab can see
// two workers disagree about which hash names what.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name.startsWith(OWNED)).map((name) => caches.delete(name))),
      )
      .then(() => self.registration.unregister())
      .then(() => self.clients.claim()),
  );
});
`;
}
