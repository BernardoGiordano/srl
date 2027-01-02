import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { forwardRead, forwarding, parseUpstream, upstreamFor } from '../origin/forwarding.mjs';
import { serveOrigin } from '../origin/index.mjs';

/**
 * The forwarding rule on its own, behind a bare origin. `serve-proxy.test.mjs` pins
 * what `srl serve` forwards. This file pins the parsing, the matching and the
 * read-only mode the prerender uses.
 */

const BUILD = fileURLToPath(new URL('../delivery/build.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** An upstream that records each request and answers with what it saw. */
async function upstream() {
  /** @type {Array<{ method: string, url: string }>} */
  const seen = [];
  const server = createServer((incoming, response) => {
    seen.push({ method: incoming.method ?? '', url: incoming.url ?? '' });
    incoming.resume();
    incoming.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ method: incoming.method, url: incoming.url }));
    });
  });
  server.on('upgrade', (incoming, socket) => {
    seen.push({ method: 'UPGRADE', url: incoming.url ?? '' });
    socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n');
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    origin: new URL(`http://127.0.0.1:${String(port)}`),
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * An empty origin whose only route is a read-only forwarding of /api.
 *
 * @param {URL} origin
 */
async function readOnlyOrigin(origin) {
  const dir = await mkdtemp(join(tmpdir(), 'forwarding-'));
  const forwards = forwarding([{ prefix: '/api', origin }], { readOnly: true });
  const running = await serveOrigin({ mounts: [['/', dir]], route: forwards.route });
  running.server.on('upgrade', forwards.upgrade);
  return {
    base: running.url,
    close: async () => {
      forwards.close();
      await running.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * The status an upgrade request gets.
 *
 * @param {string} url
 * @returns {Promise<number | undefined>}
 */
function upgradeStatus(url) {
  return new Promise((done, failed) => {
    const asked = request(url, { headers: { Connection: 'Upgrade', Upgrade: 'echo' } });
    asked.on('upgrade', (response, socket) => {
      socket.destroy();
      done(response.statusCode);
    });
    asked.on('response', (response) => {
      response.resume();
      done(response.statusCode);
    });
    asked.on('error', failed);
    asked.end();
  });
}

void test('an upstream is <prefix>=<origin>, and the trailing slash is dropped', () => {
  const parsed = parseUpstream('/api/=http://127.0.0.1:8001');
  assert.equal(parsed.prefix, '/api');
  assert.equal(parsed.origin.origin, 'http://127.0.0.1:8001');
  assert.equal(parseUpstream('/feed.xml=https://example.org').prefix, '/feed.xml');

  assert.throws(() => parseUpstream('/api'), /--proxy \/api is not <prefix>=<origin>/u);
  assert.throws(() => parseUpstream('api/=http://127.0.0.1:1'), /prefix api\/ does not start with "\/"/u);
  assert.throws(() => parseUpstream('/api/=notaurl'), /origin notaurl is not a URL/u);
  assert.throws(() => parseUpstream('/api/=ftp://host/'), /is not http or https/u);
});

void test('a prefix matches on a segment boundary, and the first match wins', () => {
  const inner = parseUpstream('/api/admin=http://127.0.0.1:2');
  const outer = parseUpstream('/api=http://127.0.0.1:1');
  const upstreams = [inner, outer];
  assert.equal(upstreamFor('/api', upstreams), outer);
  assert.equal(upstreamFor('/api/site', upstreams), outer);
  assert.equal(upstreamFor('/api/admin/users', upstreams), inner);
  assert.equal(upstreamFor('/apiary', upstreams), null);
  assert.equal(upstreamFor('/', upstreams), null);
});

void test('a read-only forwarding passes GET and HEAD and refuses every other method', async () => {
  const api = await upstream();
  const origin = await readOnlyOrigin(api.origin);
  try {
    const read = await fetch(`${origin.base}/api/posts?tag=x`);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { method: 'GET', url: '/api/posts?tag=x' });
    assert.equal((await fetch(`${origin.base}/api/posts`, { method: 'HEAD' })).status, 200);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const write = await fetch(`${origin.base}/api/visits`, { method, body: '{}' });
      assert.equal(write.status, 405, `${method} is refused`);
      assert.equal(write.headers.get('allow'), 'GET, HEAD');
      assert.equal((await write.json()).error, 'read_only');
    }

    // Outside the prefix, the origin's own rules answer.
    assert.equal((await fetch(`${origin.base}/apiary`)).status, 404);

    assert.deepEqual(api.seen, [
      { method: 'GET', url: '/api/posts?tag=x' },
      { method: 'HEAD', url: '/api/posts' },
    ]);
  } finally {
    await origin.close();
    api.close();
  }
});

void test('a page that holds no socket gets the answers a read-only origin gives', async () => {
  const api = createServer((incoming, response) => {
    if (incoming.url === '/api/moved') {
      response.writeHead(302, { Location: 'https://elsewhere.example/', 'Set-Cookie': ['a=1; HttpOnly', 'b=2'] }).end('moved');
      return;
    }
    response.writeHead(incoming.url === '/api/gone' ? 410 : 200, { 'X-Host': String(incoming.headers.host) }).end(`read ${String(incoming.url)}`);
  });
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  const dead = new URL('http://127.0.0.1:1');
  const upstreams = [{ prefix: '/api', origin: new URL(`http://127.0.0.1:${String(port)}`) }, { prefix: '/dead', origin: dead }];

  const dir = await mkdtemp(join(tmpdir(), 'forwarding-'));
  /** @type {string[][]} */
  const logs = [[], []];
  /** @param {number} at @returns {(line: string, ...values: string[]) => void} */
  const log = (at) => (line, ...values) => logs[at]?.push([line, ...values].join('|').replace(/Error:.*/u, 'Error'));
  const origin = await serveOrigin({ mounts: [['/', dir]], route: forwarding(upstreams, { readOnly: true, log: log(0) }).route });
  try {
    for (const [method, href] of [['GET', '/api/x?y=1'], ['HEAD', '/api/x'], ['GET', '/api/gone'], ['GET', '/api/moved'], ['POST', '/api/x'], ['GET', '/dead/x']]) {
      const routed = await fetch(`${origin.url}${String(href)}`, { method: String(method), redirect: 'manual' });
      const read = await forwardRead(
        upstreams,
        { method: String(method), href: String(href), headers: new Headers({ host: 'shop.example' }), signal: new AbortController().signal },
        { fetch, log: log(1) },
      );
      assert.ok(read !== null);
      const name = `${String(method)} ${String(href)}`;
      assert.equal(read.status, routed.status, name);
      assert.equal(typeof read.body === 'string' ? read.body : new TextDecoder().decode(read.body), await routed.text(), name);
      for (const header of ['location', 'allow', 'content-type', 'x-host']) {
        assert.equal(read.headers.get(header), routed.headers.get(header), `${name}: ${header}`);
      }
      assert.deepEqual(read.headers.getSetCookie(), routed.headers.getSetCookie(), name);
    }
    const outside = { method: 'GET', href: '/apiary', headers: new Headers(), signal: new AbortController().signal };
    assert.equal(await forwardRead(upstreams, outside, { fetch, log: log(1) }), null, 'the path belongs to the mounts');
    assert.deepEqual(logs[1], logs[0]);
    assert.equal(logs[0]?.length, 1, 'only the upstream that is down leaves a line');

    const gone = AbortSignal.abort(new Error('the page ended'));
    await assert.rejects(forwardRead(upstreams, { ...outside, href: '/api/x', signal: gone }, { fetch, log: log(1) }), /the page ended/u);
  } finally {
    await origin.close();
    await rm(dir, { recursive: true, force: true });
    api.closeAllConnections();
    api.close();
  }
});

void test('a read-only forwarding refuses an upgrade before the upstream sees it', async () => {
  const api = await upstream();
  const origin = await readOnlyOrigin(api.origin);
  try {
    assert.equal(await upgradeStatus(`${origin.base}/api/socket`), 405);
    assert.equal(await upgradeStatus(`${origin.base}/socket`), 404);
    assert.deepEqual(api.seen, []);
  } finally {
    await origin.close();
    api.close();
  }
});

void test('a target that starts with // belongs to no prefix, and a whole URL to its path', async () => {
  const api = await upstream();
  const origin = await readOnlyOrigin(api.origin);
  const { port } = new URL(origin.base);
  /** @param {string} path @param {Record<string, string>} [headers] @returns {Promise<number | undefined>} */
  const ask = (path, headers = {}) =>
    new Promise((done, failed) => {
      const asked = request({ host: '127.0.0.1', port, path, headers }, (response) => {
        response.resume();
        done(response.statusCode);
      });
      asked.on('error', failed).end();
    });
  try {
    assert.equal(await ask('//host/api/posts'), 404);
    assert.equal(await ask('http://other.example/api/posts?tag=x'), 200);
    assert.deepEqual(api.seen, [{ method: 'GET', url: '/api/posts?tag=x' }]);

    // Nothing catches what an upgrade listener throws, so a bad target must not throw.
    const upgrade = { Connection: 'Upgrade', Upgrade: 'echo' };
    assert.equal(await ask('//[', upgrade), 404);
    assert.equal(await ask('*', upgrade), 400);
  } finally {
    await origin.close();
    api.close();
  }
});

void test('an upstream that stops mid-answer ends the answer, and one that closes an idle connection loses no request', async () => {
  /** @type {WeakSet<object>} */
  const used = new WeakSet();
  const api = createServer((incoming, response) => {
    if (incoming.url === '/api/cut') {
      response.writeHead(200, { 'Content-Length': '100' }).write('the first bytes');
      setTimeout(() => incoming.socket.destroy(), 20);
      return;
    }
    // A connection is closed as its second request arrives, as an idle timeout does.
    if (used.has(incoming.socket)) {
      incoming.socket.destroy();
      return;
    }
    used.add(incoming.socket);
    response.end('read');
  });
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  const origin = await readOnlyOrigin(new URL(`http://127.0.0.1:${String(port)}`));
  try {
    const cut = await fetch(`${origin.base}/api/cut`, { signal: AbortSignal.timeout(2000) });
    await assert.rejects(cut.text(), (error) => /** @type {Error} */ (error).name !== 'TimeoutError');

    for (let count = 0; count < 3; count += 1) {
      const answer = await fetch(`${origin.base}/api/one`);
      assert.deepEqual([answer.status, await answer.text()], [200, 'read']);
    }
  } finally {
    await origin.close();
    api.closeAllConnections();
    api.close();
  }
});

void test('an upload no upstream takes is read to its end, so its connection answers again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'forwarding-'));
  const forwards = forwarding([parseUpstream('/api=http://127.0.0.1:1')]);
  const origin = await serveOrigin({ mounts: [['/', dir]], route: forwards.route });
  const upload = 'x'.repeat(4_000_000);
  const socket = connect(origin.port, '127.0.0.1');
  try {
    const statuses = await new Promise((done, failed) => {
      let answers = '';
      socket.setTimeout(2000, () => { failed(new Error(`only answered ${answers}`)); });
      socket.on('error', failed).on('data', (chunk) => {
        answers += String(chunk);
        const seen = [...answers.matchAll(/^HTTP\/1\.1 (\d+)/gmu)].map(([, status]) => status);
        if (seen.length === 2) done(seen);
      });
      socket.write(`POST /api/upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${String(upload.length)}\r\n\r\n`);
      socket.write(upload);
      socket.write('GET /missing.js HTTP/1.1\r\nHost: localhost\r\n\r\n');
    });
    assert.deepEqual(statuses, ['502', '404']);
  } finally {
    socket.destroy();
    await origin.close();
    await rm(dir, { recursive: true, force: true });
  }
});

void test('an event stream opens before its first event', async () => {
  const api = createServer((_incoming, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.flushHeaders();
  });
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  const origin = await readOnlyOrigin(new URL(`http://127.0.0.1:${String(port)}`));
  try {
    const opened = await fetch(`${origin.base}/api/events`, { signal: AbortSignal.timeout(2000) });
    assert.equal(opened.headers.get('content-type'), 'text/event-stream');
    await opened.body?.cancel();
  } finally {
    await origin.close();
    api.closeAllConnections();
    api.close();
  }
});

void test('a browser that hangs up mid-answer ends the upstream request', async () => {
  /** @type {(value?: unknown) => void} */
  let ended = () => undefined;
  const upstreamClosed = new Promise((resolve) => { ended = resolve; });
  const api = createServer((_incoming, response) => {
    response.on('close', ended);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    response.write('the first of many chunks');
  });
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  const origin = await readOnlyOrigin(new URL(`http://127.0.0.1:${String(port)}`));
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try {
    const hangUp = new AbortController();
    const answer = await fetch(`${origin.base}/api/media/large.webp`, { signal: hangUp.signal });
    assert.equal(answer.status, 200);
    hangUp.abort();

    const outcome = await Promise.race([
      upstreamClosed.then(() => 'closed'),
      new Promise((resolve) => { timer = setTimeout(resolve, 2000, 'still open'); }),
    ]);
    assert.equal(outcome, 'closed');
  } finally {
    clearTimeout(timer);
    await origin.close();
    api.closeAllConnections();
    api.close();
  }
});

/**
 * Run the build's CLI and return its exit code and stderr. Every case here fails
 * while reading its flags, so nothing is built.
 *
 * @param {string[]} args
 */
async function build(args) {
  const child = spawn(process.execPath, [BUILD, '--app', 'example', ...args], {
    cwd: REPO,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  return { code, stderr };
}

void test('srl build refuses --proxy without --prerender, and a malformed --proxy', async () => {
  const alone = await build(['--proxy', '/api/=http://127.0.0.1:8001']);
  assert.equal(alone.code, 1);
  assert.match(alone.stderr, /--proxy forwards a prerender's reads, so it needs --prerender/u);

  const malformed = await build(['--prerender', '/login', '--proxy', '/api']);
  assert.equal(malformed.code, 1);
  assert.match(malformed.stderr, /--proxy \/api is not <prefix>=<origin>/u);
});
