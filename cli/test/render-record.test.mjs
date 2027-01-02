import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  answerDigest,
  asker,
  isPageRead,
  readRecord,
  recordedHeaders,
  renderReasons,
  writeRecord,
} from '../delivery/render-record.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';

/** @import { DocumentRecord } from '../delivery/render-record.mjs' */

/**
 * An API whose answers the test sets by path. It records every request it saw, with
 * its language.
 *
 * @param {Record<string, { status?: number, vary?: string, body: string }>} answers
 */
async function api(answers) {
  /** @type {string[]} */
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(`${request.url ?? ''} ${request.headers['accept-language'] ?? ''} ${request.headers.accept ?? ''}`);
    const answer = answers[request.url ?? ''];
    if (answer === undefined) {
      response.writeHead(404).end();
      return;
    }
    response
      .writeHead(answer.status ?? 200, {
        'Content-Type': 'application/json',
        ...(answer.vary === undefined ? {} : { Vary: answer.vary }),
      })
      .end(answer.body);
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(undefined);
    });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    upstream: parseUpstream(`/api/=http://127.0.0.1:${String(port)}`),
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * @param {string} href
 * @param {string} body
 * @param {{ status?: number, vary?: string | null }} [answer]
 */
function read(href, body, { status = 200, vary = null } = {}) {
  return { href, headers: { accept: 'application/json' }, digest: answerDigest(status, vary, Buffer.from(body)) };
}

void test("an answer's digest counts its status, its Vary header and its body", () => {
  const body = Buffer.from('{"name":"Ada"}');
  const digest = answerDigest(200, null, body);
  assert.match(digest, /^[0-9a-f]{64}$/u);
  assert.equal(answerDigest(200, null, Buffer.from('{"name":"Ada"}')), digest);
  assert.notEqual(answerDigest(404, null, body), digest);
  assert.notEqual(answerDigest(200, 'Cookie', body), digest);
  assert.notEqual(answerDigest(200, null, Buffer.from('{"name":"Bea"}')), digest);
});

void test('the record keeps the headers a page chose and drops the ones the browser adds', () => {
  assert.deepEqual(
    recordedHeaders({
      accept: 'application/json',
      'user-agent': 'HeadlessChrome',
      referer: 'http://127.0.0.1/cv',
      'sec-ch-ua': '"Chromium"',
      'sec-fetch-dest': 'empty',
      'accept-language': 'en',
      'accept-encoding': 'gzip, br',
      connection: 'keep-alive',
      'x-tenant': 'acme',
      'x-many': ['a', 'b'],
      cookie: 'session=1',
    }),
    { accept: 'application/json', 'accept-language': 'en', 'x-many': 'a, b', 'x-tenant': 'acme' },
  );
});

void test('a read is a fetch or a script the page sent with GET', () => {
  assert.equal(isPageRead('GET', { 'sec-fetch-dest': 'empty' }), true);
  assert.equal(isPageRead('GET', { 'sec-fetch-dest': 'script' }), true);
  assert.equal(isPageRead('GET', {}), true);
  assert.equal(isPageRead('HEAD', { 'sec-fetch-dest': 'empty' }), false);
  assert.equal(isPageRead('GET', { 'sec-fetch-dest': 'image' }), false);
  assert.equal(isPageRead('GET', { 'sec-fetch-dest': 'empty', accept: 'text/event-stream' }), false);
});

void test('a record is read back only for its own build and version', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'render-record-'));
  try {
    const file = join(dir, 'record.json');
    const none = { documents: {}, list: null };
    assert.deepEqual(await readRecord(file, 'a'), none, 'a missing file is no record');

    /** @type {Record<string, DocumentRecord>} */
    const documents = { '/cv': { clock: false, reads: [read('/api/cv', '{}')] } };
    await writeRecord(file, 'a', { documents, list: null });
    assert.deepEqual(await readRecord(file, 'a'), { documents, list: null });
    const list = { asked: { clock: false, reads: [read('/api/pages', '[]')] }, pages: { '/b': '/:id', '/cv': '/cv' } };
    await writeRecord(file, 'a', { documents, list });
    assert.deepEqual(await readRecord(file, 'a'), { documents, list });
    assert.deepEqual(await readRecord(file, 'b'), none, "another build's record is no record");
    assert.deepEqual(await readdir(dir), ['record.json'], 'no temporary file is left');

    const written = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...written, version: 0 }));
    assert.deepEqual(await readRecord(file, 'a'), none, 'another version is no record');
    await writeFile(file, '{"version":1,');
    assert.deepEqual(await readRecord(file, 'a'), none, 'a torn file is no record');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('a read is asked once, and its digest is the digest of its answer', async () => {
  const server = await api({ '/api/site': { vary: 'Cookie', body: '{"name":"Ada"}' } });
  try {
    const ask = asker([server.upstream], 'en');
    const site = { href: '/api/site', headers: { accept: 'application/json' } };
    assert.equal(await ask(site), answerDigest(200, 'Cookie', Buffer.from('{"name":"Ada"}')));
    assert.equal(await ask(site), answerDigest(200, 'Cookie', Buffer.from('{"name":"Ada"}')));
    assert.equal(await ask({ href: '/feed.xml', headers: {} }), null, 'a path no upstream owns');
    assert.deepEqual(server.seen, ['/api/site en application/json']);
  } finally {
    server.close();
  }
});

void test('a route renders again only when the record cannot vouch for its document', async () => {
  const server = await api({
    '/api/site': { body: '{"name":"Ada"}' },
    '/api/cv': { body: '{"jobs":2}' },
    '/api/session': { status: 401, vary: 'Cookie', body: '{}' },
  });
  try {
    /** @type {Record<string, DocumentRecord>} */
    const record = {
      '/cv': {
        clock: false,
        reads: [read('/api/site', '{"name":"Ada"}'), read('/api/cv', '{"jobs":2}')],
      },
      '/art': { clock: false, reads: [read('/api/site', '{"name":"Ada"}'), read('/api/art', '[]')] },
      '/blog': { clock: false, reads: [read('/api/site', '{"name":"Bea"}')] },
      '/login': { clock: false, reads: [read('/api/session', '{}', { status: 401, vary: 'Cookie' })] },
      '/projects': { clock: true, reads: [read('/api/site', '{"name":"Ada"}')] },
      '/gone': { clock: false, reads: [] },
      '/redirected': { clock: false, reads: [{ href: '/api/old', headers: {}, digest: null }] },
      '/elsewhere': { clock: false, reads: [read('/feed.xml', '<rss/>')] },
    };
    const reasons = await renderReasons([...Object.keys(record), '/new'], record, {
      ask: asker([server.upstream], 'it'),
      hasDocument: (route) => Promise.resolve(route !== '/gone'),
    });

    assert.deepEqual(Object.fromEntries(reasons), {
      '/cv': null,
      '/art': '/api/art changed',
      '/blog': '/api/site changed',
      '/login': null,
      '/projects': 'its page reads the clock',
      '/gone': 'its document is missing',
      '/redirected': '/api/old had no answer to record',
      '/elsewhere': '/feed.xml did not answer',
      '/new': 'the record has no render of it',
    });
    // Each read is asked once however many documents share it, with the page's own
    // headers and the document's language.
    assert.deepEqual(server.seen.toSorted(), [
      '/api/art it application/json',
      '/api/cv it application/json',
      '/api/session it application/json',
      '/api/site it application/json',
    ]);
  } finally {
    server.close();
  }
});

void test('a refresh asks its reads at once, up to a limit', async () => {
  let open = 0;
  let most = 0;
  /** @type {Array<() => void>} */
  const held = [];
  const server = createServer((_request, response) => {
    open += 1;
    most = Math.max(most, open);
    const answer = () => {
      open -= 1;
      response.writeHead(200).end('{}');
    };
    // Nothing answers until eight reads wait together, so asking one by one times out.
    if (held.push(answer) < 8) return;
    for (const release of held.splice(0)) release();
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(undefined);
    });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  try {
    const routes = Array.from({ length: 16 }, (_, at) => `/post-${String(at)}`);
    const record = Object.fromEntries(
      routes.map((route) => [route, { clock: false, reads: [read(`/api${route}`, '{}')] }]),
    );
    const reasons = await renderReasons(routes, record, {
      ask: asker([parseUpstream(`/api/=http://127.0.0.1:${String(port)}`)], null),
      hasDocument: () => Promise.resolve(true),
    });
    assert.deepEqual([...reasons], routes.map((route) => [route, null]));
    assert.equal(most, 8);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
