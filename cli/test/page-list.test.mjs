import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { promisify } from 'node:util';

import { buildArtifact } from '../delivery/build.mjs';
import { listPages } from '../delivery/list-pages.mjs';
import { askPages, holdRoutes } from '../delivery/page-list.mjs';
import { prerenderStage } from '../delivery/prerender.mjs';
import { refreshDocuments } from '../delivery/refresh-documents.mjs';
import { verifyHttpArtifact } from '../delivery/verify-http.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { serveArtifact } from '../server/host.mjs';

/** @import { RouteDef } from '@srljs/core/lib/core/navigation/types.js' */
/** @import { RefreshedDocument } from '../delivery/refresh-documents.mjs' */

/**
 * Which pages an application has, and what a build, a refresh and a check do with them.
 * ADR-0167.
 */

const SRL = join(REPO, 'cli/bin/srl.mjs');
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
let artifactRoot = '';
/** The host's directory and the record, new for each test. */
let host = { servedDir: '', record: '' };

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
const ROUTES = LISTED.map(([route]) => String(route));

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
  artifactRoot = String((await build([], { renderer: 'node' })).root);
});

beforeEach(async () => {
  answers = { ...CONTENT };
  seen = [];
  const dir = await mkdtemp(join(temporary, 'host-'));
  host = { servedDir: join(dir, 'public'), record: join(dir, 'record.json') };
  await cp(join(artifactRoot, 'public'), host.servedDir, { recursive: true });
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

/** @param {Partial<Parameters<typeof refreshDocuments>[0]>} [options] */
function refresh(options) {
  return refreshDocuments({
    artifactRoot,
    ...host,
    pages: true,
    upstreams: [upstream],
    renderer: 'node',
    ...options,
  });
}

/**
 * What a refresh did, by route. A route it left alone is left out.
 *
 * @param {readonly RefreshedDocument[]} refreshed
 */
function changes(refreshed) {
  return Object.fromEntries(
    refreshed
      .filter(({ reason, error }) => reason !== null || error !== null)
      .map(({ route, rendered, withdrawn, reason, error }) => [
        route,
        error !== null ? `failed: ${error}` : `${withdrawn ? 'withdrawn' : rendered ? 'rendered' : 'kept'}: ${String(reason)}`,
      ]),
  );
}

/** @param {string} route @returns {Promise<string | null>} what the host's document for a route says */
async function served(route) {
  const html = await readFile(join(host.servedDir, route, 'index.html'), 'utf8').catch(() => null);
  return html === null ? null : (/<h1>(?:<!--[^>]*-->)?([^<]*)<\/h1>/u.exec(html)?.[1] ?? '');
}

/** @typedef {import('../delivery/render-record.mjs').RenderRecord & { list: import('../delivery/render-record.mjs').ListRecord }} ListedRecord */

/** @returns {Promise<ListedRecord>} */
async function recorded() {
  const record = /** @type {unknown} */ (JSON.parse(await readFile(host.record, 'utf8')));
  return /** @type {ListedRecord} */ (record);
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

  void test(`a refresh in ${renderer} adds, renders again, leaves alone and withdraws`, async () => {
    const first = await refresh({ renderer, concurrency: 4 });
    assert.deepEqual(
      first.map(({ route, rendered }) => [route, rendered]),
      ROUTES.map((route) => [route, true]),
      'the first refresh after a deploy renders every page',
    );

    answers['/api/posts'] = [{ slug: 'hello' }, { slug: 'new' }];
    answers['/api/posts/hello'] = 'Hello, edited';
    answers['/api/posts/new'] = 'New';
    delete answers['/api/posts/world'];
    assert.deepEqual(changes(await refresh({ renderer })), {
      '/posts/world': 'withdrawn: it left the list of /posts/:slug',
      '/posts/hello': 'rendered: /api/posts/hello changed',
      '/posts/new': 'rendered: the record has no render of it',
    });
    assert.deepEqual(
      [await served('/posts/hello'), await served('/posts/new'), await served('/posts/world')],
      ['Hello, edited', 'New', null],
    );
    assert.deepEqual((await readdir(join(host.servedDir, 'posts'))).toSorted(), ['hello', 'new']);
    const { list, documents } = await recorded();
    assert.ok(!('/posts/world' in documents) && !('/posts/world' in list.pages));

    // A page a refresh added is one a later refresh withdraws, with the directory it had.
    answers['/api/about'] = false;
    answers['/api/posts'] = [{ slug: 'hello' }];
    assert.deepEqual(changes(await refresh({ renderer })), {
      '/about': 'withdrawn: it left the list of /about',
      '/posts/new': 'withdrawn: it left the list of /posts/:slug',
    });
    await assert.rejects(readdir(join(host.servedDir, 'about')), { code: 'ENOENT' });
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

void test('a refresh where nothing changed asks each read once, and starts no page', async () => {
  await refresh();
  seen = [];
  assert.deepEqual(changes(await refresh({ renderer: 'chrome', timeout: 1 })), {});
  assert.deepEqual(
    seen.toSorted(),
    // `/api/docs/1` and the like are read by the list, and every other one by its page too.
    Object.keys(CONTENT).filter((path) => path !== '/api/texts/login').toSorted(),
  );

  // A list that read the clock can differ without an answer that does.
  const record = JSON.parse(await readFile(host.record, 'utf8'));
  record.list.asked.clock = true;
  await writeFile(host.record, JSON.stringify(record));
  seen = [];
  assert.deepEqual(changes(await refresh()), {});
  assert.ok(seen.filter((path) => path === '/api/posts').length > 1, 'the application was asked again');
  assert.equal(JSON.parse(await readFile(host.record, 'utf8')).list.asked.clock, false);
});

void test('a list that fails changes nothing for its route, and the others go on', async () => {
  await refresh();
  answers['/api/posts'] = 503;
  answers['/api/posts/hello'] = 'Hello, edited';
  answers['/api/about'] = false;
  answers['/api/docs/1/index'] = 'Docs 1, edited';
  const failed = await refresh();
  assert.deepEqual(changes(failed), {
    '/about': 'withdrawn: it left the list of /about',
    '/docs/1': 'rendered: /api/docs/1/index changed',
    '/posts/:slug': 'failed: its list failed, because /api/posts answered 503.',
  });
  assert.equal(failed.find(({ route }) => route === '/posts/:slug')?.file, null);
  assert.deepEqual([await served('/posts/hello'), await served('/posts/world')], ['Hello', 'World']);
  assert.ok('/posts/hello' in (await recorded()).documents);

  // The next refresh asks again, and still knows which pages the route had.
  answers['/api/posts'] = [{ slug: 'hello' }];
  assert.deepEqual(changes(await refresh()), {
    '/posts/world': 'withdrawn: it left the list of /posts/:slug',
    '/posts/hello': 'rendered: /api/posts/hello changed',
  });
});

void test('an empty list withdraws nothing, and false withdraws every page of its route', async () => {
  // The build listed these pages, and no refresh has run since.
  answers['/api/posts'] = [];
  const empty = changes(await refresh());
  assert.match(String(empty['/posts/:slug']), /^failed: its list failed, because it listed no page\./u);
  assert.equal(await served('/posts/hello'), 'Hello');

  answers['/api/posts'] = false;
  assert.deepEqual(
    Object.keys(changes(await refresh())),
    ['/posts/hello', '/posts/world'],
  );
  assert.deepEqual([await served('/posts/hello'), await served('/posts/world')], [null, null]);
  await assert.rejects(readdir(join(host.servedDir, 'posts')), { code: 'ENOENT' });
});

void test('an application that cannot start changes nothing', async () => {
  await refresh();
  const record = await readFile(host.record, 'utf8');
  const broken = await mkdtemp(join(temporary, 'broken-'));
  await cp(artifactRoot, broken, { recursive: true });
  const [root] = (await readdir(join(broken, 'public/assets'))).filter((file) => /^app-root-.*\.js$/u.test(file));
  await writeFile(join(broken, 'public/assets', String(root)), "throw new Error('a broken deploy');");
  answers['/api/posts'] = [{ slug: 'hello' }];
  await assert.rejects(
    refresh({ artifactRoot: broken }),
    /^Error: pages: the application could not say which pages it has, because .*a broken deploy\.$/u,
  );
  assert.equal(await served('/posts/world'), 'World');
  assert.equal(await readFile(host.record, 'utf8'), record);
});

void test('a refresh removes no document srl did not write', async () => {
  await refresh();
  const about = join(host.servedDir, 'about', 'index.html');
  await writeFile(about, '<!doctype html><h1>By hand</h1>');
  await writeFile(join(host.servedDir, 'posts', 'world', 'notes.txt'), 'kept');
  await mkdir(join(host.servedDir, 'press'));
  await writeFile(join(host.servedDir, 'press', 'index.html'), 'never on a list');
  answers['/api/about'] = false;
  answers['/api/posts'] = [{ slug: 'hello' }];
  assert.deepEqual(changes(await refresh()), {
    '/about': 'kept: it left the list of /about, and its document is not one srl wrote',
    '/posts/world': 'withdrawn: it left the list of /posts/:slug',
  });
  assert.equal(await served('/about'), 'By hand');
  assert.deepEqual(await readdir(join(host.servedDir, 'posts', 'world')), ['notes.txt']);
  assert.equal(await readFile(join(host.servedDir, 'press', 'index.html'), 'utf8'), 'never on a list');
});

void test('a route a refresh names is rendered and kept, whatever the list says', async () => {
  await refresh({ routes: ['/login', '/about'] });
  assert.equal(await served('/login'), 'Sign in');
  answers['/api/about'] = false;
  answers['/api/texts/about'] = 'About, edited';
  assert.deepEqual(changes(await refresh({ routes: ['/login', '/about'] })), {
    '/about': 'rendered: /api/texts/about changed',
  });
  // Without the list, a refresh withdraws nothing and the record keeps the list it had.
  const { list } = await recorded();
  answers['/api/posts'] = [{ slug: 'hello' }];
  assert.deepEqual(changes(await refresh({ pages: false, routes: ['/login'] })), {});
  assert.deepEqual((await recorded()).list, list);
  assert.equal(await served('/posts/world'), 'World');
});

void test('a page that cannot have a document fails alone, and one that answers 404 keeps its own', async () => {
  await refresh();
  answers['/api/posts'] = [{ slug: 'Hello World' }, { slug: 'hello' }, { slug: 'world' }, { slug: 'new' }];
  answers['/api/posts/new'] = 'New';
  delete answers['/api/posts/world'];
  const refreshed = await refresh();
  const { '/posts/Hello%20World': odd, ...rest } = changes(refreshed);
  assert.match(String(odd), /^failed: it is not a plain path\. /u);
  assert.deepEqual(rest, {
    '/posts/world': 'failed: it answered 404 (/api/posts/world answered 404), so it has no document of its own.',
    '/posts/new': 'rendered: the record has no render of it',
  });
  assert.equal(refreshed.find(({ route }) => route === '/posts/world')?.status, 404);
  assert.equal(await served('/posts/world'), 'World', 'the list still names it, so the two disagree');
  await assert.rejects(build([], { renderer: 'node' }), /prerender: \/posts\/Hello%20World: it is not a plain path/u);
});

void test('a home page that leaves the list goes back to the fallback, once', async () => {
  const home = () => readFile(join(host.servedDir, 'index.html'), 'utf8');
  const fallback = await readFile(join(host.servedDir, 'index.csr.html'), 'utf8');
  assert.equal(await served('/'), 'Home');
  answers['/api/home'] = false;
  assert.equal(changes(await refresh())['/'], 'withdrawn: it left the list of /');
  assert.equal(await home(), fallback);
  assert.deepEqual(changes(await refresh()), {});

  const site = await serveArtifact({ artifactRoot, servedDir: host.servedDir });
  try {
    const pages = (await listPages({ artifactRoot, upstreams: [upstream] })).map(({ route }) => route);
    const { withdrawn } = await verifyHttpArtifact({ artifactRoot, origin: site.url, refreshed: true, pages });
    assert.deepEqual(withdrawn, ['/']);
  } finally {
    await site.close();
  }
});

void test('a host that follows the list is checked against it', async () => {
  const site = await serveArtifact({ artifactRoot, servedDir: host.servedDir });
  /** @param {Partial<Parameters<typeof verifyHttpArtifact>[0]>} [options] */
  const verify = (options) => verifyHttpArtifact({ artifactRoot, origin: site.url, refreshed: true, ...options });
  const pagesNow = async () =>
    (await listPages({ artifactRoot, upstreams: [upstream] })).map(({ route }) => route);
  try {
    assert.deepEqual(await pagesNow(), ROUTES);
    answers['/api/posts'] = [{ slug: 'hello' }, { slug: 'new' }];
    answers['/api/posts/new'] = 'New';
    const pages = await pagesNow();
    await assert.rejects(verify({ pages }), /\/posts\/world left the list of \/posts\/:slug and still has its document/u);
    await refresh();
    const { withdrawn, added } = await verify({ pages });
    assert.deepEqual({ withdrawn, added }, { withdrawn: ['/posts/world'], added: ['/posts/new'] });

    // Without the list a withdrawn page is still no fault, and nobody knows of the added one.
    const blind = await verify();
    assert.deepEqual({ withdrawn: blind.withdrawn, added: blind.added }, { withdrawn: ['/posts/world'], added: undefined });
    await assert.rejects(verify({ refreshed: false }), /route|served bytes|answered/u);
    await assert.rejects(verify({ refreshed: false, pages }), /--pages needs --refreshed/u);

    await rm(join(host.servedDir, 'posts', 'new'), { recursive: true });
    await assert.rejects(verify({ pages }), /\/posts\/new is on the list and has no document of this build/u);
  } finally {
    await site.close();
  }
});

/** @param {string[]} args */
async function srl(...args) {
  try {
    return { code: 0, ...(await promisify(execFile)(process.execPath, [SRL, ...args], { cwd: REPO })) };
  } catch (cause) {
    const { code, stdout, stderr } = /** @type {{ code: number, stdout: string, stderr: string }} */ (cause);
    return { code, stdout, stderr };
  }
}

void test('the commands take the list, print it, and refuse half of one', async () => {
  const proxy = `--proxy=/api/=${upstream.origin.origin}`;
  const pages = await srl('pages', '--artifact', artifactRoot, proxy, '--json');
  assert.deepEqual(JSON.parse(pages.stdout).slice(2, 7), [
    { route: '/posts/hello', params: { slug: 'hello' }, pattern: '/posts/:slug' },
    { route: '/posts/world', params: { slug: 'world' }, pattern: '/posts/:slug' },
    { route: '/docs/1', params: { version: '1' }, pattern: '/docs/:version' },
    { route: '/docs/2', params: { version: '2' }, pattern: '/docs/:version' },
    { route: '/docs/1/intro', params: { version: '1', page: 'intro' }, pattern: '/docs/:version/:page' },
  ]);
  assert.equal((await srl('pages', '--artifact', artifactRoot, proxy)).stdout, `${ROUTES.join('\n')}\n`);

  const prerender = ['prerender', '--artifact', artifactRoot, '--out', host.servedDir, '--renderer=node', proxy];
  const unrecorded = await srl(...prerender, '--pages');
  assert.deepEqual([unrecorded.code, unrecorded.stdout], [1, '']);
  assert.match(unrecorded.stderr, /--pages needs --record/u);
  assert.equal((await srl(...prerender, '--pages', '--record', host.record)).code, 0);

  answers['/api/posts'] = [{ slug: 'hello' }];
  const lines = (await srl(...prerender, '--pages', '--record', host.record)).stdout.split('\n');
  assert.equal(lines[0], '/posts/world withdrawn (it left the list of /posts/:slug)');
  assert.ok(lines.includes('/posts/hello unchanged'));

  const site = await serveArtifact({ artifactRoot, servedDir: host.servedDir });
  try {
    const verified = await srl('verify-http', artifactRoot, site.url, '--refreshed', '--pages', proxy);
    assert.deepEqual(JSON.parse(verified.stdout).withdrawn, ['/posts/world']);
    assert.match((await srl('verify-http', artifactRoot, site.url, '--pages')).stderr, /needs --refreshed/u);
  } finally {
    await site.close();
  }

  answers['/api/posts'] = 500;
  const failed = await srl('pages', '--artifact', artifactRoot, proxy, '--json');
  assert.deepEqual([failed.code, failed.stdout], [1, '']);
  assert.match(failed.stderr, /^pages: \/posts\/:slug: its list failed, because \/api\/posts answered 500\.$/mu);
  const partial = await srl(...prerender, '--pages', '--record', host.record);
  assert.equal(partial.code, 1);
  assert.match(partial.stderr, /^prerender: \/posts\/:slug: its list failed/mu);
});
