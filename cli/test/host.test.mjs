/**
 * The host of a built artifact, asked over HTTP as a visitor asks it. ADR-0164.
 *
 * One artifact is built, with `/one` prerendered and `/` left to the fallback's copy. Each
 * test serves it its own way. Node renders the pages, so nothing here starts a browser.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { writeReport } from '../delivery/artifact-report.mjs';
import { buildArtifact } from '../delivery/build.mjs';
import { prerenderStage } from '../delivery/prerender.mjs';
import { refreshDocuments } from '../delivery/refresh-documents.mjs';
import { verifyHttpArtifact } from '../delivery/verify-http.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { serveArtifact } from '../server/host.mjs';
import { remoteReport } from './support/artifact-report-fixture.mjs';

/** @import { IncomingHttpHeaders } from 'node:http' */
/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { HostOptions } from '../server/host.mjs' */

/** @type {string} */
let temporary;
/** @type {string} */
let artifactRoot;
/** @type {ShellArtifactReport} */
let report;
/** @type {string} */
let upstream;

/** What the API was asked to do, in order. @type {string[]} */
const writes = [];

/** How long `/api/one` and `/api/two` wait before they answer, when a test wants a page under way. */
let wait = 0;

/** What the API was asked to read, in order. @type {string[]} */
const reads = [];

/** The reads whose connection ended before their answer. @type {string[]} */
const dropped = [];

/** Who asks, among the cookies the library keeps its preferences in. @param {string | undefined} cookie */
const visitorIn = (cookie) => cookie?.match(/visitor=\w+/u)?.[0] ?? 'nobody';

const api = createServer((incoming, response) => {
  const { method, url, headers } = incoming;
  if (url === '/api/three') {
    incoming.socket.destroy();
    return;
  }
  if (url === '/api/events') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).write('data: 1\n\n');
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    let body = '';
    incoming.on('data', (chunk) => { body += String(chunk); });
    incoming.on('end', () => {
      writes.push(`${String(method)} ${String(url)} ${body}`);
      response.writeHead(201, { 'Set-Cookie': ['a=1; HttpOnly', 'b=2'], 'Content-Type': 'text/plain' });
      response.end(`written by ${visitorIn(headers.cookie)}`);
    });
    return;
  }
  reads.push(String(url));
  response.on('close', () => {
    if (!response.writableEnded) dropped.push(String(url));
  });
  setTimeout(() => {
    response.writeHead(200, { 'Content-Type': 'text/plain' }).end(`${String(url)} for ${visitorIn(headers.cookie)}`);
  }, url === '/api/one' || url === '/api/two' ? wait : 0);
});
api.on('upgrade', (_incoming, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n');
  socket.pipe(socket);
});

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'host-'));
  artifactRoot = join(temporary, 'artifact');
  await new Promise((done) => { api.listen(0, '127.0.0.1', () => { done(undefined); }); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  upstream = `/api/=http://127.0.0.1:${String(port)}`;

  // A copy in the repository, because a build refuses modules under a test directory.
  const dir = await mkdtemp(join(REPO, '.artifact-host-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-routes'), dir, { recursive: true });
    report = await buildArtifact({
      app: { name: 'artifact-routes', dir },
      outDir: artifactRoot,
      release: { commit: '0'.repeat(40), sourceDateEpoch: 0 },
      documents: prerenderStage(['/one'], { renderer: 'node', upstreams: [parseUpstream(upstream)] }),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

after(async () => {
  api.closeAllConnections();
  api.close();
  await rm(temporary, { recursive: true, force: true });
});

const ORIGIN = 'https://shop.example';

const SRL = fileURLToPath(new URL('../bin/srl.mjs', import.meta.url));

/** A navigation, as a browser sends one. */
const PAGE = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' };

/** A page's own `fetch`. */
const FETCH = { accept: '*/*', 'sec-fetch-mode': 'cors' };

/**
 * @typedef {{ status: number, headers: IncomingHttpHeaders, body: string }} Answer
 * @typedef {{ method?: string, body?: string, headers?: Record<string, string> }} Asked
 */

/**
 * Ask through `node:http`, which sends the path, the method and the `Host` as given.
 *
 * @param {string} url
 * @param {string} path
 * @param {Asked} [asked]
 * @returns {Promise<Answer>}
 */
function ask(url, path, { method = 'GET', body, headers = {} } = {}) {
  const { hostname, port } = new URL(url);
  return new Promise((done, failed) => {
    const sent = request({ hostname, port, path, method, headers }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += String(chunk); });
      response.on('end', () => { done({ status: response.statusCode ?? 0, headers: response.headers, body: text }); });
      response.on('error', failed);
    });
    sent.on('error', failed).end(body);
  });
}

/**
 * A socket the API's echo is joined to.
 *
 * @param {string} url
 * @returns {Promise<import('node:stream').Duplex>}
 */
function openSocket(url) {
  const { hostname, port } = new URL(url);
  return new Promise((done, failed) => {
    const sent = request({ hostname, port, path: '/api/socket', headers: { connection: 'Upgrade', upgrade: 'echo' } });
    sent.on('upgrade', (_response, socket) => { done(socket); });
    sent.on('response', () => { failed(new Error('the host did not upgrade')); });
    sent.on('error', failed).end();
  });
}

/**
 * Serve the artifact and close it again.
 *
 * @param {Partial<HostOptions>} options
 * @param {(get: (path: string, asked?: Asked) => Promise<Answer>, url: string) => Promise<void>} run
 */
async function withHost(options, run) {
  const site = await serveArtifact({ artifactRoot, grace: 0, ...options });
  try {
    await run((path, asked) => ask(site.url, path, asked), site.url);
  } finally {
    await site.close();
  }
}

/** @param {string} path such as `index.html` */
const published = (path) => readFile(join(artifactRoot, 'public', path), 'utf8');

/** A copy of the artifact's public files, as a deploy makes one. */
async function deployed() {
  const servedDir = await mkdtemp(join(temporary, 'served-'));
  await cp(join(artifactRoot, 'public'), servedDir, { recursive: true });
  return servedDir;
}

void test('every file goes out with its class, and only a document with the policy', async () => {
  await withHost({}, async (get) => {
    const documents = new Set(report.documents.map(({ path }) => path));
    const classes = new Set();
    for (const file of report.files.filter(({ path }) => path.startsWith('public/'))) {
      const path = file.path.slice('public'.length);
      const { status, headers, body } = await get(path, { headers: FETCH });
      assert.equal(status, 200, path);
      assert.equal(headers['cache-control'], report.cache[file.cache], path);
      assert.equal(headers['content-length'], String(file.bytes), path);
      assert.equal(headers['content-security-policy'], documents.has(file.path) ? report.security.csp : undefined, path);
      if (path.endsWith('.js')) assert.equal(body, await published(path), path);
      classes.add(file.cache);
    }
    assert.deepEqual([...classes].sort(), ['immutable', 'revalidate']);

    for (const path of ['/artifact.json', '/THIRD_PARTY_LICENSES.md', '/assets/gone-abcd1234.js', '/src/main.js']) {
      const { status, headers } = await get(path, { headers: FETCH });
      assert.deepEqual([status, headers['cache-control']], [404, 'no-store'], path);
    }
  });
});

void test('each route gets its document, and a URL no file has gets the fallback', async () => {
  const fallback = await published('index.csr.html');
  const one = await published('one/index.html');
  assert.match(one, /<h1>[^/]*\/api\/one for nobody<\/h1>/u);
  await withHost({}, async (get) => {
    /** @type {Record<string, string>} */
    const pages = {
      '/': fallback,
      '/?tab=2': fallback,
      '/one': one,
      '/one/': one,
      '/one?tab=2': one,
      '/two': fallback,
      '/releases/1.3': fallback,
      '/posts/ada@example.com': fallback,
      '/posts/%E0%A4%A': fallback,
      '/posts/a%00b': fallback,
      '//one.example/x': fallback,
    };
    for (const [path, expected] of Object.entries(pages)) {
      const { status, headers, body } = await get(path, { headers: PAGE });
      assert.equal(status, 200, path);
      assert.equal(body, expected, path);
      assert.equal(headers['content-security-policy'], report.security.csp, path);
      assert.equal(headers['cache-control'], report.cache.revalidate, path);
    }

    // A link preview names no type, and a page's own fetch says it is no navigation.
    assert.equal((await get('/two')).body, fallback);
    assert.equal((await get('/two', { headers: { accept: '*/*' } })).body, fallback);
    assert.equal((await get('/two', { headers: FETCH })).status, 404);
    assert.equal((await get('/.well-known/change-password')).status, 404);
  });
});

void test('a request no page can answer gets 400, 403, 404 or 405', async () => {
  const servedDir = await deployed();
  await writeFile(join(temporary, 'secret.txt'), 'not yours');
  await writeFile(join(servedDir, '.env'), 'TOKEN=secret');
  await symlink(join(temporary, 'secret.txt'), join(servedDir, 'leak.txt'));
  await withHost({ servedDir, origin: ORIGIN, allowedHosts: ['www.shop.example'] }, async (get) => {
    /** @type {Array<[string, Asked, number]>} */
    const refused = [
      ['/assets/%zz', { headers: FETCH }, 400],
      ['*', { headers: FETCH }, 400],
      ['/..%2f..%2fsecret.txt', { headers: PAGE }, 403],
      ['/.env', { headers: PAGE }, 403],
      ['/leak.txt', { headers: PAGE }, 403],
      ['/app.js', { headers: PAGE }, 404],
      ['/one', { method: 'TRACE' }, 405],
      ['/one', { method: 'POST', body: 'x' }, 405],
      ['/', { method: 'DELETE' }, 405],
      ['/one', { method: 'OPTIONS' }, 405],
      ['/one', { headers: { host: 'other.example' } }, 403],
      ['/one', { headers: { host: 'shop.example@other.example' } }, 403],
      ['/one', { headers: { host: 'shop.example/x' } }, 403],
    ];
    for (const [path, asked, status] of refused) {
      const answer = await get(path, asked);
      assert.equal(answer.status, status, `${asked.method ?? 'GET'} ${path} ${JSON.stringify(asked.headers)}`);
      assert.equal(answer.headers['cache-control'], 'no-store', path);
      if (status === 405) assert.equal(answer.headers.allow, 'GET, HEAD');
    }
    for (const host of ['shop.example', 'shop.example:443', 'WWW.shop.example', '127.0.0.1', 'localhost:1']) {
      assert.equal((await get('/one', { headers: { host } })).status, 200, host);
    }
  });
});

void test('HEAD sends no body, a known file is a 304, and a range is the whole file', async () => {
  await withHost({}, async (get) => {
    const { path, bytes } = /** @type {{ path: string, bytes: number }} */ (report.files.find((file) => file.cache === 'immutable'));
    for (const asked of [path.slice('public'.length), '/one', '/two']) {
      const head = await get(asked, { method: 'HEAD' });
      const full = await get(asked);
      assert.deepEqual([head.status, head.body], [200, ''], asked);
      assert.equal(head.headers['content-length'], String(Buffer.byteLength(full.body)), asked);

      const known = await get(asked, { headers: { 'if-none-match': String(full.headers.etag) } });
      assert.deepEqual([known.status, known.body], [304, ''], asked);
      assert.equal(known.headers['cache-control'], full.headers['cache-control'], asked);
      assert.equal(known.headers['content-security-policy'], full.headers['content-security-policy'], asked);
    }
    const range = await get(path.slice('public'.length), { headers: { range: 'bytes=0-9' } });
    assert.deepEqual([range.status, range.headers['content-length']], [200, String(bytes)]);
  });
});

void test('two builds never share a validator, even with the same size and time', async () => {
  const servedDir = await deployed();
  await utimes(join(servedDir, 'index.html'), 1, 1);
  const next = await mkdtemp(join(temporary, 'next-'));
  await writeReport(next, { ...report, release: { ...report.release, commit: '1'.repeat(40) } });
  /** @type {unknown[]} */
  const tags = [];
  for (const root of [artifactRoot, artifactRoot, next]) {
    await withHost({ artifactRoot: root, servedDir }, async (get) => { tags.push((await get('/')).headers.etag); });
  }
  assert.equal(tags[0], tags[1], 'a restart of the same build keeps it');
  assert.notEqual(tags[0], tags[2]);
});

void test('an upstream gets every method, cookie and stream under its prefix', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  await withHost({ upstreams: [upstream, '/dead/=http://127.0.0.1:1'] }, async (get, url) => {
    const read = await get('/api/one?tab=2', { headers: { ...PAGE, cookie: 'visitor=ada' } });
    assert.equal(read.body, '/api/one?tab=2 for visitor=ada', 'the API answers, even where a page could');

    writes.length = 0;
    const write = await get('/api/posts', { method: 'POST', body: 'hello', headers: { cookie: 'visitor=ada' } });
    assert.deepEqual([write.status, write.body], [201, 'written by visitor=ada']);
    assert.deepEqual(write.headers['set-cookie'], ['a=1; HttpOnly', 'b=2']);
    assert.deepEqual(writes, ['POST /api/posts hello']);

    const events = await fetch(`${url}/api/events`, { signal: AbortSignal.timeout(2000) });
    const reader = /** @type {ReadableStream<Uint8Array>} */ (events.body).getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: 1\n\n');
    await reader.cancel();

    const socket = await openSocket(url);
    const echoed = new Promise((done) => { socket.once('data', done); });
    socket.write('over the socket');
    assert.equal(String(await echoed), 'over the socket');
    socket.destroy();

    assert.equal((await get('/dead/x', { method: 'POST', body: 'x' })).status, 502);
    assert.equal(logged.mock.callCount(), 1);
  });
});

void test('a document written while the host runs is served at once, with the policy', async () => {
  const servedDir = await deployed();
  const upstreams = [parseUpstream(upstream)];
  await withHost({ servedDir, render: true, origin: ORIGIN, upstreams }, async (get) => {
    const before = await get('/', { headers: PAGE });
    assert.equal(before.headers['cache-control'], 'private, no-store', '/ is rendered until it has a document');
    assert.equal((await get('/index.html')).body, await published('index.csr.html'), "the file is still the build's");

    const routes = ['/', '/one', '/two', '/posts/new'];
    const written = await refreshDocuments({ artifactRoot, servedDir, routes, renderer: 'node', upstreams });
    assert.deepEqual(written.map(({ error }) => error), [null, null, null, null]);

    for (const route of routes) {
      const { status, headers, body } = await get(route, { headers: PAGE });
      assert.equal(status, 200, route);
      assert.equal(body, await readFile(join(servedDir, route, 'index.html'), 'utf8'), route);
      assert.equal(headers['cache-control'], report.cache.revalidate, route);
      assert.equal(headers['content-security-policy'], report.security.csp, route);
    }

    await writeFile(join(servedDir, 'one', 'index.html'), 'edited');
    assert.equal((await get('/one')).body, 'edited');
    // A withdrawn page has no document, and is rendered again.
    await rm(join(servedDir, 'two'), { recursive: true });
    await rm(join(servedDir, 'index.html'));
    for (const route of ['/two', '/']) {
      const { status, headers } = await get(route);
      assert.deepEqual([status, headers['cache-control']], [200, 'private, no-store'], route);
    }
  });
});

void test('with render, a URL no file has is a page of its own', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  await withHost({ render: true, origin: ORIGIN, upstreams: [upstream] }, async (get) => {
    for (const path of ['/', '/two']) {
      const { status, headers, body } = await get(path, { headers: { ...PAGE, cookie: 'visitor=ada' } });
      assert.equal(status, 200, path);
      assert.match(body, /<h1>[^/]*\/api\/\S* for visitor=ada<\/h1>/u, path);
      assert.equal(headers['content-security-policy'], report.security.csp, path);
      assert.equal(headers['cache-control'], 'private, no-store', path);
      assert.equal(headers['content-length'], String(Buffer.byteLength(body)), path);
      assert.equal(headers.etag, undefined, path);
    }
    assert.equal((await get('/one')).body, await published('one/index.html'), 'a document still answers its route');

    // A crawler or a link preview that names no type gets the page too.
    assert.match((await get('/two')).body, /<h1>/u);
    const head = await get('/two', { method: 'HEAD', headers: PAGE });
    assert.deepEqual([head.status, head.body], [200, '']);

    /** @type {Array<[string, number]>} */
    const statuses = [
      ['/gone', 410],
      ['/nowhere', 404],
      ['/releases/1.3', 404],
      ['/posts/%E0%A4%A', 404],
      ['//evil.example/x', 404],
      ['/three', 500],
    ];
    for (const [path, status] of statuses) {
      const answer = await get(path, { headers: PAGE });
      assert.equal(answer.status, status, path);
      assert.equal(answer.headers['content-security-policy'], report.security.csp, path);
      const said = JSON.stringify([answer.headers, answer.body]);
      assert.ok(!said.includes('answered 502') && !said.includes('not UTF-8'), `${path} tells the visitor why`);
    }
    assert.ok(logged.mock.calls.some(({ arguments: [line] }) => String(line).startsWith('render: /three: its navigation failed')));

    const moved = await get('/login?next=%2Fone%3Ftab%3D2%23top', { headers: PAGE });
    assert.deepEqual([moved.status, moved.headers.location, moved.body], [302, '/one?tab=2#top', '']);
    assert.equal((await get('/nowhere', { headers: FETCH })).status, 404);
    assert.equal((await get('/nowhere', { headers: FETCH })).body, 'Not found', "a page's fetch gets no page");
    assert.equal((await get('/', { method: 'POST', body: 'x' })).status, 405);
  });
});

void test('a page reads the public origin, whatever the Host header says', async (t) => {
  t.mock.method(console, 'error', () => {});
  await withHost({ render: true, origin: ORIGIN, allowedHosts: ['inside.example'], upstreams: [upstream] }, async (get) => {
    // The guard sends the visitor to `next`, and the router refuses another origin than the page's.
    const headers = { ...PAGE, host: 'inside.example', 'x-forwarded-host': 'inside.example' };
    const own = await get(`/login?next=${encodeURIComponent(`${ORIGIN}/one`)}`, { headers });
    assert.deepEqual([own.status, own.headers.location], [302, '/one']);
    const other = await get(`/login?next=${encodeURIComponent('http://inside.example/one')}`, { headers });
    assert.deepEqual([other.status, other.headers.location], [500, undefined]);
  });
  await assert.rejects(serveArtifact({ artifactRoot, render: true }), /`render` needs `origin`/u);
  for (const limit of ['timeout', 'threads', 'queue', 'memory']) {
    for (const value of [0, 1.5, NaN]) {
      const options = { artifactRoot, render: true, origin: ORIGIN, [limit]: value };
      await assert.rejects(serveArtifact(options), new RegExp(`${limit} must be a whole number above 0`, 'u'));
    }
  }
  for (const origin of ['shop.example', 'https://shop.example/app', 'ftp://shop.example', 'https://u@shop.example']) {
    await assert.rejects(serveArtifact({ artifactRoot, origin }), /must be the site's public origin/u, origin);
  }
});

void test('a host of two builds, or of the wrong artifact, does not start', async () => {
  const servedDir = await deployed();
  await writeFile(join(servedDir, 'index.csr.html'), `${await published('index.csr.html')}<!-- another build -->`);
  await assert.rejects(serveArtifact({ artifactRoot, servedDir }), /holds another build than the one/u);

  const remote = await mkdtemp(join(temporary, 'remote-'));
  await writeReport(remote, remoteReport());
  await assert.rejects(serveArtifact({ artifactRoot: remote }), /is a Remote's artifact/u);
  await assert.rejects(serveArtifact({ artifactRoot, remotes: [artifactRoot] }), /not a Remote's/u);
});

void test("a Remote is served under its base, by its own report's classes", async () => {
  const root = await mkdtemp(join(temporary, 'remote-'));
  const shell = remoteReport();
  const entry = 'public/assets/remote-entry-abcd1234.js';
  const file = { path: entry, cache: /** @type {const} */ ('immutable'), bytes: 4, gzip: 4, brotli: 4, sha256: 'd'.repeat(64) };
  const cache = { ...shell.cache, immutable: 'public, max-age=60' };
  await writeReport(root, { ...shell, files: [file], cache });
  await mkdir(join(root, 'public', 'assets'), { recursive: true });
  await writeFile(join(root, entry), 'code');

  await withHost({ remotes: [root] }, async (get) => {
    const served = await get(shell.remote.url, { headers: FETCH });
    assert.deepEqual([served.status, served.body, served.headers['cache-control']], [200, 'code', 'public, max-age=60']);
    assert.equal((await get(`${shell.base}assets/gone.js`)).status, 404);
  });
});

void test('a host that closes finishes what is under way and ends what never would', async () => {
  const site = await serveArtifact({ artifactRoot, render: true, origin: ORIGIN, upstreams: [upstream], grace: 1_500 });
  wait = 300;
  try {
    const events = await fetch(`${site.url}/api/events`);
    const streamed = events.text().then(() => 'ended', () => 'cut');
    const socket = await openSocket(site.url);
    const left = new Promise((done) => { socket.on('error', () => undefined).on('close', () => { done('closed'); }); });
    const kept = ask(site.url, '/two', { headers: { ...PAGE, connection: 'keep-alive' } });
    const read = ask(site.url, '/api/one');
    await new Promise((done) => { setTimeout(done, 50); });

    const started = Date.now();
    const closed = site.close();
    await assert.rejects(ask(site.url, '/one'), /ECONNREFUSED/u, 'nobody new gets in');
    assert.equal((await kept).status, 200);
    assert.equal((await read).status, 200);
    assert.equal(await streamed, 'cut');
    assert.equal(await left, 'closed');
    await closed;
    assert.ok(Date.now() - started < 3_000);
  } finally {
    wait = 0;
    await site.close();
  }
});

void test('a visitor who leaves ends their render, and nobody hears of it', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  wait = 10_000;
  reads.length = 0;
  dropped.length = 0;
  try {
    await withHost({ render: true, origin: ORIGIN, upstreams: [upstream] }, async (get, url) => {
      const { hostname, port } = new URL(url);
      const sent = request({ hostname, port, path: '/two', headers: PAGE });
      const gone = new Promise((done) => { sent.on('error', () => undefined).on('close', done); });
      sent.end();
      while (!reads.includes('/api/two')) await delay(10);
      sent.destroy();
      await gone;
      while (!dropped.includes('/api/two')) await delay(10);

      wait = 0;
      assert.equal((await get('/two', { headers: PAGE })).status, 200);
      assert.equal(logged.mock.callCount(), 0);
    });
  } finally {
    wait = 0;
  }
});

void test('a page no thread has room for is a 503 that the browser can start from', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const fallback = await published('index.csr.html');
  await withHost({ render: true, origin: ORIGIN, upstreams: [upstream], threads: 1, queue: 1 }, async (get) => {
    await get('/', { headers: PAGE });
    wait = 500;
    try {
      // The thread renders 16 at once, and one more waits.
      const answers = await Promise.all(Array.from({ length: 20 }, () => get('/two', { headers: PAGE })));
      const refused = answers.filter(({ status }) => status === 503);
      assert.equal(refused.length, 3);
      assert.equal(answers.filter(({ status }) => status === 200).length, 17);
      for (const { headers, body } of refused) {
        assert.equal(headers['retry-after'], '5');
        assert.equal(headers['cache-control'], 'private, no-store');
        assert.equal(headers['content-security-policy'], report.security.csp);
        assert.equal(body, fallback);
        assert.ok(!JSON.stringify(headers).includes('thread'), 'only the log says why');
      }
      assert.deepEqual(
        [...new Set(logged.mock.calls.map(({ arguments: [line] }) => String(line)))],
        ['render: /two: no thread is free, and 1 other page(s) wait for one'],
      );
    } finally {
      wait = 0;
    }
    assert.equal((await get('/two', { headers: PAGE })).status, 200);
  });
});

void test('verify-http passes a host of files, a refreshed one and one that renders', async () => {
  const upstreams = [parseUpstream(upstream)];
  const rendering = { render: true, origin: ORIGIN, upstreams };
  const UNKNOWN = '/__srl-verify/no-document';

  await withHost({}, async (_get, origin) => {
    const { files } = await verifyHttpArtifact({ artifactRoot, origin });
    assert.equal(files, report.files.filter(({ path }) => path.startsWith('public/')).length);
    await assert.rejects(verifyHttpArtifact({ artifactRoot, origin, rendered: true }), /it holds no render/u);
  });
  await withHost(rendering, async (_get, origin) => {
    const { rendered } = await verifyHttpArtifact({ artifactRoot, origin, rendered: true });
    assert.deepEqual(rendered, { '/': 200, [UNKNOWN]: 404 });
    await assert.rejects(verifyHttpArtifact({ artifactRoot, origin }), /served bytes differ for \//u);
  });

  const servedDir = await deployed();
  // `/one` is rendered as a build renders it, and its data has changed since.
  await refreshDocuments({ artifactRoot, servedDir, routes: ['/'], renderer: 'node', upstreams });
  await writeFile(
    join(servedDir, 'one', 'index.html'),
    (await published('one/index.html')).replace('/api/one for nobody', '/api/one, edited'),
  );
  await withHost({ servedDir }, async (_get, origin) => {
    const { refreshed } = await verifyHttpArtifact({ artifactRoot, origin, refreshed: true });
    assert.deepEqual(refreshed, ['/', '/one']);
    await assert.rejects(verifyHttpArtifact({ artifactRoot, origin }), /served bytes differ/u);
  });
  await withHost({ servedDir, ...rendering }, async (_get, origin) => {
    const { refreshed, rendered } = await verifyHttpArtifact({ artifactRoot, origin, refreshed: true, rendered: true });
    assert.deepEqual([refreshed, rendered], [['/one'], { '/': 200, [UNKNOWN]: 404 }]);
  });
});

void test('a stopped server leaves no process behind', async () => {
  const script = join(temporary, 'server.mjs');
  await writeFile(script, `
    import { serveArtifact } from ${JSON.stringify(pathToFileURL(join(REPO, 'cli/server/host.mjs')).href)};
    const site = await serveArtifact(${JSON.stringify({ artifactRoot, render: true, origin: ORIGIN, upstreams: [upstream] })});
    process.once('SIGTERM', site.close);
    console.log(site.url);
  `);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const url = await new Promise((done) => { child.stdout.once('data', (line) => { done(String(line).trim()); }); });
    assert.equal((await ask(url, '/two', { headers: PAGE })).status, 200);
    const exited = new Promise((done) => { child.on('exit', (code, signal) => { done([code, signal]); }); });
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null]);
  } finally {
    child.kill('SIGKILL');
  }
});

/**
 * Run `srl preview` until it prints its address or ends.
 *
 * @param {string[]} args
 */
async function preview(args) {
  const child = spawn(process.execPath, [SRL, 'preview', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const output = { stdout: '', stderr: '' };
  child.stderr.on('data', (chunk) => { output.stderr += String(chunk); });
  const exited = new Promise((done) => { child.on('close', done); });
  const url = await new Promise((done) => {
    child.stdout.on('data', (chunk) => {
      output.stdout += String(chunk);
      const address = /^ {2}(http:\S+)$/mu.exec(output.stdout)?.[1];
      if (address !== undefined) done(address);
    });
    void exited.then(() => { done(null); });
  });
  return { url: /** @type {string | null} */ (url), output, exited, stop: () => child.kill('SIGINT') };
}

void test('srl preview serves an artifact on this machine until it is stopped', async () => {
  const files = await preview(['--artifact', artifactRoot, '--port', '0']);
  const pages = await preview([`--artifact=${artifactRoot}`, '--port=0', '--render', '--proxy', upstream]);
  try {
    await verifyHttpArtifact({ artifactRoot, origin: String(files.url) });
    assert.deepEqual((await verifyHttpArtifact({ artifactRoot, origin: String(pages.url), rendered: true })).rendered, {
      '/': 200,
      '/__srl-verify/no-document': 404,
    });
    assert.match(String(files.url), /^http:\/\/localhost:\d+$/u);
    assert.match(pages.output.stdout, /\/api\/ -> http:\/\/127\.0\.0\.1:\d+/u);
  } finally {
    files.stop();
    pages.stop();
  }
  assert.deepEqual(await Promise.all([files.exited, pages.exited]), [0, 0]);
});

void test('srl preview says what it takes, and refuses what it does not know', async () => {
  const help = await preview(['--help']);
  assert.equal(await help.exited, 0);
  assert.match(help.output.stdout, /^usage: srl preview --artifact <dir>/u);

  /** @type {Array<[string[], RegExp]>} */
  const refused = [
    [[], /^usage: srl preview --artifact <dir>/u],
    [['--artifact', artifactRoot, '--watch'], /--watch/u],
    [['--artifact', artifactRoot, 'dist/web'], /dist\/web/u],
    [['--artifact', artifactRoot, '--port'], /--port/u],
    [['--artifact', artifactRoot, '--port', 'x'], /--port must be a number from 0 to 65535: x/u],
    [['--artifact', artifactRoot, '--proxy', '/api'], /--proxy \/api is not <prefix>=<origin>/u],
    [['--artifact', temporary], /there is no .*artifact\.json\. `srl build` writes an artifact/u],
  ];
  const answers = await Promise.all(refused.map(([args]) => preview(args)));
  for (const [at, { url, output, exited }] of answers.entries()) {
    const [args, message] = /** @type {[string[], RegExp]} */ (refused[at]);
    assert.deepEqual([url, await exited], [null, 1], args.join(' '));
    assert.match(output.stderr, message, args.join(' '));
  }
});
