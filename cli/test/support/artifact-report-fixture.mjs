/**
 * One shell report, stated rather than built, for every suite that reads one.
 *
 * The artifact report is the contract between the build and its consumers, so a
 * consumer's test starts from the same literal the contract's own test admits.
 * Without it each suite would run Vite over a real application to get one.
 */

import { FALLBACK, PUBLIC, REPORT_VERSION } from '../../delivery/artifact-report.mjs';

/** @import { ArtifactFile, RemoteArtifactReport, ShellArtifactReport } from '../../delivery/artifact-report.mjs' */

export const IMPORT_MAP_HASH = 'sha256-3q2+7w==';

/** @returns {ShellArtifactReport} */
export function shellReport() {
  return /** @type {ShellArtifactReport} */ ({
    version: REPORT_VERSION,
    experimental: true,
    root: '.',
    public: PUBLIC,
    app: 'example',
    release: { commit: 'a'.repeat(40), sourceDateEpoch: 0 },
    target: 'es2022',
    cache: {
      immutable: 'public, max-age=31536000, immutable',
      revalidate: 'private, no-cache',
      metadata: null,
    },
    entry: 'assets/entry-abcd1234.js',
    chunks: [
      {
        path: 'assets/entry-abcd1234.js',
        entry: true,
        dynamicEntry: false,
        facade: 'example/src/main.js',
        imports: ['assets/shared/core-abcd1234.js'],
        dynamicImports: [],
        modules: ['example/src/main.js'],
      },
      {
        path: 'assets/shared/core-abcd1234.js',
        entry: false,
        dynamicEntry: false,
        facade: null,
        imports: [],
        dynamicImports: [],
        modules: ['source/lib/core/index.js'],
      },
    ],
    chain: {
      depth: 2,
      path: ['assets/entry-abcd1234.js', 'assets/shared/core-abcd1234.js'],
    },
    shared: { '@core/': '/assets/shared/core-abcd1234.js' },
    remotes: [],
    security: {
      importMap: { source: '{"imports":{}}', sha256: IMPORT_MAP_HASH },
      pins: [{ path: '/assets/entry-abcd1234.js', integrity: `sha384-${'A'.repeat(64)}` }],
      csp: `script-src 'self' '${IMPORT_MAP_HASH}'`,
    },
    templates: {
      delivery: 'split',
      bundle: null,
      url: null,
      count: 1,
      bytes: 12,
      files: ['assets/templates/app-root-0123456789abcdef.html'],
    },
    documents: [FALLBACK, { path: `${PUBLIC}/index.html`, route: '/', fallback: false }],
    files: [FALLBACK.path, `${PUBLIC}/index.html`].map((path) => ({
      path,
      cache: 'revalidate',
      bytes: 10,
      gzip: 8,
      brotli: 7,
      sha256: 'b'.repeat(64),
    })),
    totals: { files: 2, bytes: 20, gzip: 16, brotli: 14 },
  });
}

/**
 * The same report with a document prerendered for `/login`.
 *
 * @returns {ShellArtifactReport}
 */
export function prerenderedReport() {
  const report = shellReport();
  const login = /** @type {ArtifactFile} */ ({
    path: `${PUBLIC}/login/index.html`,
    cache: 'revalidate',
    bytes: 10,
    gzip: 8,
    brotli: 7,
    sha256: 'c'.repeat(64),
  });
  return {
    ...report,
    documents: [...report.documents, { path: login.path, route: '/login', fallback: false }],
    files: [...report.files, login],
    totals: { files: 3, bytes: 30, gzip: 24, brotli: 21 },
  };
}

/**
 * A Remote's report, under the same rules.
 *
 * @returns {RemoteArtifactReport}
 */
export function remoteReport() {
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
