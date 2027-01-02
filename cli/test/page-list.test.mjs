import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';

import { buildArtifact } from '../delivery/build.mjs';
import { askPages, holdRoutes } from '../delivery/page-list.mjs';
import { prerenderStage } from '../delivery/prerender.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';

/** @import { RouteDef } from '@srljs/core/lib/core/navigation/types.js' */

/**
 * Which pages an application has, and what a build does with them.
 * ADR-0167.
 */

const RELEASE = { commit: '0000000000000000000000000000000000000000', sourceDateEpoch: 0 };

/* ── What a route may say ──────────────────────────────────────────────── */

let hooks = 0;

/**
 * The lists of a route table, asked as a renderer's page asks them.
 *
 * @param {readonly RouteDef[]} routes
 * @param {number} [timeout]
 */
async function listsOf(routes, timeout = 200) {
  hooks += 1;
  const hook = `test.pages.${String(hooks)}`;
  holdRoutes(hook);
  /** @type {Record<symbol, (routes: readonly RouteDef[]) => void>} */ (/** @type {unknown} */ (globalThis))[
    Symbol.for(hook)
  ]?.(routes);
  return (await askPages({ hook, clockRead: 'test.clock', timeout })).lists;
}

/** @param {readonly RouteDef[]} routes @returns {Promise<Record<string, readonly string[] | string>>} */
async function answersOf(routes) {
  return Object.fromEntries(
    (await listsOf(routes)).map(({ pattern, pages, error }) => [pattern, error ?? pages.map(({ route }) => route)]),
  );
}

void test('a route says which pages it has, and one that says nothing is on no list', async () => {
  assert.deepEqual(
    await answersOf([
      { path: '', pages: true },
      { path: '/login' },
      { path: '/about/', pages: true },
      { path: 'privacy', pages: () => Promise.resolve(false) },
      { path: 'posts/:slug', pages: () => [{ slug: 'hello' }, { slug: 7 }] },
      { path: 'langs/:lang', pages: [{ lang: 'en' }, { lang: 'it' }] },
      { path: 'files/*', pages: [{ rest: '' }, { rest: 'a/b' }] },
      { path: 'tags/:tag', pages: [{ tag: 'a b/ü' }] },
      { path: '*' },
    ]),
    {
      '/': ['/'],
      '/about': ['/about'],
      '/privacy': [],
      '/posts/:slug': ['/posts/hello', '/posts/7'],
      '/langs/:lang': ['/langs/en', '/langs/it'],
      '/files/*': ['/files', '/files/a/b'],
      '/tags/:tag': ['/tags/a%20b%2F%C3%BC'],
    },
  );
});

void test('a child is asked once for each page of its parent, and its siblings share the answer', async () => {
  /** @type {string[]} */
  const asked = [];
  /** @type {RouteDef[]} */
  const routes = [
    {
      path: ':lang',
      pages: () => {
        asked.push('languages');
        return [{ lang: 'en' }, { lang: 'it' }];
      },
      children: [
        { path: '', pages: true },
        {
          path: 'docs/:version',
          pages: ({ params }) => {
            asked.push(`versions of ${String(params.lang)}`);
            return params.lang === 'en' ? [{ version: 1 }, { version: 2 }] : [{ version: 1 }];
          },
          children: [
            {
              path: ':page',
              pages: ({ params }) => {
                asked.push(`pages of ${JSON.stringify(params)}`);
                return [{ page: 'intro', ignored: 'x' }];
              },
            },
          ],
        },
      ],
    },
    // A leaf may give its parents' params too.
    { path: 'shop/:shop', children: [{ path: ':item', pages: [{ shop: 'rome', item: 'cup' }] }] },
  ];
  const lists = await listsOf(routes);
  assert.deepEqual(
    lists.map(({ pattern, pages }) => [pattern, pages.map(({ route }) => route)]),
    [
      ['/:lang', ['/en', '/it']],
      ['/:lang/docs/:version/:page', ['/en/docs/1/intro', '/en/docs/2/intro', '/it/docs/1/intro']],
      ['/shop/:shop/:item', ['/shop/rome/cup']],
    ],
  );
  assert.deepEqual(lists[1]?.pages[0]?.params, { lang: 'en', version: '1', page: 'intro' });
  assert.deepEqual(asked, [
    'languages',
    'versions of en',
    'versions of it',
    'pages of {"lang":"en","version":"1"}',
    'pages of {"lang":"en","version":"2"}',
    'pages of {"lang":"it","version":"1"}',
  ]);
});

void test('a list that fails says why, and stops no other', async () => {
  /** @type {AbortSignal | undefined} */
  let signal;
  const answers = await answersOf([
    { path: 'good', pages: true },
    {
      path: 'thrown/:id',
      pages: () => {
        throw new Error('the API answered 502');
      },
    },
    {
      path: 'slow/:id',
      pages: (context) => {
        ({ signal } = context);
        return new Promise(() => {});
      },
    },
    { path: 'empty/:id', pages: () => [] },
    { path: 'unnamed/:id', pages: true },
    { path: 'misnamed/:id', pages: [{ slug: 'x' }] },
    { path: 'blank/:id', pages: [{ id: '' }] },
    { path: 'odd/:id', pages: /** @type {() => any} */ (() => ['x']) },
    { path: 'nothing/:id', pages: /** @type {() => any} */ (() => undefined) },
    { path: 'moved', redirect: '/good', pages: true },
    { path: 'parent', pages: true, children: [{ path: '' }] },
  ]);
  const gave = 'its `pages` gave something else than an array of params, true or false';
  assert.deepEqual(answers, {
    '/good': ['/good'],
    '/thrown/:id': 'the API answered 502',
    '/slow/:id': 'it gave no answer within 200 ms',
    '/empty/:id': 'it listed no page. An empty list can be a fault, so a route without pages says false',
    '/unnamed/:id': 'one of its pages has no `id`',
    '/misnamed/:id': 'one of its pages has no `id`',
    '/blank/:id': 'one of its pages has no `id`',
    '/odd/:id': gave,
    '/nothing/:id': gave,
    '/moved': 'it redirects, so it has no page',
    '/parent': 'none of its children has `pages`, and a parent is no page',
  });
  assert.equal(signal?.aborted, true, 'a list nobody waits for any more is told so');
});

/* ── What the toolchain does with them ─────────────────────────────────── */

/** What the fixture's API answers, by path. A number is a status. @type {Record<string, unknown>} */
let answers = {};
/** Every path the API was asked for. @type {string[]} */
let seen = [];

/** @type {import('node:http').Server} */
let server;
let upstream = parseUpstream('/api/=http://127.0.0.1:9');
let temporary = '';
let source = '';

const CONTENT = {
  '/api/texts/home': 'Home',
  '/api/texts/about': 'About',
  '/api/texts/login': 'Sign in',
  '/api/home': true,
  '/api/about': true,
  '/api/posts': [{ slug: 'hello' }, { slug: 'world' }],
  '/api/posts/hello': 'Hello',
  '/api/posts/world': 'World',
  '/api/docs/1': [{ page: 'intro' }],
  '/api/docs/1/index': 'Docs 1',
  '/api/docs/1/intro': 'Intro 1',
  '/api/docs/2': [{ page: 'intro' }],
  '/api/docs/2/index': 'Docs 2',
  '/api/docs/2/intro': 'Intro 2',
};

/** Every page the fixture lists while its API answers `CONTENT`, by pattern. */
const LISTED = [
  ['/', '/'],
  ['/about', '/about'],
  ['/posts/hello', '/posts/:slug'],
  ['/posts/world', '/posts/:slug'],
  ['/docs/1', '/docs/:version'],
  ['/docs/2', '/docs/:version'],
  ['/docs/1/intro', '/docs/:version/:page'],
  ['/docs/2/intro', '/docs/:version/:page'],
];

before(async () => {
  server = createServer((request, response) => {
    seen.push(request.url ?? '');
    const answer = answers[request.url ?? ''] ?? 404;
    if (typeof answer === 'number') response.writeHead(answer).end();
    else response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  upstream = parseUpstream(`/api/=http://127.0.0.1:${String(port)}`);

  // A build refuses modules under a test directory.
  source = await mkdtemp(join(REPO, '.artifact-pages-'));
  await cp(join(REPO, 'cli/test/fixtures/artifact-pages'), source, { recursive: true });
  temporary = await mkdtemp(join(tmpdir(), 'artifact-pages-'));
  answers = { ...CONTENT };
});

beforeEach(() => {
  answers = { ...CONTENT };
  seen = [];
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(source, { recursive: true, force: true });
  await rm(temporary, { recursive: true, force: true });
});

/** @param {readonly string[]} named @param {Parameters<typeof prerenderStage>[1]} options */
async function build(named, options) {
  return buildArtifact({
    app: { name: 'artifact-pages', dir: source },
    outDir: join(await mkdtemp(join(temporary, 'build-')), 'web'),
    release: RELEASE,
    documents: prerenderStage(named, { pages: true, upstreams: [upstream], ...options }),
  });
}

for (const renderer of /** @type {const} */ (['chrome', 'node'])) {
  void test(`a build in ${renderer} writes every page on the list, beside the routes it is given`, async () => {
    const { documents, root } = await build(['/login', '/about'], { renderer });
    assert.deepEqual(
      documents.map((document) => [document.route, document.fallback ? null : (document.listedBy ?? null)]),
      [
        [null, null],
        ['/login', null],
        ['/about', '/about'],
        ...LISTED.filter(([route]) => route !== '/about'),
      ],
    );
    const read = (/** @type {string} */ path) => readFile(join(String(root), 'public', path, 'index.html'), 'utf8');
    assert.match(await read('posts/hello'), /<h1>(?:<!--[^>]*-->)?Hello<\/h1>/u);
    assert.match(await read('docs/2/intro'), /<h1>(?:<!--[^>]*-->)?Intro 2<\/h1>/u);
  });

  void test(`a build in ${renderer} fails on a list that fails, and names each one`, async () => {
    answers['/api/posts'] = 502;
    answers['/api/docs/2'] = [];
    await assert.rejects(build([], { renderer }), {
      message:
        'artifact:artifact-pages:documents: ' +
        'pages: /posts/:slug: its list failed, because /api/posts answered 502.\n' +
        'pages: /docs/:version/:page: its list failed, because it listed no page. ' +
        'An empty list can be a fault, so a route without pages says false.',
    });
    assert.ok(!seen.includes('/api/texts/home'), 'no page rendered');
  });
}

void test('an application whose routes list nothing says so', async () => {
  const dir = await mkdtemp(join(REPO, '.artifact-pages-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-routes'), dir, { recursive: true });
    await assert.rejects(
      buildArtifact({
        app: { name: 'artifact-routes', dir },
        outDir: join(temporary, 'unlisted'),
        release: RELEASE,
        documents: prerenderStage([], { pages: true, renderer: 'node' }),
      }),
      /pages: no route of the application has `pages`, so it lists none\./u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

