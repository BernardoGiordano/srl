/**
 * What the generated worker precaches, what it refuses to touch, and what it deletes.
 *
 * Every case is a literal report rather than a built application, for the reason
 * `document-head.test.mjs` states: the rule is a function of one report and nothing
 * else, so asserting it needs no Vite, no browser and no artifact on disk.
 *
 * Deletion is the exception, and `activated()` is why. Which caches survive an
 * activation is not a property of the source text. It is what the handler does when
 * an origin hands it a list of names, so that one rule is asserted by running the
 * generated handler against a `CacheStorage` stand-in rather than by matching a
 * regular expression against the file.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

import { FALLBACK, entryClosure } from '../delivery/artifact-report.mjs';
import {
  WORKER,
  precacheList,
  retiringWorkerSource,
  serviceWorkerSource,
} from '../delivery/service-worker.mjs';

/** @import { ArtifactChunk } from '../delivery/artifact-report.mjs' */

/**
 * @param {string} path
 * @param {Partial<ArtifactChunk>} [rest]
 * @returns {ArtifactChunk}
 */
function chunk(path, rest = {}) {
  return {
    path,
    entry: false,
    dynamicEntry: false,
    facade: null,
    imports: [],
    dynamicImports: [],
    modules: [],
    ...rest,
  };
}

/**
 * The shape every application built by this toolchain has. An entry that statically
 * needs two chunks, one of them transitively, and dynamically imports a root module
 * that brings a third. `orders` is a route chunk, a dynamic import of the root, and
 * is the one the entry document does not preload.
 */
function facts() {
  return {
    app: 'example',
    entry: 'assets/entry-AAAAAAAA.js',
    chunks: [
      chunk('assets/entry-AAAAAAAA.js', {
        entry: true,
        imports: ['assets/reactive-BBBBBBBB.js'],
        dynamicImports: ['assets/app-root-CCCCCCCC.js'],
      }),
      chunk('assets/reactive-BBBBBBBB.js', { imports: ['assets/inject-DDDDDDDD.js'] }),
      chunk('assets/inject-DDDDDDDD.js'),
      chunk('assets/app-root-CCCCCCCC.js', {
        dynamicEntry: true,
        imports: ['assets/signal-EEEEEEEE.js'],
        dynamicImports: ['assets/orders-FFFFFFFF.js'],
      }),
      chunk('assets/signal-EEEEEEEE.js'),
      chunk('assets/orders-FFFFFFFF.js', { dynamicEntry: true }),
    ],
    documents: [FALLBACK],
    templateGroups: {
      entry: ['/assets/templates/app-root-0123456789abcdef.html'],
      'chunk:assets/orders-FFFFFFFF.js': ['/assets/templates/orders-fedcba9876543210.html'],
    },
    stylesheet: '/assets/app-11111111.css',
    pins: {
      '/assets/app-11111111.css': pin('a'),
      '/assets/app-root-CCCCCCCC.js': pin('b'),
      '/assets/entry-AAAAAAAA.js': pin('c'),
      '/assets/inject-DDDDDDDD.js': pin('d'),
      '/assets/reactive-BBBBBBBB.js': pin('e'),
      '/assets/signal-EEEEEEEE.js': pin('f'),
      '/assets/signal-99999999.js': pin('g'),
      '/assets/orders-FFFFFFFF.js': pin('h'),
      '/assets/templates/app-root-0123456789abcdef.html': pin('i'),
      '/assets/templates/orders-fedcba9876543210.html': pin('j'),
    },
  };
}

/**
 * A well-formed digest, distinct per letter.
 *
 * @param {string} letter
 */
function pin(letter) {
  return `sha384-${letter.repeat(64)}`;
}

void test('the closure is the entry, its statics, and the root module it always imports', () => {
  assert.deepEqual(entryClosure('assets/entry-AAAAAAAA.js', facts().chunks), [
    'assets/app-root-CCCCCCCC.js',
    'assets/entry-AAAAAAAA.js',
    'assets/inject-DDDDDDDD.js',
    'assets/reactive-BBBBBBBB.js',
    'assets/signal-EEEEEEEE.js',
  ]);
});

void test('a route chunk is outside the closure, so it is outside the precache', () => {
  const precache = precacheList(facts());

  assert.ok(!precache.includes('/assets/orders-FFFFFFFF.js'));
  assert.ok(!precache.includes('/assets/templates/orders-fedcba9876543210.html'));
});

void test('the precache is the document, the entry closure and the entry template group', () => {
  assert.deepEqual(precacheList(facts()), [
    '/index.csr.html',
    '/assets/app-11111111.css',
    '/assets/app-root-CCCCCCCC.js',
    '/assets/entry-AAAAAAAA.js',
    '/assets/inject-DDDDDDDD.js',
    '/assets/reactive-BBBBBBBB.js',
    '/assets/signal-EEEEEEEE.js',
    '/assets/templates/app-root-0123456789abcdef.html',
  ]);
});

void test('source delivery has no groups, so the worker precaches code and the document', () => {
  const precache = precacheList({ ...facts(), templateGroups: null });

  assert.deepEqual(precache, [
    '/index.csr.html',
    '/assets/app-11111111.css',
    '/assets/app-root-CCCCCCCC.js',
    '/assets/entry-AAAAAAAA.js',
    '/assets/inject-DDDDDDDD.js',
    '/assets/reactive-BBBBBBBB.js',
    '/assets/signal-EEEEEEEE.js',
  ]);
});

void test('the stylesheet is precached, because a first load requests it before the worker exists', () => {
  assert.ok(precacheList(facts()).includes('/assets/app-11111111.css'));
  assert.ok(!precacheList({ ...facts(), stylesheet: null }).some((url) => url.endsWith('.css')));
});

void test('a report whose entry is not one of its chunks is refused', () => {
  assert.throws(
    () => precacheList({ ...facts(), entry: 'assets/missing-00000000.js' }),
    /not one of its chunks/u,
  );
});

void test('the cache name turns over exactly when the precached bytes do', () => {
  const same = serviceWorkerSource(facts());
  assert.equal(serviceWorkerSource(facts()), same, 'the same artifact generates the same worker');

  const moved = facts();
  moved.chunks[4] = chunk('assets/signal-99999999.js');
  moved.chunks[3] = chunk('assets/app-root-CCCCCCCC.js', {
    dynamicEntry: true,
    imports: ['assets/signal-99999999.js'],
    dynamicImports: ['assets/orders-FFFFFFFF.js'],
  });

  assert.notEqual(serviceWorkerSource(moved), same);
  assert.notEqual(cacheNameOf(serviceWorkerSource(moved)), cacheNameOf(same));
});

void test('the cache is named after the application it belongs to', () => {
  assert.match(cacheNameOf(serviceWorkerSource(facts())), /^srl:example:[0-9a-f]{16}$/u);
});

void test('the worker is a classic script at a fixed URL', () => {
  const source = serviceWorkerSource(facts());

  assert.equal(WORKER, 'sw.js');
  assert.ok(!/^\s*(?:import|export)\s/mu.test(source), 'a module worker would need type: module');
  assert.match(source, /^'use strict';$/mu);
});

void test('it never claims a Remote, an API call or a write', () => {
  const source = serviceWorkerSource(facts());

  // The three conditions that return without responding. Asserted on the source
  // because the alternative is a service worker integration test for a rule that is
  // a property of the text. What this file must not do is answer for bytes it did
  // not build. ADR-0016, ADR-0017, ADR-0026.
  assert.match(source, /request\.method !== 'GET'/u);
  assert.match(source, /url\.origin !== self\.location\.origin/u);
  assert.ok(!source.includes('/remotes/'), 'a Remote is nowhere in the policy');

  // `/remotes/<name>/<version>/assets/...` must not be read as the shell's own
  // immutable assets, which is why the prefix is anchored.
  const immutable = /const IMMUTABLE = (\/.+\/);/u.exec(source)?.[1];
  assert.ok(immutable !== undefined);
  const pattern = new RegExp(immutable.slice(1, -1), 'u');
  assert.ok(pattern.test('/assets/entry-AAAAAAAA.js'));
  assert.ok(!pattern.test('/remotes/sales/1.2.3/assets/remote-entry-AAAAAAAA.js'));
});

void test('it does not skip waiting, so a running tab keeps the worker it started with', () => {
  // On the call rather than the word, because the generated source says in a comment
  // why it does
  // not make one, and that comment is the thing a later reader needs most.
  assert.ok(!/skipWaiting\s*\(/u.test(serviceWorkerSource(facts())));
});

void test('activation retires this Application\'s own old cache', async () => {
  const source = serviceWorkerSource(facts());
  const current = cacheNameOf(source);
  const previous = 'srl:example:0123456789abcdef';

  const { surviving, deleted } = await activated(source, [previous, current]);

  assert.deepEqual(deleted, [previous]);
  assert.deepEqual(surviving, [current], 'the cache the worker just installed was deleted');
});

void test('activation leaves every cache this Application does not own', async () => {
  // An origin is shared. A second Application deployed beside this one, a Remote
  // that caches its own bytes, and a cache a page opened itself all sit in the same
  // `CacheStorage`, and none of them is this worker's to delete. ADR-0016, ADR-0026.
  const source = serviceWorkerSource(facts());
  const current = cacheNameOf(source);
  const foreign = ['srl:another-app:0123456789abcdef', 'remote-billing:v1', 'user-owned-cache'];

  const { surviving, deleted } = await activated(source, [...foreign, current]);

  assert.deepEqual(deleted, []);
  assert.deepEqual(surviving, [...foreign, current]);
});

void test('an Application whose name only starts the same keeps its caches', async () => {
  const source = serviceWorkerSource({ ...facts(), app: 'example' });
  const neighbour = 'srl:example-admin:0123456789abcdef';

  const { deleted } = await activated(source, [neighbour, cacheNameOf(source)]);

  assert.deepEqual(deleted, [], 'the owned prefix matched a longer application name');
});

void test('activation claims the tabs it controls once the retirement is done', async () => {
  const source = serviceWorkerSource(facts());

  const { claimed } = await activated(source, ['srl:example:0123456789abcdef', cacheNameOf(source)]);

  assert.ok(claimed, 'a controlled tab would keep talking to the network until the next load');
});

void test('the install fetches every precached file against its pin', async () => {
  const worker = loaded(serviceWorkerSource(facts()));

  await worker.fire('install');

  /** @type {Readonly<Record<string, string>>} */
  const pins = facts().pins;
  const expected = precacheList(facts()).map((url) => ({
    url,
    integrity: url === '/index.csr.html' ? '' : (pins[url] ?? 'missing'),
  }));
  assert.deepEqual(worker.fetched, expected, 'the fallback is the only file fetched without a pin');
  assert.deepEqual([...worker.stored()].sort(), [...precacheList(facts())].sort());
});

/** Facts with a second document, prerendered for `/login`. */
function prerendered() {
  return {
    ...facts(),
    documents: [
      { path: 'public/login/index.html', route: '/login', fallback: /** @type {const} */ (false) },
      FALLBACK,
    ],
  };
}

void test('the rules for a rendered page are in no install, wherever the library asks for them', () => {
  const rules = 'assets/carried-55555555.js';
  const { chunks, ...rest } = prerendered();
  const asked = [
    ...chunks.map((one) => (one.entry ? { ...one, dynamicImports: [...one.dynamicImports, rules] } : one)),
    chunk(rules, { dynamicEntry: true, facade: 'source/lib/core/elements/carried.js' }),
  ];
  assert.deepEqual(precacheList({ ...rest, chunks: asked }), precacheList(facts()));
});

void test('only the fallback is precached, so the install does not grow with the routes', async () => {
  assert.deepEqual(precacheList(prerendered()), precacheList(facts()));

  const worker = loaded(serviceWorkerSource(prerendered()));
  await worker.fire('install');
  const unpinned = worker.fetched.filter((request) => request.integrity === '').map((request) => request.url);
  assert.deepEqual(unpinned, ['/index.csr.html']);
});

void test('the fallback is revalidated', async () => {
  const worker = loaded(serviceWorkerSource(prerendered()));
  const url = 'https://example.test/index.csr.html';

  await worker.fire('fetch', { request: { method: 'GET', mode: 'cors', url, integrity: '' } });
  assert.deepEqual([...worker.stored()], ['/index.csr.html'], 'network-first stores the answer');
});

/**
 * A navigation request to `path` on the test origin.
 *
 * @param {string} path
 */
function navigation(path) {
  return { method: 'GET', mode: 'navigate', url: `https://example.test${path}` };
}

void test('a navigation keeps its document, and offline the path gets it back', async () => {
  const worker = loaded(serviceWorkerSource(prerendered()));
  await worker.fire('install');
  await worker.fire('fetch', { request: navigation('/login/') });
  assert.ok(worker.stored().has('/login'), 'a trailing slash names the same page');
  worker.offline();

  /** @param {string} path */
  const navigate = async (path) => {
    const [response] = await worker.fire('fetch', { request: navigation(path) });
    return /** @type {{ url: string }} */ (response).url;
  };
  // The fake network names each response after the URL it was fetched at.
  assert.equal(await navigate('/login'), '/login/');
  assert.equal(await navigate('/login/'), '/login/');
  assert.equal(await navigate('/orders/42'), '/index.csr.html', 'a page never opened gets the fallback');
  assert.equal(await navigate('/'), '/index.csr.html');
});

void test('a navigation keeps only a complete HTML document the server lets it store', async () => {
  /** @type {Record<string, object>} */
  const answers = {
    '/data': { headers: { 'Content-Type': 'application/json' } },
    '/private': { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-store' } },
    '/moved': { redirected: true },
    '/missing': { ok: false, status: 404 },
    '/elsewhere': { type: 'opaqueredirect', ok: false, status: 0 },
    '/kept': { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache' } },
  };
  const worker = loaded(serviceWorkerSource(facts()), [], { answer: (path) => answers[path] ?? {} });

  for (const path of Object.keys(answers)) await worker.fire('fetch', { request: navigation(path) });

  assert.deepEqual([...worker.stored()], ['/kept']);
});

void test('a navigation takes the answer navigation preload already started', async () => {
  const worker = loaded(serviceWorkerSource(facts()));
  const preloaded = worker.response('/login');

  const [response] = await worker.fire('fetch', {
    request: navigation('/login'),
    preloadResponse: Promise.resolve(preloaded),
  });

  assert.equal(response, preloaded);
  assert.deepEqual(worker.fetched, [], 'the worker fetched the document a second time');
  assert.ok(worker.stored().has('/login'));
});

void test('the install keeps the pages open when it runs', async () => {
  const worker = loaded(serviceWorkerSource(facts()), [], {
    windows: ['https://example.test/login?next=%2Forders#top', 'https://example.test/broken'],
    answer: (path) => (path === '/broken' ? { fail: true } : {}),
  });

  await worker.fire('install');

  const pages = worker.fetched.slice(precacheList(facts()).length).map((request) => request.url);
  assert.deepEqual(pages, ['/login?next=%2Forders'], 'the page is fetched without its fragment');
  assert.ok(worker.stored().has('/login'), 'the page that registered the worker is kept under its path');
  assert.ok(!worker.stored().has('/broken'), 'a page that failed to arrive is stored');
});

void test('a page whose path looks like a host is asked from this origin and kept under it', async () => {
  const page = 'https://example.test//evil.example/phish?a=1';
  const worker = loaded(serviceWorkerSource(facts()), [], { windows: [page] });

  await worker.fire('install');

  const asked = worker.fetched.slice(precacheList(facts()).length).map(({ url }) => new URL(url, 'https://example.test').href);
  assert.deepEqual(asked, [page]);
  assert.ok(worker.stored().has('//evil.example/phish'), [...worker.stored()].join(' '));
});

void test('activation turns on navigation preload', async () => {
  const { preloading } = await activated(serviceWorkerSource(facts()), []);

  assert.ok(preloading, 'a controlled navigation would wait for the worker to start');
});

void test('a precached file without a pin is refused at build time', () => {
  const unpinned = {
    ...facts(),
    pins: Object.fromEntries(
      Object.entries(facts().pins).filter(([url]) => url !== '/assets/entry-AAAAAAAA.js'),
    ),
  };

  assert.throws(() => serviceWorkerSource(unpinned), /entry-AAAAAAAA\.js is precached but has no pin/u);
});

void test('a changed digest renames the cache even under the same URL', () => {
  const name = cacheNameOf(serviceWorkerSource(facts()));

  const precached = facts();
  precached.pins['/assets/inject-DDDDDDDD.js'] = pin('z');
  assert.notEqual(cacheNameOf(serviceWorkerSource(precached)), name);

  // A route chunk is not precached, so its digest is not part of the name.
  const route = facts();
  route.pins['/assets/orders-FFFFFFFF.js'] = pin('z');
  assert.equal(cacheNameOf(serviceWorkerSource(route)), name);
});

void test('cache-first stores only bytes a pin checked', async () => {
  const worker = loaded(serviceWorkerSource(facts()));
  const url = 'https://example.test/assets/orders-FFFFFFFF.js';

  await worker.fire('fetch', { request: { method: 'GET', mode: 'cors', url, integrity: '' } });
  assert.equal(worker.fetched.length, 1, 'a request without integrity still reaches the network');
  assert.deepEqual([...worker.stored()], [], 'bytes nothing checked were stored');

  await worker.fire('fetch', { request: { method: 'GET', mode: 'cors', url, integrity: pin('h') } });
  assert.deepEqual([...worker.stored()], ['/assets/orders-FFFFFFFF.js']);

  await worker.fire('fetch', { request: { method: 'GET', mode: 'cors', url, integrity: '' } });
  assert.equal(worker.fetched.length, 2, 'a stored file is answered from the cache');
});

void test('the retiring worker takes over at once and leaves nothing behind', async () => {
  const source = retiringWorkerSource({ app: 'example' });
  const worker = loaded(source, [
    'srl:example:0123456789abcdef',
    'srl:example:fedcba9876543210',
    'srl:example-admin:0123456789abcdef',
    'user-owned-cache',
  ]);

  assert.ok(!/^\s*(?:import|export)\s/mu.test(source), 'a module worker would need type: module');
  assert.ok(!worker.handlers.has('fetch'), 'every request must reach the network');

  await worker.fire('install');
  assert.deepEqual(worker.calls, ['skipWaiting']);

  await worker.fire('activate');
  assert.deepEqual(worker.calls, [
    'skipWaiting',
    'delete srl:example:0123456789abcdef',
    'delete srl:example:fedcba9876543210',
    'unregister',
    'claim',
  ]);
  assert.deepEqual(worker.names, ['srl:example-admin:0123456789abcdef', 'user-owned-cache']);
});

/**
 * @typedef {object} Answer How the fake network answers one path.
 * @property {boolean} [fail] Reject, as a fetch with no network does.
 * @property {boolean} [ok]
 * @property {number} [status]
 * @property {string} [type]
 * @property {boolean} [redirected]
 * @property {Record<string, string>} [headers] Defaults to an HTML document.
 */

/**
 * A generated worker loaded into enough of a worker global to fire its events.
 *
 * `fetch` answers every request with a complete same-origin HTML response unless
 * `answer` says otherwise, and records the URL and integrity it was asked for.
 * `caches` keeps one store per name, keyed by path. `self` records the lifecycle calls
 * in order, and `clients.matchAll` lists `windows`.
 *
 * @param {string} source
 * @param {readonly string[]} [seeded] cache names the origin already holds
 * @param {{ windows?: readonly string[], answer?: (path: string) => Answer }} [options]
 */
function loaded(source, seeded = [], { windows = [], answer = () => ({}) } = {}) {
  const names = [...seeded];
  /** @type {Map<string, Map<string, unknown>>} */
  const stores = new Map();
  /** @type {Array<{ url: string, integrity: string }>} */
  const fetched = [];
  /** @type {string[]} */
  const calls = [];
  /** @type {Map<string, (event: any) => void>} */
  const handlers = new Map();
  let online = true;

  /** @param {string | { url: string }} request */
  const key = (request) =>
    new URL(typeof request === 'string' ? request : request.url, 'https://example.test').pathname;

  /**
   * A response for `path`, shaped by `answer`.
   *
   * @param {string} path
   */
  const response = (path) => {
    const { headers = { 'Content-Type': 'text/html; charset=utf-8' }, ...rest } = answer(path);
    const fields = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    const answered = {
      ok: true,
      status: 200,
      type: 'basic',
      redirected: false,
      ...rest,
      url: path,
      headers: { get: (/** @type {string} */ name) => fields.get(name.toLowerCase()) ?? null },
      clone: () => answered,
    };
    return answered;
  };

  class FakeRequest {
    /** @param {string} url @param {{ integrity?: string }} [init] */
    constructor(url, init = {}) {
      this.url = url;
      this.integrity = init.integrity ?? '';
    }
  }

  const context = createContext({
    URL,
    Request: FakeRequest,
    fetch: (/** @type {{ url: string, integrity?: string }} */ request) => {
      if (!online || answer(key(request)).fail === true) return Promise.reject(new TypeError('Failed to fetch'));
      fetched.push({ url: request.url, integrity: request.integrity ?? '' });
      return Promise.resolve(response(key(request)));
    },
    self: {
      addEventListener: (/** @type {string} */ type, /** @type {any} */ handler) =>
        handlers.set(type, handler),
      skipWaiting: () => {
        calls.push('skipWaiting');
        return Promise.resolve();
      },
      registration: {
        unregister: () => {
          calls.push('unregister');
          return Promise.resolve(true);
        },
        navigationPreload: {
          enable: () => {
            calls.push('preload');
            return Promise.resolve();
          },
        },
      },
      clients: {
        claim: () => {
          calls.push('claim');
          return Promise.resolve();
        },
        matchAll: () => Promise.resolve(windows.map((url) => ({ url }))),
      },
      location: { origin: 'https://example.test' },
    },
    caches: {
      keys: () => Promise.resolve([...names]),
      delete: (/** @type {string} */ name) => {
        const at = names.indexOf(name);
        if (at === -1) return Promise.resolve(false);
        names.splice(at, 1);
        stores.delete(name);
        calls.push(`delete ${name}`);
        return Promise.resolve(true);
      },
      open: (/** @type {string} */ name) => {
        if (!names.includes(name)) names.push(name);
        const store = stores.get(name) ?? new Map();
        stores.set(name, store);
        return Promise.resolve({
          match: (/** @type {string | { url: string }} */ request) =>
            Promise.resolve(store.get(key(request))),
          put: (/** @type {string | { url: string }} */ request, /** @type {unknown} */ response) => {
            store.set(key(request), response);
            return Promise.resolve();
          },
        });
      },
    },
  });
  runInContext(source, context);

  return {
    handlers,
    fetched,
    calls,
    names,
    response,
    /** Every path stored under any cache name. */
    stored: () => new Set([...stores.values()].flatMap((store) => [...store.keys()])),
    /** Make every later fetch fail, as it does with no network. */
    offline: () => {
      online = false;
    },
    /**
     * Fire one event and wait for the work it handed to `waitUntil` or `respondWith`,
     * including work a handler hands over while earlier work is still pending.
     *
     * @param {string} type
     * @param {object} [event]
     * @returns {Promise<unknown[]>} what that work resolved to, in the order it was handed over
     */
    fire: async (type, event = {}) => {
      const handler = handlers.get(type);
      assert.ok(handler !== undefined, `the worker registers a ${type} handler`);
      /** @type {Promise<unknown>[]} */
      const pending = [];
      handler({
        ...event,
        waitUntil: (/** @type {Promise<unknown>} */ work) => void pending.push(work),
        respondWith: (/** @type {Promise<unknown>} */ work) => void pending.push(work),
      });
      /** @type {unknown[]} */
      const results = [];
      while (results.length < pending.length) {
        results.push(...(await Promise.all(pending.slice(results.length))));
      }
      return results;
    },
  };
}

/**
 * The generated worker, activated against a seeded origin.
 *
 * Enough of a worker global to load the script and fire one lifecycle event. It holds
 * the handlers the script registers, a `CacheStorage` holding `seeded`, and a
 * `clients.claim()` that records it was called. The event's `waitUntil` collects the
 * work, which is how an activation is awaited anywhere. The browser keeps the worker
 * alive until that promise settles, and so does this.
 *
 * @param {string} source
 * @param {readonly string[]} seeded
 * @returns {Promise<{ surviving: string[], deleted: string[], claimed: boolean, preloading: boolean }>}
 */
async function activated(source, seeded) {
  const surviving = [...seeded];
  /** @type {string[]} */
  const deleted = [];
  let claimed = false;
  let preloading = false;

  /** @type {Map<string, (event: { waitUntil: (work: Promise<unknown>) => void }) => void>} */
  const handlers = new Map();
  const context = createContext({
    self: {
      addEventListener: (/** @type {string} */ type, /** @type {any} */ handler) =>
        handlers.set(type, handler),
      registration: {
        navigationPreload: {
          enable: () => {
            preloading = true;
            return Promise.resolve();
          },
        },
      },
      clients: {
        claim: () => {
          claimed = true;
          return Promise.resolve();
        },
      },
      location: { origin: 'https://example.test' },
    },
    caches: {
      keys: () => Promise.resolve([...surviving]),
      delete: (/** @type {string} */ name) => {
        const at = surviving.indexOf(name);
        if (at === -1) return Promise.resolve(false);
        surviving.splice(at, 1);
        deleted.push(name);
        return Promise.resolve(true);
      },
    },
  });
  runInContext(source, context);

  const activate = handlers.get('activate');
  assert.ok(activate !== undefined, 'the generated worker registers an activate handler');

  /** @type {Promise<unknown>[]} */
  const pending = [];
  activate({ waitUntil: (work) => void pending.push(work) });
  await Promise.all(pending);

  return { surviving, deleted, claimed, preloading };
}

/** @param {string} source */
function cacheNameOf(source) {
  const name = /const CACHE = "([^"]+)"/u.exec(source)?.[1];
  assert.ok(name !== undefined, 'the generated worker names its cache');
  return name;
}
