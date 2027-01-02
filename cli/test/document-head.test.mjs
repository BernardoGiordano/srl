import assert from 'node:assert/strict';
import test from 'node:test';

import { entryHints, routeHints, withEntryHints, withRouteHead } from '../delivery/document-head.mjs';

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
 * A shell whose entry statically needs two chunks, one of them transitively, and
 * dynamically imports a root module that brings a third. The same shape every
 * application built by this toolchain has.
 */
function facts() {
  return {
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
        imports: ['assets/reactive-BBBBBBBB.js', 'assets/signal-EEEEEEEE.js'],
        dynamicImports: ['assets/shell-layout-FFFFFFFF.js'],
      }),
      chunk('assets/signal-EEEEEEEE.js'),
      chunk('assets/shell-layout-FFFFFFFF.js', { dynamicEntry: true }),
    ],
    security: {
      importMap: { source: '{}', sha256: 'sha256-AA==' },
      pins: [
        { path: '/assets/entry-AAAAAAAA.js', integrity: 'sha384-entry' },
        { path: '/assets/reactive-BBBBBBBB.js', integrity: 'sha384-reactive' },
        { path: '/assets/inject-DDDDDDDD.js', integrity: 'sha384-inject' },
        { path: '/assets/app-root-CCCCCCCC.js', integrity: 'sha384-root' },
        { path: '/assets/signal-EEEEEEEE.js', integrity: 'sha384-signal' },
      ],
      csp: '',
    },
  };
}

void test('the document names the entry closure, then the root module', () => {
  const hints = entryHints(facts());

  assert.deepEqual(hints, [
    { rel: 'preload', href: '/app.manifest.json', as: 'fetch' },
    { rel: 'modulepreload', href: '/assets/inject-DDDDDDDD.js', integrity: 'sha384-inject' },
    { rel: 'modulepreload', href: '/assets/reactive-BBBBBBBB.js', integrity: 'sha384-reactive' },
    { rel: 'modulepreload', href: '/assets/app-root-CCCCCCCC.js', integrity: 'sha384-root' },
    { rel: 'modulepreload', href: '/assets/signal-EEEEEEEE.js', integrity: 'sha384-signal' },
  ]);
});

void test('a route chunk behind the root module is not named', () => {
  const hrefs = entryHints(facts()).map((hint) => hint.href);
  assert.ok(!hrefs.includes('/assets/shell-layout-FFFFFFFF.js'));
});

void test('the entry chunk is not preloaded beside its own script tag', () => {
  const hrefs = entryHints(facts()).map((hint) => hint.href);
  assert.ok(!hrefs.includes('/assets/entry-AAAAAAAA.js'));
});

void test('a chunk is named once however many importers reach it', () => {
  const hrefs = entryHints(facts()).map((hint) => hint.href);
  assert.equal(hrefs.filter((href) => href === '/assets/reactive-BBBBBBBB.js').length, 1);
});

void test('a report that names an entry it does not carry is refused', () => {
  const broken = { ...facts(), entry: 'assets/missing-00000000.js' };
  assert.throws(() => entryHints(broken), /not one of its chunks/u);
});

void test('every hint carries the digest the import map pins, and CORS mode', () => {
  const html = withEntryHints(
    '<!DOCTYPE html><html><head><script type="importmap">{}</script>' +
      '<script type="module" crossorigin src="/assets/entry-AAAAAAAA.js"></script>' +
      '</head><body><app-root></app-root></body></html>',
    facts(),
  );

  assert.match(
    html,
    /<link rel="modulepreload" href="\/assets\/app-root-CCCCCCCC.js" crossorigin="" integrity="sha384-root">/u,
  );
  assert.match(html, /<link rel="preload" href="\/app.manifest.json" as="fetch" crossorigin="">/u);
  assert.equal((html.match(/rel="modulepreload"/gu) ?? []).length, 4);
});

void test('the hints sit after the import map and before the module that needs them', () => {
  const html = withEntryHints(
    '<!DOCTYPE html><html><head><script type="importmap">{}</script>' +
      '<script type="module" crossorigin src="/assets/entry-AAAAAAAA.js"></script>' +
      '</head><body></body></html>',
    facts(),
  );

  const map = html.indexOf('type="importmap"');
  const first = html.indexOf('rel="preload"');
  const last = html.lastIndexOf('rel="modulepreload"');
  const entry = html.indexOf('type="module"');
  assert.ok(map < first, 'an import map must precede every module load the document starts');
  assert.ok(last < entry, 'a hint after the script it is for starts its transfer too late');
});

void test('a document with no module entry is refused rather than silently unhinted', () => {
  assert.throws(
    () => withEntryHints('<!DOCTYPE html><html><head></head><body></body></html>', facts()),
    /no module entry/u,
  );
});

/** A route that loaded its own chunk, a template, the locale bundle and two API reads. */
function routeFacts() {
  const { security, ...rest } = facts();
  return {
    ...rest,
    security: {
      ...security,
      pins: [
        ...security.pins,
        { path: '/assets/shell-layout-FFFFFFFF.js', integrity: 'sha384-shell' },
        { path: '/assets/templates/shell-layout-11111111.html', integrity: 'sha384-markup' },
        { path: '/assets/i18n/en-22222222.json', integrity: 'sha384-en' },
        { path: '/assets/app-33333333.css', integrity: 'sha384-css' },
      ],
    },
  };
}

/** @type {import('../delivery/document-head.mjs').RouteRead[]} */
const READS = [
  { href: '/assets/entry-AAAAAAAA.js', as: 'script', vary: null },
  { href: '/app.manifest.json', as: 'fetch', vary: null },
  { href: '/assets/i18n/en-22222222.json', as: 'fetch', vary: null },
  { href: '/assets/app-root-CCCCCCCC.js', as: 'script', vary: null },
  { href: '/assets/shell-layout-FFFFFFFF.js', as: 'script', vary: null },
  { href: '/api/posts?tag=a&lt=3', as: 'fetch', vary: 'Cookie' },
  { href: '/assets/templates/shell-layout-11111111.html', as: 'fetch', vary: null },
  { href: '/api/posts?tag=a&lt=3', as: 'fetch', vary: 'Cookie' },
  { href: '/analytics.js', as: 'script', vary: null },
  { href: '/build.json', as: 'fetch', vary: null },
];

const FALLBACK = withEntryHints(
  '<!DOCTYPE html><html><head><link rel="stylesheet" href="https://fonts.test/a.css">' +
    '<link rel="stylesheet" crossorigin href="/assets/app-33333333.css" integrity="sha384-css">' +
    '<link rel="preload" href="/hero.webp" as="image"><script type="importmap">{}</script>' +
    '<script type="module" crossorigin src="/assets/entry-AAAAAAAA.js"></script>' +
    '</head><body><app-root></app-root></body></html>',
  facts(),
);

void test('a route adds what it read to the hints every start needs', () => {
  const hints = routeHints(routeFacts(), READS);

  assert.deepEqual(hints.slice(0, 5), entryHints(routeFacts()));
  assert.deepEqual(hints.slice(5), [
    { rel: 'modulepreload', href: '/assets/shell-layout-FFFFFFFF.js', integrity: 'sha384-shell' },
    { rel: 'preload', href: '/api/posts?tag=a&lt=3', as: 'fetch' },
    { rel: 'preload', href: '/assets/i18n/en-22222222.json', as: 'fetch' },
    { rel: 'preload', href: '/assets/templates/shell-layout-11111111.html', as: 'fetch' },
  ]);
  assert.deepEqual(routeHints(routeFacts(), [...READS].reverse()), hints, 'the order of the requests is lost');
});

/** The facts of a build whose entry chunk holds the library, which asks for the rules. */
function carriedFacts() {
  const { chunks, security, ...rest } = facts();
  const rules = 'assets/carried-55555555.js';
  return {
    ...rest,
    chunks: [
      ...chunks.map((one) => (one.entry ? { ...one, dynamicImports: [...one.dynamicImports, rules] } : one)),
      chunk(rules, { dynamicEntry: true, facade: 'node_modules/@srljs/core/lib/core/elements/carried.js' }),
    ],
    security: { ...security, pins: [...security.pins, { path: `/${rules}`, integrity: 'sha384-rules' }] },
  };
}

void test('only a rendered document names the rules for one, ahead of everything it starts', () => {
  assert.deepEqual(entryHints(carriedFacts()), entryHints(facts()), 'no other page has a use for them');

  const html = withRouteHead(FALLBACK, carriedFacts(), { reads: [], stylesheets: new Map() });
  const script =
    '<script type="module" crossorigin="" src="/assets/carried-55555555.js" integrity="sha384-rules"></script>';
  assert.equal(html.split('/assets/carried-55555555.js').length, 2, 'the script is the only mention');
  assert.ok(html.indexOf('importmap') < html.indexOf(script));
  assert.ok(html.indexOf(script) < html.indexOf('rel="modulepreload"'));
  assert.ok(html.indexOf(script) < html.indexOf('src="/assets/entry-AAAAAAAA.js"'), 'the entry runs after it');
});

void test("a route's document holds its stylesheet and asks for nothing at high priority", () => {
  const css = '@font-face{src:url(/assets/inter-44444444.woff2)}a::after{content:"</STYLE><b>&"}';
  const html = withRouteHead(FALLBACK, routeFacts(), {
    reads: READS,
    stylesheets: new Map([['/assets/app-33333333.css', css]]),
  });

  assert.ok(html.includes(`<style>${css.replace('</STYLE', '<\\/STYLE')}</style>`));
  assert.ok(!html.includes('href="/assets/app-33333333.css"'));
  assert.ok(html.includes('href="https://fonts.test/a.css"'), "another origin's stylesheet stays a link");
  assert.ok(html.indexOf('fonts.test') < html.indexOf('<style>'), 'the cascade keeps its order');
  assert.ok(html.includes('<link rel="preload" href="/hero.webp" as="image">'), "the author's hint stays");

  const hinted = [...html.matchAll(/<link rel="(?:modulepreload|preload)"[^>]*crossorigin[^>]*>/gu)];
  assert.equal(hinted.length, routeHints(routeFacts(), READS).length, 'each file is hinted once');
  assert.ok(hinted.every(([tag]) => tag.includes('fetchpriority="low"')));
  assert.ok(html.includes('href="/api/posts?tag=a&amp;lt=3"'));
  assert.ok(html.indexOf('importmap') < html.indexOf('rel="modulepreload"'));
  assert.ok(html.lastIndexOf('rel="modulepreload"') < html.indexOf('type="module"'));
  assert.ok(html.endsWith('<body><app-root></app-root></body></html>'));
});

void test("a route's document carries the title and <meta> tags the router wrote", () => {
  const fallback = withEntryHints(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Site</title>' +
      '<meta name="description" content="The site">' +
      '<link rel="stylesheet" crossorigin href="/assets/app-33333333.css" integrity="sha384-css">' +
      '<script type="importmap">{}</script>' +
      '<script type="module" crossorigin src="/assets/entry-AAAAAAAA.js"></script>' +
      '</head><body><svg><title>Icon</title></svg><app-root></app-root></body></html>',
    facts(),
  );
  const html = withRouteHead(fallback, routeFacts(), {
    reads: [],
    stylesheets: new Map([['/assets/app-33333333.css', 'a{}']]),
    head: [
      { name: 'title', attrs: [{ name: 'data-srl-head', value: 'Site' }], text: 'Fish & <Chips> — Site' },
      {
        name: 'meta',
        attrs: [
          { name: 'name', value: 'description' },
          { name: 'content', value: 'Chips "with" fish' },
          { name: 'data-srl-head', value: 'The site' },
        ],
        text: null,
      },
      {
        name: 'meta',
        attrs: [
          { name: 'property', value: 'og:title' },
          { name: 'content', value: 'Fish' },
          { name: 'data-srl-head', value: '' },
        ],
        text: null,
      },
    ],
  });
  const head = html.slice(0, html.indexOf('<body>'));

  assert.ok(
    head.includes(
      '<title data-srl-head="Site">Fish &amp; &lt;Chips&gt; — Site</title>' +
        '<meta name="description" content="Chips &quot;with&quot; fish" data-srl-head="The site">' +
        '<meta property="og:title" content="Fish" data-srl-head=""><style>a{}</style>',
    ),
    'each tag takes its namesake\'s place, and a new one follows them',
  );
  assert.equal(head.match(/<title/gu)?.length, 1);
  assert.equal(head.match(/name="description"/gu)?.length, 1);
  assert.ok(html.includes('<svg><title>Icon</title></svg>'), "the body's own titles stay");
  assert.ok(
    withRouteHead(fallback, routeFacts(), { reads: [], stylesheets: new Map() }).includes('<title>Site</title>'),
    "a route that wrote nothing keeps the fallback's head",
  );
});

void test("the fallback's own hints keep the browser's priority", () => {
  assert.ok(!FALLBACK.includes('fetchpriority'));
});

void test('an API read is hinted only when its answer depends on the cookie alone', () => {
  /** @param {string | null} vary */
  const hinted = (vary) =>
    routeHints(facts(), [{ href: '/api/me', as: 'fetch', vary }]).some((hint) => hint.href === '/api/me');

  assert.ok(hinted('Cookie'));
  assert.ok(hinted('cookie\naccept-encoding, Origin'), 'a repeated header arrives joined by a newline');
  // A preload sends no header the page adds, and the browser would still give its
  // answer to the page's request.
  assert.ok(!hinted(null));
  assert.ok(!hinted('Accept-Encoding'));
  assert.ok(!hinted('Cookie, Authorization'));
  assert.ok(!hinted('Cookie, Accept'));
  assert.ok(!hinted('*'));
});
