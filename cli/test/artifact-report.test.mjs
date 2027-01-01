import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  PUBLIC,
  REPORT,
  REPORT_VERSION,
  documentPath,
  entryChain,
  fallbackDocument,
  isRemoteReport,
  parseReport,
  publicUrl,
  readReport,
  writeReport,
} from '../delivery/artifact-report.mjs';
import { IMPORT_MAP_HASH, prerenderedReport, shellReport } from './support/artifact-report-fixture.mjs';

/** @import { RemoteArtifactReport, ShellArtifactReport } from '../delivery/artifact-report.mjs' */

/** @returns {RemoteArtifactReport} */
function remoteReport() {
  const base = '/remotes/billing/0000000000000000000000000000000000000000/';
  const url = `${base}assets/remote-entry-abcd1234.js`;
  const shell = shellReport();
  return /** @type {RemoteArtifactReport} */ ({
    version: REPORT_VERSION,
    kind: 'remote',
    experimental: true,
    root: '.',
    public: PUBLIC,
    base,
    app: 'example',
    name: 'billing',
    release: shell.release,
    target: shell.target,
    cache: shell.cache,
    entry: 'assets/remote-entry-abcd1234.js',
    chunks: [
      {
        path: 'assets/remote-entry-abcd1234.js',
        entry: true,
        dynamicEntry: false,
        facade: 'example/remotes/billing/main.js',
        imports: [],
        dynamicImports: [],
        modules: ['example/remotes/billing/main.js'],
      },
    ],
    chain: { depth: 1, path: ['assets/remote-entry-abcd1234.js'] },
    remote: {
      name: 'billing',
      url,
      integrity: `sha384-${'A'.repeat(64)}`,
      assets: [{ type: 'module', url, integrity: `sha384-${'A'.repeat(64)}` }],
      shared: ['@core/'],
      locales: [`${base}i18n/{locale}.json`],
      templateFiles: [`${base}assets/templates/ui-card-abcd1234abcd1234.html`],
    },
    templates: shell.templates,
    files: shell.files,
    totals: shell.totals,
  });
}

/** @param {ShellArtifactReport | RemoteArtifactReport} report */
function serialize(report) {
  return JSON.stringify(report);
}

void test('a well-formed report survives a round trip through the module', () => {
  const parsed = parseReport(serialize(shellReport()), 'shell');
  assert.equal(parsed.app, 'example');
  assert.equal(isRemoteReport(parsed), false);
  assert.deepEqual(parsed, shellReport());

  const remote = parseReport(serialize(remoteReport()), 'remote');
  assert.equal(isRemoteReport(remote), true);
  assert.equal(remote.kind, 'remote');
});

void test('a shell and a Remote report are told apart by kind alone', () => {
  const shell = parseReport(serialize(shellReport()), 'shell');
  assert.ok(!isRemoteReport(shell));
  assert.equal(shell.security.csp.includes(IMPORT_MAP_HASH), true);

  const remote = parseReport(serialize(remoteReport()), 'remote');
  assert.ok(isRemoteReport(remote));
  assert.equal(remote.remote.name, remote.name);
});

void test('a report the module cannot name is refused, and says which field', () => {
  /** @type {Array<[string, (report: Record<string, unknown>) => void, RegExp]>} */
  const cases = [
    ['version', (report) => delete report.version, /unsupported report version undefined/u],
    ['app', (report) => (report.app = 'Example'), /app must be a package-safe name/u],
    ['public', (report) => (report.public = 'www'), /browser root must be/u],
    [
      'release',
      (report) => (report.release = { commit: 'nope', sourceDateEpoch: null }),
      /release\.commit must be null or a commit hash/u,
    ],
    [
      'cache',
      (report) => (report.cache = { immutable: 'a', revalidate: 'b', metadata: 'c' }),
      /cache\.metadata must be null/u,
    ],
    [
      'inventory digest',
      (report) => {
        const files = /** @type {Array<Record<string, unknown>>} */ (report.files);
        if (files[0] !== undefined) files[0].sha256 = 'short';
      },
      /carries no SHA-256 digest/u,
    ],
    [
      'inventory cache class',
      (report) => {
        const files = /** @type {Array<Record<string, unknown>>} */ (report.files);
        if (files[0] !== undefined) files[0].cache = 'forever';
      },
      /unsupported cache class/u,
    ],
    [
      'the report listing itself',
      (report) => {
        const files = /** @type {Array<Record<string, unknown>>} */ (report.files);
        if (files[0] !== undefined) files[0].path = REPORT;
      },
      /may not list artifact\.json itself/u,
    ],
    [
      'template count',
      (report) => {
        const templates = /** @type {Record<string, unknown>} */ (report.templates);
        templates.count = 3;
      },
      /templates\.count differs/u,
    ],
    [
      'split delivery naming a bundle',
      (report) => {
        const templates = /** @type {Record<string, unknown>} */ (report.templates);
        templates.bundle = 'assets/templates-0123456789abcdef.json';
      },
      /split template delivery names no bundle/u,
    ],
    ['kind', (report) => (report.kind = 'shell'), /unsupported report kind/u],
    [
      'a chain depth the chunk graph does not produce',
      (report) => {
        const chain = /** @type {Record<string, unknown>} */ (report.chain);
        chain.depth = 1;
      },
      /chain\.depth is 1; the reported chunk graph is 2 deep/u,
    ],
    [
      'a chain path that is not a path',
      (report) => {
        const chain = /** @type {Record<string, unknown>} */ (report.chain);
        chain.path = ['assets/shared/core-abcd1234.js', 'assets/entry-abcd1234.js'];
      },
      /chain\.path is not the chain the reported chunk graph produces/u,
    ],
    [
      'an entry that is not one of the chunks',
      (report) => (report.entry = 'assets/entry-00000000.js'),
      /is not one of the chunks the report carries/u,
    ],
  ];

  for (const [label, corrupt, expected] of cases) {
    const report = /** @type {Record<string, unknown>} */ (
      /** @type {unknown} */ (JSON.parse(serialize(shellReport())))
    );
    corrupt(report);
    assert.throws(() => parseReport(JSON.stringify(report), 'shell'), expected, label);
  }
});

void test('a report of another version says which one it is and what to do', () => {
  // What 1.2 wrote for a shell, which had no list of documents.
  const { documents: _documents, ...shell } = shellReport();
  const remote = remoteReport();
  const older =
    /report version 1 is too old\. srl 1\.3 and later need version 2, so build this (artifact|Remote) again with the @srljs\/cli you run now\.$/u;
  const newer =
    /report version 3 is newer than version 2, which this @srljs\/cli reads\. Upgrade @srljs\/cli, or build this (artifact|Remote) again\.$/u;

  /** @type {Array<[object, string, RegExp, string]>} */
  const cases = [
    [{ ...shell, version: 1 }, 'dist/web/artifact.json', older, 'artifact'],
    [{ ...remote, version: 1 }, 'dist/billing/artifact.json', older, 'Remote'],
    [{ ...shellReport(), version: 3 }, 'dist/web/artifact.json', newer, 'artifact'],
    [{ ...remote, version: 3 }, 'dist/billing/artifact.json', newer, 'Remote'],
  ];
  for (const [report, where, expected, subject] of cases) {
    assert.throws(
      () => parseReport(JSON.stringify(report), where),
      (error) =>
        error instanceof Error &&
        error.message.startsWith(`artifact-report: ${where}: `) &&
        expected.exec(error.message)?.[1] === subject,
      `${subject} ${where}`,
    );
  }
});

void test("a release's report is told apart from an old artifact's", () => {
  // release.json counts its own versions, and building again can't change its number.
  const release = { version: 1, kind: 'remote', name: 'billing', public: { directory: PUBLIC }, files: [] };
  assert.throws(
    () => parseReport(JSON.stringify(release), 'release/release.json'),
    /release\/release\.json: this is a release's report, not an artifact's\.$/u,
  );
});

void test('a report names its documents, and a document sits where its route is served', () => {
  const report = parseReport(serialize(prerenderedReport()), 'prerendered');
  assert.ok(!isRemoteReport(report));
  assert.equal(fallbackDocument(report).path, `${PUBLIC}/index.csr.html`);
  assert.deepEqual(
    report.documents.map((document) => publicUrl(document.path)),
    ['/index.csr.html', '/index.html', '/login/index.html'],
  );
  assert.equal(documentPath('/login'), `${PUBLIC}/login/index.html`);
});

void test('a document list the hosts could not serve is refused', () => {
  /** @type {Array<[string, (documents: Array<Record<string, unknown>>) => void, RegExp]>} */
  const cases = [
    ['no fallback', (documents) => documents.shift(), /exactly one document is the fallback; saw 0/u],
    ['two fallbacks', (documents) => documents.push({ ...documents[0] }), /exactly one document is the fallback; saw 2/u],
    ['a fallback that answers a route', (documents) => (documents[1] = { ...documents[1], fallback: true }), /the fallback must be public\/index\.csr\.html, with no route/u],
    ['a home page nobody answers', (documents) => documents.splice(1, 1), /no document answers \/\./u],
    ['a path its route does not name', (documents) => (documents[2] = { ...documents[2], route: '/signin' }), /the document for \/signin must be public\/signin\/index\.html/u],
    ['a duplicate route', (documents) => documents.push({ ...documents[2] }), /two documents answer \/login/u],
    ['a route with a trailing slash', (documents) => (documents[2] = { ...documents[2], route: '/login/' }), /is not a plain path/u],
    ['a route that climbs', (documents) => (documents[2] = { ...documents[2], route: '/..' }), /is not a plain path/u],
    ['a route under /assets/', (documents) => (documents[2] = { ...documents[2], route: '/assets' }), /outside \/assets\//u],
    ['a document the inventory lacks', (documents) => (documents[2] = { path: `${PUBLIC}/about/index.html`, route: '/about', fallback: false }), /is not a revalidated file in the inventory/u],
  ];
  for (const [name, mutate, message] of cases) {
    const report = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (prerenderedReport()));
    mutate(/** @type {Array<Record<string, unknown>>} */ (report.documents));
    assert.throws(() => parseReport(JSON.stringify(report), name), message, name);
  }

  const missing = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (shellReport()));
  delete missing.documents;
  assert.throws(() => parseReport(JSON.stringify(missing), 'missing'), /documents must be an array/u);
});

void test('a CSP that does not admit its own import map is refused', () => {
  const report = shellReport();
  const broken = {
    ...report,
    security: { ...report.security, csp: "script-src 'self'" },
  };
  assert.throws(
    () => parseReport(JSON.stringify(broken), 'shell'),
    /CSP does not admit the reported import map/u,
  );

  const quoted = {
    ...report,
    security: { ...report.security, csp: `script-src "self" '${IMPORT_MAP_HASH}'` },
  };
  assert.throws(
    () => parseReport(JSON.stringify(quoted), 'shell'),
    /CSP carries a character a header cannot/u,
  );
});

void test('an import map that could end its script element is refused', () => {
  // The source is the element's text in index.html, so `</script>` in it would be
  // markup the report doesn't describe. ADR-0132.
  const report = shellReport();
  for (const source of ['{"imports":{"x":"/a</script>"}}', '{"a":"&amp;"}', '{"a":"\u2028"}']) {
    const unsafe = {
      ...report,
      security: { ...report.security, importMap: { ...report.security.importMap, source } },
    };
    assert.throws(
      () => parseReport(JSON.stringify(unsafe), 'shell'),
      /import map source is not HTML-safe JSON/u,
    );
  }
});

void test("a Remote whose descriptor names another Remote is refused", () => {
  const report = remoteReport();
  const mismatched = { ...report, remote: { ...report.remote, name: 'analytics' } };
  assert.throws(
    () => parseReport(JSON.stringify(mismatched), 'remote'),
    /transport descriptor names another Remote/u,
  );

  const relative = { ...report, base: 'remotes/billing/0/' };
  assert.throws(
    () => parseReport(JSON.stringify(relative), 'remote'),
    /publication base must be an absolute directory URL/u,
  );
});

void test('bytes that are not JSON are refused as such, with the cause attached', () => {
  assert.throws(
    () => parseReport('{', 'dist/example/artifact.json'),
    (error) =>
      error instanceof Error &&
      /dist\/example\/artifact\.json: cannot parse/u.test(error.message) &&
      error.cause instanceof SyntaxError,
  );
});

void test('a written report is admitted first, and reads back identical', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-report-'));
  try {
    const written = await writeReport(temporary, shellReport());
    assert.ok(Object.isFrozen(written), 'a written report is handed back frozen');
    assert.ok(Object.isFrozen(written.security), 'and frozen all the way down');

    const source = await readFile(join(temporary, REPORT), 'utf8');
    assert.equal(source.endsWith('}\n'), true, 'the file is one JSON document and a newline');

    const { report, bytes, path } = await readReport(temporary);
    assert.equal(path, join(temporary, REPORT));
    assert.equal(bytes.toString('utf8'), source);
    assert.deepEqual(report, shellReport());

    const broken = { ...shellReport(), totals: { files: -1, bytes: 0, gzip: 0, brotli: 0 } };
    await assert.rejects(
      writeReport(temporary, broken),
      /totals\.files must be a non-negative integer/u,
    );
    assert.equal(
      await readFile(join(temporary, REPORT), 'utf8'),
      source,
      'a refused report never reached disk',
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('a report that is not there is a filesystem error, not a contract one', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-report-missing-'));
  try {
    await assert.rejects(readReport(temporary), { code: 'ENOENT' });
    await writeFile(join(temporary, REPORT), 'not json');
    await assert.rejects(readReport(temporary), /cannot parse/u);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('the entry chain is how far a browser walks, not how far it could walk', () => {
  // Two routes to `a.js`, one hop from the entry and a longer way round through
  // `b.js`. A browser discovers it on the first, so everything behind it is one
  // level shallower than a longest-path walk would report.
  /** @param {string} path @param {string[]} imports */
  const chunk = (path, imports) => ({
    path,
    entry: path === 'entry.js',
    dynamicEntry: false,
    facade: null,
    imports,
    dynamicImports: [],
    modules: [],
  });
  const chunks = [
    chunk('entry.js', ['a.js', 'b.js']),
    chunk('a.js', ['late.js']),
    chunk('b.js', ['a.js']),
    chunk('late.js', ['leaf.js']),
    chunk('leaf.js', []),
  ];

  assert.deepEqual(entryChain('entry.js', chunks), {
    depth: 4,
    path: ['entry.js', 'a.js', 'late.js', 'leaf.js'],
  });
});

void test('a circular chunk graph has a depth rather than an infinite loop', () => {
  /** @param {string} path @param {string[]} imports */
  const chunk = (path, imports) => ({
    path,
    entry: false,
    dynamicEntry: false,
    facade: null,
    imports,
    dynamicImports: [],
    modules: [],
  });

  assert.deepEqual(
    entryChain('entry.js', [
      chunk('entry.js', ['a.js']),
      chunk('a.js', ['b.js']),
      chunk('b.js', ['a.js', 'entry.js']),
    ]),
    { depth: 3, path: ['entry.js', 'a.js', 'b.js'] },
  );
});

void test('a route chunk is not part of the startup chain', () => {
  /** @param {string} path @param {string[]} imports @param {string[]} dynamicImports */
  const chunk = (path, imports, dynamicImports) => ({
    path,
    entry: false,
    dynamicEntry: false,
    facade: null,
    imports,
    dynamicImports,
    modules: [],
  });

  // Which route a visitor lands on is not a build fact, so the depth of the whole
  // application is not the depth of its start.
  assert.deepEqual(
    entryChain('entry.js', [
      chunk('entry.js', [], ['route.js']),
      chunk('route.js', ['deep.js'], []),
      chunk('deep.js', [], []),
    ]),
    { depth: 1, path: ['entry.js'] },
  );
});
