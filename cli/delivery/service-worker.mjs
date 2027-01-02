/**
 * Generate the service worker from the artifact report. ADR-0088.
 *
 * The worker applies the cache classes the build decided. Its precache list comes from
 * `entryClosure`, the function `entryHints` and `groupTemplates` also use, so it names only
 * files the artifact contains.
 *
 * It answers for two shapes, the shell's own hash-named `/assets/` and the fixed URLs the
 * shell revalidates. API calls, the event stream and every Remote stay on the network. A
 * Remote's bytes belong to whoever deployed it, on its own cadence. ADR-0017.
 *
 * Activation deletes only caches under its own `srl:<app>:` prefix, because an origin can
 * hold caches this application never wrote.
 *
 * A hash in a name proves nothing about the bytes a tampered origin serves, and a cache-first
 * entry outlives the repair of that origin. So the worker stores only bytes a fetch checked
 * against a pin. The precache fetches each file with its digest from the page's import map.
 * The cache-first handler stores a response only when the page's request carried integrity.
 * The cache name hashes each precached URL with its digest. ADR-0129.
 *
 * `retiringWorkerSource` is the kill switch. Deployed as `sw.js`, it replaces every
 * installed worker at the next navigation and deletes what they cached.
 *
 * Pure, with facts in and source out.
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
 * first three.
 *
 * `templateGroups` comes from the manifest, which says which chunk names each template.
 * `null` is source delivery, which has no chunks to group by.
 *
 * `stylesheet` is the document's compiled CSS. It is in no module graph, and without it the
 * offline shell renders unstyled.
 *
 * `documents` are the report's. Only the fallback is precached. The worker keeps a
 * route's document once a navigation brings it. ADR-0088.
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
 * The precache holds the fallback document, the stylesheet, the module closure every
 * document names in a `modulepreload`, and the markup those modules define. A cold start on
 * the fallback transfers the same set.
 *
 * Route documents are absent, because the install would grow with the site. ADR-0088.
 *
 * A first load requests the stylesheet before this worker controls the page, so the fetch
 * handler couldn't store it until the second visit.
 *
 * The fetch handler caches route chunks, locale bundles and every other immutable file on
 * first use.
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
  return [fallbackUrl(facts), ...styles, ...closure.map((path) => `/${path}`), ...templates];
}

/**
 * The URL the fallback document is fetched at.
 *
 * @param {Pick<PrecacheFacts, 'documents'>} facts
 * @returns {string}
 */
function fallbackUrl(facts) {
  return publicUrl(fallbackDocument(facts).path);
}

/**
 * Each precached URL with the digest its install fetch must match, or null for the
 * fallback, which is revalidated and carries no pin.
 *
 * A precached file without a pin is refused here, at build time. The worker would
 * otherwise store bytes nothing checked for as long as the cache lives. ADR-0129.
 *
 * @param {WorkerFacts} facts
 * @returns {Array<[string, string | null]>}
 */
function precacheEntries(facts) {
  const fallback = fallbackUrl(facts);
  return precacheList(facts).map((url) => {
    if (url === fallback) return [url, null];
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
  const fallback = fallbackUrl(facts);
  const revalidate = [fallback, ...STARTUP];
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
const PRECACHE = ${JSON.stringify(precache, null, 2)};
const REVALIDATE = new Set(${JSON.stringify(revalidate)});
const IMMUTABLE = /^\\/assets\\//;
const LOCALE = /^\\/i18n\\/[a-z0-9-]+\\.json$/;

// Every file is fetched against the digest the page pins for it, and nothing is
// stored until all of them arrived intact. The fallback has no pin, because it is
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

// A path of this origin as a request. One that begins with "//" would name another
// host, and the URL parser drops the "/." that keeps it a path.
function rootRelative(path) {
  return path.startsWith('//') ? '/.' + path : path;
}

// The key a page is kept under. A trailing slash names the same page.
function pageKey(pathname) {
  return rootRelative(pathname.length > 1 ? pathname.replace(/\\/$/, '') : pathname);
}

// Keeps a document a navigation brought, so the page opens offline later. Only a
// complete HTML answer from this origin that the server lets a browser store.
async function keep(pathname, response) {
  if (!response.ok || response.type !== 'basic' || response.redirected) return;
  const type = response.headers.get('Content-Type') ?? '';
  const control = response.headers.get('Cache-Control') ?? '';
  if (!type.startsWith('text/html') || /\\bno-store\\b/i.test(control)) return;
  const cache = await caches.open(CACHE);
  await cache.put(pageKey(pathname), response);
}

// The pages open when this worker installs were loaded before it existed, and the
// page that registered it is one of them. A page that fails to arrive costs only its
// offline copy, so it never fails the install.
async function keepOpenPages() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  await Promise.all(
    windows.map(async (client) => {
      const url = new URL(client.url);
      if (url.origin !== self.location.origin) return;
      try {
        const response = await fetch(new Request(rootRelative(url.pathname + url.search), { headers: { Accept: 'text/html' } }));
        await keep(url.pathname, response);
      } catch {
        // No offline copy of this page.
      }
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => keepOpenPages().catch(() => undefined)));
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
//
// Navigation preload starts a navigation's request while the worker starts, so a
// controlled page waits for its document no longer than an uncontrolled one.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(retired(names).map((name) => caches.delete(name))))
      .then(() => self.registration.navigationPreload?.enable())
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

// The network's answer, which the worker keeps for this path. Offline, the document
// kept for the path, or the fallback, which boots the application and lets the
// router resolve the path itself.
async function navigation(event) {
  const { pathname } = new URL(event.request.url);
  try {
    const response = (await event.preloadResponse) ?? (await fetch(event.request));
    event.waitUntil(keep(pathname, response.clone()).catch(() => undefined));
    return response;
  } catch (cause) {
    const cache = await caches.open(CACHE);
    const cached = (await cache.match(pageKey(pathname))) ?? (await cache.match(FALLBACK));
    if (cached !== undefined) return cached;
    throw cause;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // A navigation goes to the network first, because the router owns every path on
  // this origin and the server has the newest document for each.
  if (request.mode === 'navigate') {
    event.respondWith(navigation(event));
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
 * such as after a tampered origin is repaired. The browser revalidates the worker script on
 * every navigation, so the next visit installs this one, and it skips waiting.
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
