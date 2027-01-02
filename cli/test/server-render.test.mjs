/**
 * Rendering without a browser. ADR-0162.
 *
 * Chrome is the reference. The server's DOM is right when a page rendered in Node
 * serializes to the document Chrome gives, so the first test compares the two. The others
 * cover what only a server does, and the DOM rules a component could lean on.
 */

import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';

import { fallbackDocument } from '../delivery/artifact-report.mjs';
import { buildArtifact, fallbackStage } from '../delivery/build.mjs';
import { launchChrome } from '../delivery/chrome-renderer.mjs';
import { renderDocuments } from '../delivery/prerender.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { send, serveOrigin } from '../origin/index.mjs';
import {
  ServerElement,
  ServerHTMLElement,
  ServerNodeIterator,
  createElement,
  documentOf,
  registry,
} from '../server/dom.mjs';
import { serveArtifact } from '../server/host.mjs';
import { createRenderer } from '../server/renderer.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */

/** @type {string} */
let temporary;
/** @type {ShellArtifactReport} */
let report;
/** @type {Array<{ url: string, method: string, cookie: string | undefined, authorization: string | undefined, language: string | undefined }>} */
const seen = [];

/** The reads that answer slowly, so two pages overlap. */
const SLOW = /^\/api\/(?:one|session)\b/u;

/** The reads whose connection ended before their answer. @type {string[]} */
const aborted = [];

/** Lets the read of `/api/beside` go, when a test has one waiting. @type {() => void} */
let release = () => {};

/** Answers with the path and who asks. `/api/held` never gets an answer. */
const api = createServer((request, response) => {
  const { cookie, authorization, 'accept-language': language } = request.headers;
  seen.push({ url: String(request.url), method: String(request.method), cookie, authorization, language });
  response.on('close', () => {
    if (!response.writableEnded) aborted.push(String(request.url));
  });
  if (request.url === '/api/three') {
    request.socket.destroy();
    return;
  }
  if (/^\/api\/(?:posts|notes)\/nope$/u.test(String(request.url))) {
    response.writeHead(404, { 'Content-Type': 'text/plain' }).end('no such record');
    return;
  }
  const answer = () => {
    response
      .writeHead(200, { 'Content-Type': 'text/plain', Vary: 'Cookie' })
      .end(`${String(request.url)} for ${cookie?.match(/visitor=(\w+)/u)?.[1] ?? 'nobody'}`);
  };
  if (request.url === '/api/held') return;
  if (request.url === '/api/beside') release = answer;
  else setTimeout(answer, SLOW.test(String(request.url)) ? 60 : 0);
});
/** @type {ReturnType<typeof parseUpstream>} */
let upstream;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'server-render-'));
  // A copy in the repository, because a build refuses modules under a test directory.
  const dir = await mkdtemp(join(REPO, '.artifact-server-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-routes'), dir, { recursive: true });
    report = await buildArtifact({
      app: { name: 'artifact-routes', dir },
      outDir: join(temporary, 'artifact'),
      release: { commit: '0'.repeat(40), sourceDateEpoch: 0 },
      documents: fallbackStage,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  upstream = parseUpstream(`/api/=http://127.0.0.1:${String(port)}`);
});

after(async () => {
  api.closeAllConnections();
  api.close();
  await rm(temporary, { recursive: true, force: true });
});

/** The cookie that keeps a dark theme. */
const DARK = `${encodeURIComponent('ui.component-state:theme:ui.theme')}=${encodeURIComponent('{"schemaVersion":1,"state":"dark"}')}`;

/** @param {string | null | undefined} html lit names its markers at random in each page */
const unmarked = (html) => html?.replace(/lit\$\d+\$/gu, 'lit$');

void test('a page rendered in Node is the document Chrome renders', async () => {
  const artifact = { ...report, root: join(temporary, 'artifact'), fallback: fallbackDocument(report) };
  /** @param {'chrome' | 'node'} renderer */
  const render = (renderer) =>
    renderDocuments(['/', '/one', '/two', '/once', '/three', '/session'], artifact, {
      renderer,
      upstreams: [upstream],
      recordReads: true,
    });
  const [chrome, node] = await Promise.all([render('chrome'), render('node')]);

  for (const [at, expected] of chrome.entries()) {
    const actual = node[at];
    assert.equal(unmarked(actual?.html), unmarked(expected.html), expected.route);
    assert.deepEqual(actual?.record, expected.record, `${expected.route}'s record`);
  }
  assert.match(String(node[1]?.html), /<h1><!--\?lit\$\d+\$-->\/api\/one for nobody<\/h1>/u);
  assert.match(String(node[3]?.error), /^it redirected to \/one/u);
  assert.match(String(node[4]?.error), /^its navigation failed, because \/api\/three answered 502\..*No upstream answered: 502 \/api\/three/u);

  // Each page loads its own modules there, so a module's own read is the page's.
  assert.deepEqual(shown(String(node[5]?.html)), {
    name: '/api/me for nobody',
    module: '/api/session?from=/session for nobody at /session? light',
    here: '/session? light',
  });
  assert.deepEqual(
    node[5]?.record?.reads.map(({ href }) => href).sort(),
    ['/api/me', '/api/session?from=/session'],
  );
});

void test('each request gets its own page, status and redirect', async () => {
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });
  /** @param {string} path @param {Record<string, string>} [headers] @param {string} [method] */
  const ask = async (path, headers = {}, method = 'GET') => {
    const response = await renderer.respond(new Request(`https://shop.example${path}`, { headers, method }));
    return { status: response.status, location: response.headers.get('location'), response, html: await response.text() };
  };
  try {
    // They overlap at the slow read, and each reads its own cookie.
    seen.length = 0;
    const [ada, bea] = await Promise.all([
      ask('/one', { cookie: `visitor=ada; ${DARK}`, 'accept-language': 'it' }),
      ask('/one', { cookie: 'visitor=bea' }),
    ]);
    assert.match(ada.html, /<h1>[^/]*\/api\/one for ada<\/h1>/u);
    assert.match(bea.html, /<h1>[^/]*\/api\/one for bea<\/h1>/u);
    assert.match(ada.html, /<title[^>]*>\/api\/one for ada<\/title>/u);
    assert.match(ada.html, /<html[^>]* data-theme="dark"/u, 'the theme the cookie holds');
    assert.match(bea.html, /<html[^>]* data-theme="light"/u);
    assert.deepEqual(seen.map(({ language }) => language).sort(), ['*', 'it']);
    assert.equal(ada.response.headers.get('content-security-policy'), report.security.csp);
    assert.equal(ada.response.headers.get('cache-control'), 'private, no-store');

    assert.equal((await ask('/one?tab=2')).status, 200, 'a query stays');
    assert.equal((await ask('/gone')).status, 410, 'the status its route names');
    assert.equal((await ask('/nowhere')).status, 404, 'no route matches');
    const moved = await ask('/once');
    assert.deepEqual([moved.status, moved.location], [302, '/one'], 'the guard sends the visitor on');

    const broken = await ask('/three');
    assert.equal(broken.status, 500);
    assert.match(broken.html, /<app-root><\/app-root>/u, 'a page that fails is the fallback, which the browser starts');
    assert.equal((await ask('/one', {}, 'POST')).status, 405);
    assert.equal((await ask('/one', {}, 'HEAD')).html, '');
  } finally {
    await renderer.close();
  }
});

/** A URL of each kind that names nothing, with what the server's log says of it. */
const NOTHING_THERE = [
  { path: '/posts/nope', view: 'missing-page', reason: '/api/posts/nope answered 404' },
  { path: '/posts/%E0%A4%A', view: 'missing-page', reason: '/posts/%E0%A4%A holds an escape that is not UTF-8' },
  { path: '/notes/nope', view: 'named-page', reason: null },
  { path: '/nowhere', view: 'missing-page', reason: null },
];

void test('a URL that names nothing answers 404 with a page, and only the log says why', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });
  /** @param {string} path */
  const visit = async (path) => {
    const response = await renderer.respond(new Request(`https://shop.example${path}`));
    const headers = JSON.stringify([...response.headers, response.statusText]);
    return { status: response.status, headers, html: await response.text() };
  };
  try {
    for (const { path, view, reason } of NOTHING_THERE) {
      logged.mock.resetCalls();
      const { status, headers, html } = await visit(path);
      assert.equal(status, 404, path);
      assert.match(html, new RegExp(`<main[^>]*><${view} `, 'u'), path);
      if (view === 'missing-page') assert.match(html, /<title[^>]*>Nothing is here<\/title>/u, path);

      const lines = logged.mock.calls.map(({ arguments: [line] }) => String(line));
      assert.deepEqual(lines, reason === null ? [] : [`render: ${path}: it answered 404 (${reason}).`]);
      for (const said of ['answered 404', 'not UTF-8', 'no such record']) {
        assert.ok(!html.includes(said) && !headers.includes(said), `${path} tells the visitor "${said}"`);
      }
    }
    assert.equal((await visit('/posts/hello')).status, 200);
    assert.equal((await visit('/notes/hello')).status, 200, 'the same route, with a record');

    logged.mock.resetCalls();
    const { status, headers, html } = await visit('/three');
    assert.equal(status, 500);
    assert.match(
      String(logged.mock.calls[0]?.arguments[0]),
      /^render: \/three: its navigation failed, because \/api\/three answered 502\./u,
    );
    assert.ok(!html.includes('answered 502') && !headers.includes('answered 502'));
  } finally {
    await renderer.close();
  }
});

void test('a route that names nothing has no document, and both renderers say the same', async () => {
  const artifact = { ...report, root: join(temporary, 'artifact'), fallback: fallbackDocument(report) };
  const routes = ['/posts/nope', '/notes/nope', '/nowhere', '/gone', '/three', '/uncaught', '/never', '/posts/hello', '/once'];
  /** @param {'chrome' | 'node'} renderer */
  const outcomes = async (renderer) =>
    (await renderDocuments(routes, artifact, { renderer, upstreams: [upstream], timeout: 3_000 })).map(({ route, html, status, error }) => ({
      route,
      written: html !== null,
      status,
      // Each renderer words its own notes.
      error: error?.split(/ (?:The console logged|No upstream answered):/u)[0] ?? null,
    }));
  const [chrome, node] = await Promise.all([outcomes('chrome'), outcomes('node')]);

  assert.deepEqual(node, [
    {
      route: '/posts/nope',
      written: false,
      status: 404,
      error: 'it answered 404 (/api/posts/nope answered 404), so it has no document of its own.',
    },
    { route: '/notes/nope', written: false, status: 404, error: 'it answered 404, so it has no document of its own.' },
    { route: '/nowhere', written: false, status: 404, error: 'it answered 404, so it has no document of its own.' },
    { route: '/gone', written: false, status: 410, error: 'it answered 410, so it has no document of its own.' },
    { route: '/three', written: false, status: null, error: 'its navigation failed, because /api/three answered 502.' },
    { route: '/uncaught', written: false, status: null, error: 'its navigation failed, because /api/three answered 502.' },
    { route: '/never', written: false, status: null, error: 'no navigation settled within 3000 ms.' },
    { route: '/posts/hello', written: true, status: 200, error: null },
    { route: '/once', written: false, status: null, error: 'it redirected to /one, so it has no document of its own.' },
  ]);
  assert.deepEqual(chrome, node);
});

void test('the browser takes a 404 page over as it takes any other', async (t) => {
  t.mock.method(console, 'error', () => {});
  const site = await serveArtifact({
    artifactRoot: join(temporary, 'artifact'),
    origin: 'https://shop.example',
    upstreams: [upstream],
    render: true,
  });
  const browser = await launchChrome(site.url);
  try {
    for (const { path, view } of NOTHING_THERE) {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument((tag) => {
        document.addEventListener('readystatechange', () => {
          if (document.readyState === 'interactive') Reflect.set(window, 'carried', document.querySelector(tag));
        });
      }, view);
      const response = await page.goto(`${site.url}${path}`, { waitUntil: 'domcontentloaded' });
      assert.equal(response?.status(), 404, path);
      await page.waitForFunction(() => performance.getEntriesByName('srl:navigation').length > 0, { timeout: 10_000 });
      assert.deepEqual(
        await page.evaluate((tag) => {
          const drawn = document.querySelector(tag);
          return {
            kept: drawn !== null && drawn === Reflect.get(window, 'carried'),
            live: drawn instanceof (customElements.get(tag) ?? Object),
            lost: performance.getEntriesByName('srl:takeover').length,
            status: /** @type {PerformanceMeasure} */ (performance.getEntriesByName('srl:navigation')[0]).detail.status,
          };
        }, view),
        { kept: true, live: true, lost: 0, status: 404 },
        path,
      );
      await page.close();
    }
  } finally {
    await browser.close();
    await site.close();
  }
});

void test('a redirect keeps the visitor on the origin they asked, with its query and hash', async (t) => {
  t.mock.method(console, 'error', () => {});
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });

  /**
   * Visit as a browser does, through a proxy that ends TLS and names the server another way.
   *
   * @param {string} href
   */
  const visit = async (href) => {
    const { pathname, search } = new URL(href);
    const response = await renderer.respond(new Request(`http://inside.example:8080${pathname}${search}`));
    const location = response.headers.get('location');
    return { status: response.status, to: location === null ? null : new URL(location, href) };
  };
  /** @param {string} next */
  const login = (next) => visit(`https://shop.example/login?next=${encodeURIComponent(next)}`);

  try {
    /** Where each `next` leads, as the router reads it. @type {Record<string, string>} */
    const leads = {
      '/one': '/one',
      '/login#top': '/login#top',
      '/one?tab=2&next=//evil.example#//evil.example': '/one?tab=2&next=//evil.example#//evil.example',
      '/.//evil.example/phish': '//evil.example/phish',
      '/.//evil.example/phish?a=1#top': '//evil.example/phish?a=1#top',
      '/..//evil.example/phish': '//evil.example/phish',
      '/%2e//evil.example/phish': '//evil.example/phish',
      '/.///evil.example/phish': '///evil.example/phish',
      '/.\\/evil.example/phish': '//evil.example/phish',
      '.\\\\evil.example/phish': '//evil.example/phish',
      'http://inside.example:8080//evil.example/phish': '//evil.example/phish',
      '/%2Fevil.example/phish': '/%2Fevil.example/phish',
      '/%2F/evil.example/phish': '/%2F/evil.example/phish',
      '/%5Cevil.example/phish': '/%5Cevil.example/phish',
    };
    /** @type {Record<string, string | undefined>} */
    const arrived = {};
    for (const next of Object.keys(leads)) {
      const { status, to } = await login(next);
      assert.equal(status, 302, next);
      arrived[next] = to?.href;
    }
    assert.deepEqual(
      arrived,
      Object.fromEntries(Object.entries(leads).map(([next, path]) => [next, `https://shop.example${path}`])),
    );
    for (const href of Object.values(arrived)) {
      assert.notEqual((await visit(String(href))).status, 302, `${String(href)} redirects no further`);
    }

    for (const next of ['//evil.example', '///evil.example', '/\\evil.example', '\\\\evil.example', 'https://evil.example/']) {
      assert.deepEqual(await login(next), { status: 500, to: null }, `${next} names another origin`);
    }

    // The browser never sends a hash, so a redirect to one would come straight back.
    assert.deepEqual(await visit('https://shop.example/top'), { status: 200, to: null }, 'only the hash moved');
    assert.deepEqual(await visit('https://shop.example/login'), { status: 200, to: null }, 'nothing moved');
  } finally {
    await renderer.close();
  }
});

void test('a page that leaves for another site hands its visitor the application', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });
  try {
    const response = await renderer.respond(new Request('https://shop.example/signin?state=secret'));
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('location'), null, 'the browser leaves by itself, with what the page saves first');
    assert.match(html, /<app-root><\/app-root>/u);
    assert.ok(!html.includes('idp.example'));
    assert.deepEqual(
      log.mock.calls.map(({ arguments: [line] }) => String(line)),
      ['render: /signin: it left for https://idp.example, and the browser takes it there.'],
    );

    const forged = await (await renderer.respond(new Request('https://shop.example/forged'))).text();
    assert.equal(shown(forged).name, 'SecurityError at /forged');
  } finally {
    await renderer.close();
  }

  const artifact = { ...report, root: join(temporary, 'artifact'), fallback: fallbackDocument(report) };
  for (const renderer of /** @type {const} */ (['chrome', 'node'])) {
    const [left, stayed] = await renderDocuments(['/signin', '/forged'], artifact, { renderer, upstreams: [upstream] });
    assert.equal(left?.error, 'it left for https://idp.example/authorize, so it has no document of its own.', renderer);
    assert.equal(shown(String(stayed?.html)).name, 'SecurityError at /forged', renderer);
  }
});

void test('a read of a path that starts like a host stays on its origin, and so does its hint', async () => {
  const root = join(temporary, 'artifact');
  const fallback = fallbackDocument(report);
  const address = 'https://shop.example/stray';
  /** @param {string | undefined} html Where its preload hints lead. */
  const hinted = (html) =>
    [...String(html).matchAll(/<link rel="preload" href="([^"]+)"/gu)].map(([, href]) => new URL(String(href), address));

  /** @type {Array<{ url: string | undefined, visitor: string | undefined }>} */
  const reads = [];
  // One upstream serves the whole site, files included.
  const site = await serveOrigin({
    mounts: [['/', join(root, 'public')]],
    route: ({ url, headers }, response) => {
      if (url?.startsWith('//') !== true) return Promise.resolve(false);
      reads.push({ url, visitor: headers.cookie?.match(/visitor=\w+/u)?.[0] });
      send(response, { type: 'text/plain', body: Buffer.from('read'), headers: { Vary: 'Cookie' } });
      return Promise.resolve(true);
    },
  });
  const renderer = await createRenderer({ artifactRoot: root, upstreams: [`/=${site.url}`] });
  try {
    const response = await renderer.respond(new Request(address, { headers: { cookie: 'visitor=ada' } }));
    const html = await response.text();
    assert.deepEqual(reads, [{ url: '//evil.example/api/x', visitor: 'visitor=ada' }]);
    assert.equal(shown(html).name, 'read');
    assert.ok(hinted(html).some(({ href }) => href === 'https://shop.example//evil.example/api/x'), html);
  } finally {
    await renderer.close();
    await site.close();
  }

  const [chrome] = await renderDocuments(
    ['/stray'],
    { ...report, root, fallback },
    { upstreams: [upstream], recordReads: true },
  );
  assert.equal(chrome?.error, null);
  assert.deepEqual(chrome.record?.reads, [], 'its path is not under /api/, so no upstream read belongs to it');
  assert.deepEqual([...new Set(hinted(chrome.html).map(({ origin }) => origin))], ['https://shop.example']);
});

/**
 * What the session page shows. `module` is what its module read as it evaluated.
 *
 * @param {string} html
 */
function shown(html) {
  const text = html.replace(/<!--.*?-->/gsu, '');
  return {
    name: text.match(/<h1>(.*?)<\/h1>/u)?.[1],
    module: text.match(/<p>(.*?)<\/p>/u)?.[1],
    here: text.match(/<output>(.*?)<\/output>/u)?.[1],
  };
}

void test('what a module reads as it evaluates belongs to no visitor', async (t) => {
  /** @type {Record<string, Record<string, string>>} */
  const visitors = {
    ada: { cookie: `visitor=ada; ${DARK}`, authorization: 'Bearer ada', 'accept-language': 'it' },
    bea: { cookie: 'visitor=bea', authorization: 'Bearer bea' },
    nobody: {},
  };
  const chunk = report.chunks.find(({ modules }) => modules.some((module) => module.endsWith('/session-page.js')));
  assert.ok(chunk !== undefined);

  /** Each order gets a thread of its own. The visitors of one step ask at once. */
  const orders = {
    'a signed-in visitor first': [['ada'], ['bea'], ['nobody']],
    'a signed-in visitor last': [['nobody'], ['bea'], ['ada']],
    'two visitors at once': [['ada', 'bea'], ['nobody']],
  };
  for (const [name, order] of Object.entries(orders)) {
    await t.test(name, async () => {
      const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });
      /** @param {string} visitor */
      const visit = async (visitor) => {
        const url = `https://shop.example/session?tab=${visitor}`;
        const response = await renderer.respond(new Request(url, { headers: visitors[visitor] }));
        return response.text();
      };
      seen.length = 0;
      try {
        for (const together of order) {
          const pages = await Promise.all(together.map(visit));
          for (const [at, visitor] of together.entries()) {
            const html = String(pages[at]);
            assert.deepEqual(shown(html), {
              name: `/api/me for ${visitor}`,
              module: '/api/session?from=/ for nobody at /? light',
              here: `/session?tab=${visitor} ${visitor === 'ada' ? 'dark' : 'light'}`,
            });
            assert.ok(html.includes(`<link rel="modulepreload" href="/${chunk.path}"`), `${visitor}'s page hints the chunk`);
          }
        }
        assert.deepEqual(
          seen.filter(({ url }) => url.startsWith('/api/session')),
          [{ url: '/api/session?from=/', method: 'GET', cookie: undefined, authorization: undefined, language: '*' }],
          'the module asks once, as nobody',
        );
      } finally {
        await renderer.close();
      }
    });
  }
});

void test('what a module starts outlives the page that loaded it, and fails none', async () => {
  const renderer = await createRenderer({
    artifactRoot: join(temporary, 'artifact'),
    upstreams: [upstream],
    timeout: 5_000,
  });
  /** @param {string} path */
  const name = async (path) => shown(await (await renderer.respond(new Request(`https://shop.example${path}`))).text()).name;
  try {
    assert.equal(await name('/warm'), 'cold');
    assert.equal(await name('/warm?wait'), '/api/warm for nobody');
  } finally {
    await renderer.close();
  }
});

void test('a page leaves memory once it is answered, whatever host asked for it', async () => {
  // A thread started from here on has `gc`, which the page at /alive calls.
  setFlagsFromString('--expose-gc');
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream], threads: 1 });
  let hosts = 0;
  /** @param {string} path */
  const visit = async (path) => {
    hosts += 1;
    const response = await renderer.respond(new Request(`https://shop${String(hosts)}.example${path}`));
    return { status: response.status, html: await response.text() };
  };
  try {
    const paths = ['/one', '/two', '/session', '/gone', '/nowhere', '/once', '/three'];
    const pages = await Promise.all([...paths, ...paths].map(visit));
    const statuses = [200, 200, 200, 410, 404, 302, 500];
    assert.deepEqual(pages.map(({ status }) => status), [...statuses, ...statuses]);

    const { status, html } = await visit('/alive');
    assert.equal(status, 200);
    assert.equal(shown(html).name, '');
  } finally {
    await renderer.close();
  }
});

/** The reads of the pages that go on reading. */
const ticks = () => seen.filter(({ url }) => url.startsWith('/api/tick')).length;

/**
 * Visit pages whose work outlasts them, beside one that stays open, and check that the
 * work ends with each. The log may hold one line for each page that failed.
 *
 * @param {import('node:test').TestContext} t
 * @param {readonly string[]} paths
 * @param {number} expected The status of each
 * @param {number} [timeout]
 */
async function endsWithItsPage(t, paths, expected, timeout) {
  // A thread started from here on has `gc`, which the page at /alive calls.
  setFlagsFromString('--expose-gc');
  // The thread's own log arrives here too.
  const log = t.mock.method(process.stderr, 'write', () => true);
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream], threads: 1, timeout });
  /** @param {string} path */
  const visit = async (path) => {
    const response = await renderer.respond(new Request(`https://shop.example${path}`));
    return { status: response.status, html: await response.text() };
  };
  try {
    await visit('/');
    seen.length = 0;
    aborted.length = 0;
    const leaving = Promise.all(paths.map(visit));
    if (timeout !== undefined) await delay(timeout / 2);
    const beside = visit('/beside');
    assert.deepEqual((await leaving).map(({ status }) => status), paths.map(() => expected));

    // A request the page sent before it ended may still be on its way here.
    await delay(100);
    const read = ticks();
    assert.ok(read > 0, 'the pages read while they were open');
    await delay(300);
    assert.equal(ticks() - read, 0, 'reads after the answer');
    assert.equal(aborted.filter((url) => url === '/api/held').length, 1, 'the slow read ended at the API');

    release();
    assert.equal((await beside).status, 200, 'the page that was open all along');
    const held = String(shown((await visit('/alive')).html).name).split(' ');
    assert.deepEqual(held.filter((path) => paths.some((left) => left.split('?')[0] === path)), []);
    const lines = log.mock.calls.map(({ arguments: [text] }) => String(text)).join('').trim();
    assert.equal(lines === '' ? 0 : lines.split('\n').length, expected === 200 ? 0 : paths.length, lines);
  } finally {
    await renderer.close();
  }
}

void test('a page stops working once it has answered', async (t) => {
  await endsWithItsPage(t, ['/poll-timer', '/poll-read', '/held'], 200);
});

void test('a page that fails stops working too', async (t) => {
  await endsWithItsPage(t, ['/poll-timer?fail', '/poll-read?fail', '/held?fail'], 500);
});

void test('a page that times out stops working too', async (t) => {
  await endsWithItsPage(t, ['/poll-timer?never', '/poll-read?never', '/held?never'], 500, 2_000);
});

void test('a page that has ended can start neither a timer nor a read', async () => {
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream] });
  /** @param {string} path */
  const name = async (path) => shown(await (await renderer.respond(new Request(`https://shop.example${path}`))).text()).name;
  try {
    seen.length = 0;
    assert.equal(await name('/outlive'), 'outlive');
    let found = '';
    for (let turn = 0; turn < 50 && !found.includes('/favicon.ico'); turn += 1) {
      await delay(100);
      found = String(await name('/ended'));
    }
    assert.equal(found, 'held AbortError, /api/tick?by=outlive AbortError, /favicon.ico AbortError');
    assert.equal(ticks(), 0);
  } finally {
    await renderer.close();
  }
});

void test('a page that reads again whatever comes leaves the thread to the others, then memory', async () => {
  setFlagsFromString('--expose-gc');
  const renderer = await createRenderer({
    artifactRoot: join(temporary, 'artifact'),
    upstreams: [upstream],
    threads: 1,
    timeout: 1_000,
  });
  /** @param {string} path */
  const visit = async (path) => {
    const response = await renderer.respond(new Request(`https://shop.example${path}`));
    return { status: response.status, html: await response.text() };
  };
  /** The pages that memory holds. */
  const alive = async () => String(shown((await visit('/alive')).html).name);
  try {
    assert.equal((await visit('/retry')).status, 200);
    await delay(100);
    const read = ticks();
    assert.equal((await visit('/one')).status, 200);
    assert.equal(ticks() - read, 0, 'reads after the answer');

    let held = await alive();
    assert.ok(held.includes('/retry'), 'it still waits for a read');
    for (let turn = 0; turn < 60 && held.includes('/retry'); turn += 1) {
      await delay(100);
      held = await alive();
    }
    assert.equal(held, '');
  } finally {
    await renderer.close();
  }
});

void test('a prerendered page ends before the next one starts, with its record complete', async () => {
  const artifact = { ...report, root: join(temporary, 'artifact'), fallback: fallbackDocument(report) };
  seen.length = 0;
  const [polled, left, next] = await renderDocuments(['/poll-read', '/leave', '/session'], artifact, {
    renderer: 'node',
    upstreams: [upstream],
    recordReads: true,
  });
  assert.deepEqual([left?.error, next?.error], [null, null]);
  assert.deepEqual(
    polled?.record?.reads.map(({ href, digest }) => [href, digest === null]).sort(),
    [['/api/one', false], ['/api/tick?by=read', false]],
  );
  const urls = seen.map(({ url }) => url);
  const started = urls.findIndex((url) => url === '/api/me' || url.startsWith('/api/session'));
  assert.ok(started > 0);
  assert.deepEqual(urls.slice(started).filter((url) => url.startsWith('/api/tick')), []);
  assert.ok(!urls.includes('/api/left'), 'an element that leaves reads nothing');
});

void test('a page that never settles fails at its timeout, and its thread goes on', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const artifact = { ...report, root: join(temporary, 'artifact'), fallback: fallbackDocument(report) };
  const renderer = await createRenderer({ artifactRoot: artifact.root, upstreams: [upstream], timeout: 1_000 });
  /** @param {string} path */
  const visit = async (path) => {
    const response = await renderer.respond(new Request(`https://shop.example${path}`));
    return { status: response.status, html: await response.text() };
  };
  try {
    const [hung, [prerendered]] = await Promise.all([
      visit('/never'),
      renderDocuments(['/never'], artifact, { renderer: 'node', upstreams: [upstream], timeout: 1_000 }),
    ]);
    assert.equal(hung.status, 500);
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [line] }) => String(line)),
      ['render: /never: no navigation settled within 1000 ms.'],
    );
    assert.match(String(prerendered?.error), /^no navigation settled within 1000 ms\./u);

    assert.equal((await visit('/two')).status, 200);
  } finally {
    await renderer.close();
  }
});

void test('a page that never yields costs its thread and nothing else', async (t) => {
  t.mock.method(console, 'error', () => {});
  const renderer = await createRenderer({ artifactRoot: join(temporary, 'artifact'), upstreams: [upstream], timeout: 1_000 });
  /** @param {string} path */
  const status = async (path) => (await renderer.respond(new Request(`https://shop.example${path}`))).status;
  try {
    assert.equal(await status('/stuck'), 500);
    assert.equal(await status('/two'), 200, 'a new thread answers the next request');
  } finally {
    await renderer.close();
  }
});

/** @param {string} html */
function pageOf(html) {
  const root = documentOf(`<!doctype html><html><head></head><body>${html}</body></html>`);
  const body = root.querySelector('body');
  assert.ok(body !== null);
  return { root, body };
}

void test('the DOM reads and writes HTML as a browser does', () => {
  const { body } = pageOf('<p class="a &amp; b" title="&quot;x&quot;">1 &lt; 2&nbsp;<br>x<svg viewBox="0 0 1 1"><path d="M0"/></svg></p>');
  assert.equal(
    body.innerHTML,
    '<p class="a &amp; b" title="&quot;x&quot;">1 &lt; 2&nbsp;<br>x<svg viewBox="0 0 1 1"><path d="M0"></path></svg></p>',
  );
  const template = createElement('template');
  template.innerHTML = '<tr><td>cell</td></tr>';
  assert.equal(template.outerHTML, '<template><tr><td>cell</td></tr></template>');
  assert.equal(template.childNodes.length, 0, 'the children live in its content');

  const box = createElement('div');
  box.style.cssText = 'COLOR: red; background: url("a;b") ; --Own: 1';
  box.style.removeProperty('color');
  Reflect.set(box.style, 'backgroundImage', 'url("x")');
  assert.equal(box.getAttribute('style'), 'background: url("a;b"); --Own: 1; background-image: url("x");');
});

void test('the DOM answers the selectors components use, and refuses the others', () => {
  const { body } = pageOf(
    '<ul id="list"><li class="on">a</li><li data-key="b c">b</li><li><button disabled>c</button></li></ul><p lang="en-GB"></p>',
  );
  /** @param {string} selector */
  const texts = (selector) => body.querySelectorAll(selector).map((element) => element.textContent);
  assert.deepEqual(texts('#list > li.on'), ['a']);
  assert.deepEqual(texts('li + li'), ['b', 'c']);
  assert.deepEqual(texts('li.on ~ li:not([data-key])'), ['c']);
  assert.deepEqual(texts('[data-key~="c"], button:disabled'), ['b', 'c']);
  assert.deepEqual(texts('[data-key="b c" i]'), ['b']);
  assert.equal(body.querySelectorAll('[lang|=en]').length, 1);
  assert.equal(body.querySelector('button')?.closest('ul')?.id, 'list');
  assert.deepEqual(texts('li:nth-child(2n+1), li:has(> button)'), ['a', 'c']);
  assert.throws(() => body.querySelector('li:target'), /can't answer the selector/u);
  assert.throws(() => createElement('p').querySelector('li >'), /can't answer the selector/u, 'an element with nothing in it');
});

void test('custom elements react in the order a browser gives', () => {
  /** @type {string[]} */
  const calls = [];
  const { body } = pageOf('');
  class Outer extends ServerHTMLElement {
    static observedAttributes = ['mode'];
    connectedCallback() {
      calls.push('outer in');
      // What was under it leaves while its own reaction still waits.
      this.replaceChildren();
    }
    attributeChangedCallback(/** @type {string} */ name, /** @type {string | null} */ before, /** @type {string | null} */ value) {
      calls.push(`${name} ${String(before)} ${String(value)}`);
    }
  }
  class Inner extends ServerHTMLElement {
    connectedCallback() {
      calls.push('inner in');
    }
    disconnectedCallback() {
      calls.push('inner out');
    }
  }
  body.innerHTML = '<x-outer mode="a"><x-inner></x-inner></x-outer>';
  const waiting = body.querySelector('x-outer');
  registry.define('x-inner', Inner);
  registry.define('x-outer', Outer);
  registry.upgrade(body);
  assert.ok(waiting instanceof Outer, 'the element in the page is upgraded, not replaced');
  assert.deepEqual(calls, ['mode null a', 'outer in'], 'the inner one left before its own upgrade');

  calls.length = 0;
  const outer = createElement('x-outer');
  outer.append(createElement('x-inner'));
  body.append(outer);
  assert.deepEqual(calls, ['outer in', 'inner in', 'inner out']);
  assert.ok(new Inner() instanceof ServerElement);
  assert.equal(new Inner().localName, 'x-inner');
});

void test('an iterator goes on when the node it stands on leaves', () => {
  const { body } = pageOf('<b>1</b><script>2</script><font><i>3</i></font><u>4</u>');
  const walk = new ServerNodeIterator(body, 1);
  /** @type {string[]} */
  const visited = [];
  for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
    if (!(node instanceof ServerElement)) continue;
    visited.push(node.localName);
    if (node.localName === 'script') node.remove();
    if (node.localName === 'font') node.replaceWith(...node.childNodes);
  }
  assert.deepEqual(visited, ['body', 'b', 'script', 'font', 'i', 'u']);
  assert.equal(body.innerHTML, '<b>1</b><i>3</i><u>4</u>');
});
