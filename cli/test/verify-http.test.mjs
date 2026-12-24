/**
 * What `verifyHttpArtifact` asks of a live origin, against a host stated in a few
 * lines.
 *
 * The report is the shared fixture with real digests, and the host is a `fetch` that
 * answers from a table. A case changes one answer and asserts the verifier names it.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { writeReport } from '../delivery/artifact-report.mjs';
import { verifyHttpArtifact } from '../delivery/verify-http.mjs';
import { prerenderedReport } from './support/artifact-report-fixture.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */

const BODIES = {
  'public/index.csr.html': '<!doctype html><app-root></app-root>\n',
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
 */
async function verify(change = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'srl-verify-http-'));
  try {
    const artifact = report();
    await writeReport(root, artifact);
    const host = correctHost(artifact);
    change(host, artifact);
    return await verifyHttpArtifact({
      artifactRoot: root,
      origin: 'https://example.test/',
      fetch: fetchFrom(host),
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
