import assert from 'node:assert/strict';
import test from 'node:test';

import { askPages, holdRoutes } from '../delivery/page-list.mjs';

/** @import { RouteDef } from '@srljs/core/lib/core/navigation/types.js' */

/**
 * What a route may say of the pages it has. ADR-0167.
 */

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
