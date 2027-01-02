/**
 * What `verifyHttpArtifact` asks of a live origin, against a host stated in a few
 * lines.
 *
 * The report is the shared fixture with real digests, and the host is a `fetch` that
 * answers from a table. A case changes one answer and asserts the verifier names it.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { writeReport } from '../delivery/artifact-report.mjs';
import { verifyHttpArtifact } from '../delivery/verify-http.mjs';
import { prerenderedReport } from './support/artifact-report-fixture.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */

const SCRIPTS =
  '<script type="importmap">{"imports":{}}</script><script type="module" src="/assets/entry-abcd1234.js"></script>';

const BODIES = {
  'public/index.csr.html': `<!doctype html>${SCRIPTS}<app-root></app-root>\n`,
  'public/index.html': '<!doctype html><app-root><home-page></home-page></app-root>\n',
  'public/login/index.html': '<!doctype html><app-root><login-page></login-page></app-root>\n',
};

/** @returns {ShellArtifactReport} */
function report() {
  const base = prerenderedReport();
  const files = base.files.map((file) => {
    const body = Buffer.from(BODIES[/** @type {keyof typeof BODIES} */ (file.path)]);
    return {
      ...file,
      bytes: body.byteLength,
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  });
  return { ...base, files };
}

/**
 * A host that serves the fixture correctly, so each case can break one answer. `*`
 * answers a navigation no other entry does.
 *
 * @param {ShellArtifactReport} artifact
 * @returns {Map<string, { body: string, headers: Record<string, string>, status?: number }>}
 */
function correctHost(artifact) {
  const page = (/** @type {keyof typeof BODIES} */ path) => ({
    body: BODIES[path],
    headers: {
      'cache-control': artifact.cache.revalidate,
      'content-security-policy': artifact.security.csp,
    },
  });
  return new Map([
    ['/index.csr.html', page('public/index.csr.html')],
    ['/index.html', page('public/index.html')],
    ['/login/index.html', page('public/login/index.html')],
    ['/', page('public/index.html')],
    ['/login', page('public/login/index.html')],
    ['*', page('public/index.csr.html')],
  ]);
}

/**
 * @param {ReturnType<typeof correctHost>} host
 * @returns {typeof globalThis.fetch}
 */
function fetchFrom(host) {
  return (input, init) => {
    const navigation = new Headers(init?.headers).get('accept') === 'text/html';
    const answer = host.get(new URL(/** @type {URL} */ (input)).pathname) ?? (navigation ? host.get('*') : undefined);
    if (answer === undefined) return Promise.resolve(new Response('Not found', { status: 404 }));
    return Promise.resolve(new Response(answer.body, { status: answer.status ?? 200, headers: answer.headers }));
  };
}

/**
 * @param {(host: ReturnType<typeof correctHost>, artifact: ShellArtifactReport) => void} change
 * @param {{ refreshed?: boolean, rendered?: boolean }} [options]
 */
async function verify(change = () => {}, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'srl-verify-http-'));
  try {
    const artifact = report();
    await writeReport(root, artifact);
    await mkdir(join(root, 'public'));
    await writeFile(join(root, 'public/index.csr.html'), BODIES['public/index.csr.html']);
    const host = correctHost(artifact);
    change(host, artifact);
    return await verifyHttpArtifact({
      artifactRoot: root,
      origin: 'https://example.test/',
      fetch: fetchFrom(host),
      ...options,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test('a host that serves every document at its file and its route passes', async () => {
  const result = await verify();
  assert.equal(result.files, 3);
});

void test('every document carries the artifact CSP, not only the fallback', async () => {
  await assert.rejects(
    verify((host) => {
      const login = host.get('/login/index.html');
      if (login !== undefined) delete login.headers['content-security-policy'];
    }),
    /served CSP for \/login\/index\.html differs/u,
  );
});

void test('a route answered by the fallback instead of its own document is refused', async () => {
  await assert.rejects(
    verify((host) => {
      const fallback = host.get('*');
      if (fallback !== undefined) host.set('/login', fallback);
    }),
    /served bytes differ for \/login/u,
  );
});

void test('a route the host does not answer is refused', async () => {
  await assert.rejects(
    verify((host) => host.set('/login', { body: 'Not found', headers: {}, status: 404 })),
    /route \/login answered 404/u,
  );
});

void test('a navigation no document names gets the fallback, whatever its status', async () => {
  const result = await verify((host) => {
    const fallback = host.get('*');
    if (fallback !== undefined) fallback.status = 404;
  });
  assert.equal(result.files, 3);

  // The rewrite rule of a host that still sends an unknown path to the home page.
  await assert.rejects(
    verify((host) => {
      const home = host.get('/');
      if (home !== undefined) host.set('*', home);
    }),
    /served bytes differ for \/__srl-verify\/no-document/u,
  );
});

void test('a document rendered after the build passes only when it runs what the build runs', async () => {
  /** @param {string} body what the host answers /login with, at its route and its file */
  const login = (body) => (/** @type {ReturnType<typeof correctHost>} */ host) => {
    for (const path of ['/login', '/login/index.html']) {
      const answer = host.get(path);
      if (answer !== undefined) host.set(path, { ...answer, body });
    }
  };
  const pin = `sha384-${'A'.repeat(64)}`;
  const preload = `<link rel="modulepreload" href="/assets/entry-abcd1234.js" integrity="${pin}">`;
  const edited = `<!doctype html><title>Edited</title>${preload}${SCRIPTS}<app-root><login-page>new</login-page></app-root>`;

  await assert.rejects(verify(login(edited)), /served bytes differ for \/login/u);
  const result = await verify(login(edited), { refreshed: true });
  assert.deepEqual(result.refreshed, ['/login']);

  /** @type {Array<[string, string, RegExp]>} */
  const cases = [
    ['another build', edited.replace('{"imports":{}}', '{"imports":{"a":"/a.js"}}'), /its scripts are not the build's/u],
    ['an added script', edited.replace('new<', 'new<script src="/media/x.js"></script><'), /its scripts are not the build's/u],
    [
      'a script in a shadow root',
      edited.replace('new<', 'new<template shadowrootmode="open"><script src="/media/x.js"></script></template><'),
      /its scripts are not the build's/u,
    ],
    ['another pin', edited.replace(pin, `sha384-${'B'.repeat(64)}`), /preloads \/assets\/entry-abcd1234\.js without the build's pin/u],
    ['the fallback', BODIES['public/index.csr.html'], /it holds no render/u],
  ];
  for (const [name, body, message] of cases) {
    await assert.rejects(verify(login(body), { refreshed: true }), message, name);
  }

  // The fallback and every other file keep the bytes the report records.
  await assert.rejects(
    verify((host) => host.set('*', { ...(host.get('*') ?? { headers: {} }), body: edited }), { refreshed: true }),
    /served bytes differ for \/__srl-verify\/no-document/u,
  );
});

void test('a host that renders pages passes only when asked for, and only with pages of this build', async () => {
  const page = `<!doctype html>${SCRIPTS}<app-root><missing-page></missing-page></app-root>`;
  /**
   * The fixture as a build left it that rendered no home page, on a host that renders one.
   *
   * @param {Partial<{ body: string, headers: Record<string, string>, status: number }>} [changed]
   * @param {{ refreshed?: boolean, rendered?: boolean }} [options]
   */
  const rendering = (changed = {}, options = { rendered: true }) =>
    verify((host, artifact) => {
      const headers = { 'cache-control': 'private, no-store', 'content-security-policy': artifact.security.csp };
      host.set('*', { body: page, headers, status: 404, ...changed });
    }, options);

  const result = await rendering();
  assert.deepEqual(result.rendered, { '/__srl-verify/no-document': 404 });
  await assert.rejects(rendering({}, {}), /served bytes differ for \/__srl-verify\/no-document/u, 'a static host is held to the fallback');
  await assert.rejects(verify(() => {}, { rendered: true }), /is not a page of this build, because it holds no render/u);

  const csp = report().security.csp;
  const moved = { 'cache-control': 'private, no-store', 'content-security-policy': csp };
  assert.deepEqual((await rendering({ body: '', status: 302, headers: { ...moved, location: '/login?next=%2F' } })).rendered, {
    '/__srl-verify/no-document': 302,
  });

  /** @type {Array<[string, Parameters<typeof rendering>[0], RegExp]>} */
  const cases = [
    ['another build', { body: page.replace('{"imports":{}}', '{"imports":{"a":"/a.js"}}') }, /its scripts are not the build's/u],
    ['a page that failed', { status: 500 }, /no-document answered 500/u],
    ['a page a cache may keep', { headers: { ...moved, 'cache-control': 'private, no-cache' } }, /Cache-Control differs for the page/u],
    ['a page without the policy', { headers: { 'cache-control': 'private, no-store' } }, /served CSP for .*no-document differs/u],
    ['a redirect elsewhere', { status: 302, headers: { ...moved, location: '//evil.example/' } }, /leads to \/\/evil\.example/u],
    ['a redirect to nowhere', { status: 302 }, /leads to nowhere/u],
  ];
  for (const [name, changed, message] of cases) {
    await assert.rejects(rendering(changed), message, name);
  }
});
