/**
 * The pool of render threads, driven through `render` and `close`. ADR-0165.
 *
 * The application is two small chunks, so each thread loads in moments. Its API decides
 * whether a module evaluates, and what it was asked says which thread did. Each test also
 * checks that no copy of the chunks stays once its pool is closed.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { parseUpstream } from '../origin/forwarding.mjs';
import { PoolBusyError, renderPool } from '../server/pool.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { PoolJob } from '../server/pool.mjs' */

const ENTRY = `
const ask = async (path) => (await fetch('/api/' + path)).text();
if (await ask('load') !== 'yes') throw new Error('the API said no');
const thread = Math.random();
const hoard = [];
const pages = {
  '/': () => {},
  '/held': () => ask('held'),
  '/stuck': async () => { await ask('read'); for (;;); },
  '/crash': async () => { await ask('read'); process.exit(3); },
  '/lazy': () => import('./lazy.js').then(() => 'lazy'),
  '/hoard': () => { hoard.push(Array.from({ length: 1e6 }, (_, at) => at + 0.5)); },
  '/litter': () => { Array.from({ length: 1e6 }, (_, at) => at + 0.5); },
  '/microtask': () => new Promise(() => { queueMicrotask(() => { throw new Error('a microtask failed'); }); }),
  '/channel': () => new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port2.postMessage(1); setImmediate(() => { globalThis.turns = (globalThis.turns ?? 0) + 1; }); resolve(); };
    port2.postMessage(1);
  }),
  '/turns': () => globalThis.turns,
};
globalThis[Symbol.for('srl.server')].serve({
  carry: () => {},
  start: async () => {
    const said = await pages[location.pathname]();
    document.querySelector('app-root').textContent = thread + ' ' + (said ?? '');
    performance.measure('srl:navigation', { detail: { failed: false, status: 200, reason: null } });
  },
});
await new Promise(() => {});
`;

const LAZY = `if (await (await fetch('/api/lazy')).text() !== 'yes') throw new Error('the chunk failed');`;

/** @type {string} */
let temporary;
/** @type {string} */
let copies;
/** @type {string | undefined} */
let inherited;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'render-pool-'));
  copies = join(temporary, 'tmp');
  await mkdir(copies);
  await mkdir(join(temporary, 'public/assets'), { recursive: true });
  await writeFile(join(temporary, 'public/assets/entry.js'), ENTRY);
  await writeFile(join(temporary, 'public/assets/lazy.js'), LAZY);
  inherited = process.env.TMPDIR;
  process.env.TMPDIR = copies;
});

after(async () => {
  if (inherited === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = inherited;
  await rm(temporary, { recursive: true, force: true });
});

/** @param {ReturnType<typeof parseUpstream>} upstream @returns {PoolJob} */
const jobOf = (upstream) => ({
  publicDir: join(temporary, 'public'),
  shell: '<!doctype html><html><head></head><body><app-root></app-root></body></html>',
  csp: '',
  entry: 'assets/entry.js',
  chunks: [
    { path: 'assets/entry.js', imports: [] },
    { path: 'assets/lazy.js', imports: [] },
  ],
  upstreams: [upstream],
  isolated: false,
  recordReads: false,
  timeout: 5_000,
});

/** An API whose every answer is `yes`, unless a test gives a path its own. */
async function startApi() {
  /** @type {string[]} */
  const asked = [];
  /** The reads whose connection ended before their answer. @type {string[]} */
  const dropped = [];
  /** @type {Record<string, (response: ServerResponse) => void>} */
  const answers = {};
  const server = createServer((/** @type {IncomingMessage} */ request, response) => {
    const path = String(request.url).replace('/api/', '');
    asked.push(path);
    response.on('close', () => {
      if (!response.writableEnded) dropped.push(path);
    });
    (answers[path] ?? (() => response.end('yes')))(response);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', () => { done(undefined); }); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    asked,
    dropped,
    answers,
    upstream: parseUpstream(`/api/=http://127.0.0.1:${String(port)}`),
    /** @param {string} path */
    times: (path) => asked.filter((one) => one === path).length,
    /** Answers no to the next `times` reads of a path, and yes again after them. @param {string} path @param {number} times */
    refuse: (path, times) => {
      let left = times;
      answers[path] = (response) => response.end((left -= 1) >= 0 ? 'no' : 'yes');
    },
    /** Keeps each read of a path waiting until the returned call. @param {string} path */
    hold: (path) => {
      /** @type {ServerResponse[]} */
      const held = [];
      answers[path] = (response) => held.push(response);
      return () => {
        delete answers[path];
        for (const response of held) response.end('yes');
      };
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * Run a pool, close it, and check that it left no directory behind.
 *
 * @param {import('node:test').TestContext} t
 * @param {{ threads?: number, queue?: number, memory?: number, timeout?: number }} limits
 * @param {(site: {
 *   api: Awaited<ReturnType<typeof startApi>>,
 *   pool: ReturnType<typeof renderPool>,
 *   visit: (path: string, signal?: AbortSignal) => Promise<{ thread: string, said: string }>,
 *   log: () => string[],
 * }) => Promise<void>} run
 */
async function withPool(t, { timeout = 5_000, ...limits }, run) {
  const logged = t.mock.method(console, 'error', () => {});
  const api = await startApi();
  const pool = renderPool({ ...jobOf(api.upstream), timeout }, limits);
  try {
    await run({
      api,
      pool,
      visit: async (path, signal) => {
        const { root } = await pool.render({ url: `https://shop.example${path}`, headers: {} }, signal);
        const [thread = '', said = ''] = root.replace(/<[^>]+>/gu, '').split(' ');
        return { thread, said };
      },
      log: () => logged.mock.calls.map(({ arguments: [line] }) => String(line)),
    });
  } finally {
    await pool.close();
    api.close();
  }
  assert.deepEqual(await readdir(copies), [], 'the copy of the chunks is gone');
}

/**
 * Ask until the answer is good, because a pool takes its time to try again.
 *
 * @template T
 * @param {() => Promise<T>} attempt
 * @param {(answer: T) => boolean} [good]
 * @returns {Promise<T>}
 */
async function eventually(attempt, good = () => true) {
  const end = performance.now() + 12_000;
  for (;;) {
    const answer = await attempt().catch((/** @type {unknown} */ error) => {
      if (performance.now() > end) throw error;
      return null;
    });
    if (answer !== null && good(answer)) return answer;
    assert.ok(performance.now() < end, 'it never came');
    await delay(100);
  }
}

void test('an application that fails to load once is loaded again before anyone notices', async (t) => {
  await withPool(t, {}, async ({ api, visit, log }) => {
    api.refuse('load', 1);
    const pages = await Promise.all([visit('/'), visit('/')]);
    assert.equal(pages[0].thread, pages[1].thread);
    assert.equal(api.times('load'), 2);
    assert.deepEqual(log(), ['render: the application did not load, because the API said no']);
  });
});

void test('an application that goes on failing is tried now and then, and works once it can', async (t) => {
  await withPool(t, { threads: 3 }, async ({ api, visit }) => {
    api.refuse('load', Infinity);
    for (let turn = 0; turn < 20; turn += 1) {
      await assert.rejects(visit('/'), /the application did not load, because the API said no/u);
      await delay(20);
    }
    assert.equal(api.times('load'), 2, 'the second try is the last for a while');
    delete api.answers.load;
    await eventually(() => visit('/'));
    assert.equal(api.times('load'), 3);
  });
});

void test('an application that never finishes loading fails its pages in time', async (t) => {
  await withPool(t, { timeout: 500 }, async ({ api, visit }) => {
    const release = api.hold('load');
    await assert.rejects(visit('/'), /the application did not load, because it was not done within 2500 ms/u);
    release();
  });
});

void test('a lazy chunk that fails once works again, and the pages beside it go on', async (t) => {
  await withPool(t, { timeout: 20_000 }, async ({ api, visit }) => {
    const first = await visit('/');
    api.refuse('lazy', 1);
    const release = api.hold('held');
    const held = visit('/held');
    await assert.rejects(visit('/lazy'), /the chunk failed/u);
    assert.equal((await visit('/')).thread, first.thread, 'the thread serves until another one can');

    const mended = await eventually(() => visit('/lazy'));
    assert.notEqual(mended.thread, first.thread);
    release();
    assert.equal((await held).thread, first.thread, 'the page under way ends where it began');
    assert.deepEqual([api.times('lazy'), api.times('load')], [2, 2]);
  });
});

void test('the pages beside one that never yields are rendered again at once', async (t) => {
  await withPool(t, {}, async ({ api, visit }) => {
    await visit('/');
    api.answers.held = (response) => setTimeout(() => response.end('yes'), 700);
    const beside = Array.from({ length: 12 }, () => visit('/held'));
    while (api.times('held') < 12) await delay(10);
    const broken = assert.rejects(visit('/stuck'), /a page held it/u);
    const started = performance.now();
    await Promise.all(beside);
    assert.ok(performance.now() - started < 7_000, 'one after another they would take 8.4 s more');
    await broken;
    assert.equal(api.times('held'), 24);
  });
});

for (const threads of [1, 2]) {
  for (const [path, why] of Object.entries({ '/stuck': /a page held it for 2000 ms/u, '/crash': /it exited/u })) {
    void test(`${path} fails alone among its pages, with ${String(threads)} thread(s)`, async (t) => {
      await withPool(t, { threads }, async ({ api, visit }) => {
        await visit('/');
        const release = api.hold('held');
        const beside = [visit('/held'), visit('/held')];
        while (api.times('held') < 2) await delay(10);

        const started = performance.now();
        const broken = assert.rejects(visit(path), why);
        // These come while the thread is held.
        await delay(300);
        const later = [visit('/'), visit('/')];
        release();
        for (const page of [...beside, ...later]) assert.notEqual((await page).thread, '');
        await broken;
        assert.ok(performance.now() - started < 9_000, 'well before the timeouts');
        assert.notEqual((await visit('/')).thread, '');
      });
    });
  }
}

void test('a page waits for a thread, and one too many is turned away at once', async (t) => {
  await withPool(t, { queue: 3 }, async ({ api, visit }) => {
    await visit('/');
    const release = api.hold('held');
    const pages = Array.from({ length: 19 }, () => visit('/held'));
    await assert.rejects(visit('/'), PoolBusyError);
    while (api.times('held') < 16) await delay(10);
    await delay(50);
    assert.equal(api.times('held'), 16, 'three still wait');
    release();
    assert.equal(new Set((await Promise.all(pages)).map(({ thread }) => thread)).size, 1);
    await visit('/');
  });
});

void test('a page that waits too long for a thread is turned away', async (t) => {
  await withPool(t, { timeout: 500 }, async ({ api, visit }) => {
    await visit('/');
    const release = api.hold('held');
    const pages = [];
    // Every turn of pages times out after 500 ms, so the last ones wait for nine turns.
    for (let at = 0; at < 16 * 11; at += 1) pages.push(visit('/held').then(() => 'page', (/** @type {Error} */ error) => error.constructor.name));
    const ended = await Promise.all(pages);
    release();
    assert.equal(ended[0], 'PageError', 'the first ones timed out');
    assert.equal(ended.at(-1), 'PoolBusyError');
  });
});

void test('threads start as pages come, up to the limit, and share one copy of the chunks', async (t) => {
  await withPool(t, { threads: 3 }, async ({ api, visit }) => {
    for (let turn = 0; turn < 5; turn += 1) await visit('/');
    assert.equal(api.times('load'), 1, 'one visitor at a time needs one thread');

    const release = api.hold('held');
    const pages = Array.from({ length: 60 }, () => visit('/held'));
    while (api.times('held') < 48) await delay(10);
    assert.equal((await readdir(copies)).length, 1);
    release();
    assert.equal(new Set((await Promise.all(pages)).map(({ thread }) => thread)).size, 3);
    assert.equal(api.times('load'), 3);
  });
});

void test('a thread whose heap stays full hands over while its pages go on', async (t) => {
  await withPool(t, { memory: 128, timeout: 20_000 }, async ({ api, visit }) => {
    const first = await visit('/');
    const release = api.hold('held');
    const held = visit('/held');
    // 8 MB each, which is over half of the heap and well under all of it.
    for (let turn = 0; turn < 9; turn += 1) assert.equal((await visit('/hoard')).thread, first.thread);
    const next = await eventually(() => visit('/litter'), ({ thread }) => thread !== first.thread);
    release();
    assert.equal((await held).thread, first.thread);
    assert.equal((await visit('/')).thread, next.thread);
  });
});

void test('a pool that closes rejects its pages, and removes what its threads ran', async (t) => {
  await withPool(t, { threads: 2 }, async ({ api, pool, visit }) => {
    await visit('/');
    api.hold('held');
    const pages = Array.from({ length: 40 }, () => visit('/held'));
    while (api.times('held') < 16) await delay(10);
    const ended = Promise.all(pages.map((page) => assert.rejects(page, /the renderer closed/u)));
    await Promise.all([pool.close(), pool.close()]);
    await ended;
    assert.deepEqual(await readdir(copies), []);
    await assert.rejects(visit('/'), /the renderer closed/u);
  });
  // One that closes as it starts has a copy half written.
  await withPool(t, {}, async ({ pool, visit }) => {
    const page = assert.rejects(visit('/'), /the renderer closed/u);
    await pool.close();
    await page;
  });
});

void test('a visitor who leaves ends their page, wherever it is', async (t) => {
  await withPool(t, {}, async ({ api, visit }) => {
    await visit('/');
    const release = api.hold('held');
    const visitor = new AbortController();
    const left = Array.from({ length: 17 }, () => visit('/held', visitor.signal));
    while (api.times('held') < 16) await delay(10);
    const ended = Promise.all(left.map((page) => assert.rejects(page, { name: 'AbortError' })));
    visitor.abort();
    await ended;
    while (api.dropped.length < 16) await delay(10);
    release();
    await visit('/');
    assert.equal(api.times('held'), 16, 'the one that waited never started');
    await assert.rejects(visit('/', AbortSignal.abort()), { name: 'AbortError' });
  });
});

void test('a copy a cleaner took apart is written again for the next thread', async (t) => {
  await withPool(t, {}, async ({ api, visit }) => {
    await visit('/');
    const [directory = ''] = await readdir(copies);
    await rm(join(copies, directory, 'application'), { recursive: true });
    await assert.rejects(visit('/lazy'));
    await eventually(() => visit('/lazy'));
    assert.equal(api.times('load'), 2);
  });
});

void test('what a page schedules fails that page and ends with it', async (t) => {
  await withPool(t, {}, async ({ api, visit }) => {
    await visit('/');
    const release = api.hold('held');
    const beside = visit('/held');
    while (api.times('held') < 1) await delay(10);
    await assert.rejects(visit('/microtask'), /a microtask failed/u);
    release();
    await beside;

    await visit('/channel');
    await delay(50);
    const { said } = await visit('/turns');
    await delay(50);
    assert.equal((await visit('/turns')).said, said, 'neither a channel nor an immediate outlives its page');
  });
});

/**
 * Render one page in a process of its own, which then ends as `ending` says.
 *
 * @param {ReturnType<typeof parseUpstream>} upstream
 * @param {string} ending
 */
async function elsewhere(upstream, ending) {
  const { upstreams: _, ...job } = jobOf(upstream);
  const script = `
    import { renderPool } from ${JSON.stringify(new URL('../server/pool.mjs', import.meta.url).href)};
    const upstreams = [{ prefix: ${JSON.stringify(upstream.prefix)}, origin: new URL(${JSON.stringify(upstream.origin.href)}) }];
    const pool = renderPool({ ...${JSON.stringify(job)}, upstreams });
    await pool.render({ url: 'https://shop.example/', headers: {} });
    ${ending}`;
  const file = join(temporary, 'elsewhere.mjs');
  await writeFile(file, script);
  const child = spawn(process.execPath, [file], { stdio: 'inherit' });
  await new Promise((done) => { child.once('exit', done); });
}

void test('a process that ends without closing its pool leaves no copy for long', async (t) => {
  const api = await startApi();
  try {
    await elsewhere(api.upstream, 'process.exit();');
    assert.deepEqual(await readdir(copies), [], 'one that exits takes its copy along');
    await elsewhere(api.upstream, '');
    assert.deepEqual(await readdir(copies), [], 'and so does one that has nothing left to do');
    await elsewhere(api.upstream, "process.kill(process.pid, 'SIGKILL');");
    assert.equal((await readdir(copies)).length, 1);
  } finally {
    api.close();
  }
  await withPool(t, {}, async ({ visit }) => {
    await visit('/');
    assert.equal((await readdir(copies)).length, 1, 'the next pool removes the one that was killed');
  });
});
