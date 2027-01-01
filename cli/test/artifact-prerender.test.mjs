import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { fallbackDocument } from '../delivery/artifact-report.mjs';
import { buildArtifact, buildRemoteArtifact, fallbackStage } from '../delivery/build.mjs';
import { within, writeWithin } from '../delivery/output-tree.mjs';
import {
  captureRoot,
  launchChrome,
  prerenderStage,
  renderDocuments,
  watchClock,
} from '../delivery/prerender.mjs';
import { refreshDocuments } from '../delivery/refresh-documents.mjs';
import { verifyHttpArtifact } from '../delivery/verify-http.mjs';
import { REPO, apps } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { serveOrigin } from '../origin/index.mjs';

/** @import { DocumentStage } from '../delivery/build.mjs' */
/** @import { PrerenderRoute } from '../delivery/prerender.mjs' */

const RELEASE = {
  commit: '0000000000000000000000000000000000000000',
  sourceDateEpoch: 0,
};

/** @param {string} html */
function importMapOf(html) {
  return /<script type="importmap">([^<]*)<\/script>/u.exec(html)?.[1];
}

/** @param {string} html */
function headOf(html) {
  return html.slice(0, html.indexOf('<body'));
}

/** @param {string} html the URL of every module and file a document's head preloads */
function hintsOf(html) {
  return [...headOf(html).matchAll(/<link rel="(?:modulepreload|preload)" href="([^"]+)"/gu)].map(
    ([, href]) => String(href),
  );
}

/**
 * A stage that writes `/about` as `rewrite` makes it from the fallback.
 *
 * @param {(shell: string) => string} rewrite
 * @returns {DocumentStage}
 */
function rewrittenStage(rewrite) {
  return async ({ root, fallback }) => {
    const shell = await readFile(within(root, fallback.path), 'utf8');
    const about = { path: 'public/about/index.html', route: '/about', fallback: /** @type {const} */ (false) };
    await writeWithin(root, about.path, rewrite(shell));
    return [fallback, about];
  };
}

/**
 * A stage that writes `/about` from the fallback, with `render` in its root.
 *
 * @param {string} render
 */
const aboutStage = (render) => rewrittenStage((shell) => shell.replace('<app-root></app-root>', () => render));

/**
 * Build a fixture from a copy, because a build refuses modules under a test directory.
 *
 * @param {string} name
 * @param {(build: (documents: DocumentStage) => ReturnType<typeof buildArtifact>, outDir: string) => Promise<void>} body
 */
async function withFixture(name, body) {
  const dir = await mkdtemp(join(REPO, '.artifact-prerender-'));
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-prerender-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures', name), dir, { recursive: true });
    let builds = 0;
    await body((documents) => {
      builds += 1;
      return buildArtifact({
        app: { name, dir },
        outDir: join(temporary, `output-${String(builds)}`),
        release: RELEASE,
        documents,
      });
    }, join(temporary, 'output-1'));
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
}

/** @param {Parameters<typeof withFixture>[1]} body */
const withPlainFixture = (body) => withFixture('artifact-plain', body);

void test("a document stage's documents are sealed with the fallback", async () => {
  await withPlainFixture(async (build, outDir) => {
    const report = await build(aboutStage('<app-root data-projects-content=""><p>about</p></app-root>'));

    assert.deepEqual(report.documents, [
      { path: 'public/index.csr.html', route: null, fallback: true },
      { path: 'public/index.html', route: '/', fallback: false },
      { path: 'public/about/index.html', route: '/about', fallback: false },
    ]);
    assert.equal(
      report.files.find((file) => file.path === 'public/about/index.html')?.cache,
      'revalidate',
    );
    const fallback = await readFile(join(outDir, 'public', 'index.csr.html'), 'utf8');
    assert.equal(
      await readFile(join(outDir, 'public', 'index.html'), 'utf8'),
      fallback,
      '/ starts as a copy of the fallback until a stage renders it',
    );
    const about = await readFile(join(outDir, 'public', 'about', 'index.html'), 'utf8');
    assert.equal(headOf(about), headOf(fallback), 'a stage document keeps the fallback head');
    assert.equal(importMapOf(about), report.security.importMap.source);
    assert.match(about, /<app-root data-projects-content=""><p>about<\/p><\/app-root>/u);
    // The worker precaches the fallback and keeps /about only once a visitor loads it.
    const worker = await readFile(join(outDir, 'public', 'sw.js'), 'utf8');
    assert.match(worker, /const FALLBACK = "\/index\.csr\.html";/u);
    assert.doesNotMatch(worker, /\/about/u);
  });
});

void test('a document stage the seal cannot admit fails the build', async () => {
  await withPlainFixture(async (build) => {
    /** @type {DocumentStage} */
    const reversed = async (artifact) => [...(await aboutStage('<app-root>x</app-root>')(artifact))].reverse();
    await assert.rejects(build(reversed), /must return the fallback first, and only once/u);

    /** @type {DocumentStage} */
    const unmapped = async ({ root, fallback }) => {
      const about = { path: 'public/about/index.html', route: '/about', fallback: /** @type {const} */ (false) };
      await writeWithin(
        root,
        about.path,
        '<!doctype html><html><head></head><body><app-root>x</app-root><noscript></noscript></body></html>',
      );
      return [fallback, about];
    };
    await assert.rejects(build(unmapped), /public\/about\/index\.html does not carry the import map/u);

    await assert.rejects(build(prerenderStage(['/index.html'])), /would sit inside \/index\.html/u);
    await assert.rejects(build(prerenderStage(['/About'])), /\/About is not a plain path/u);
    await assert.rejects(
      build(prerenderStage(['/app.manifest.json'])),
      /would sit inside \/app\.manifest\.json, which the build emits/u,
    );
    await assert.rejects(build(prerenderStage(['/sw.js/x'])), /would sit inside \/sw\.js/u);
    await assert.rejects(build(prerenderStage(['/a', '/a'])), /\/a is listed twice/u);
    await assert.rejects(
      build(prerenderStage(['/api/site'], { upstreams: [parseUpstream('/api/=http://127.0.0.1:9')] })),
      /\/api\/site is forwarded to http:\/\/127\.0\.0\.1:9, so it has no document/u,
    );
  });
});

/** What a development document loads, as a page that explains srl would print it. */
const DEVELOPMENT_MARKUP = [
  '<link rel="stylesheet" href="/components/style.css">',
  '<link rel="stylesheet" href="/components/theme-default.css">',
  '<script src="/lib/vendor/tailwind-browser.js"></script>',
  '<style type="text/tailwindcss" data-artifact="source-only"></style>',
  '<script type="importmap"></script>',
  '<script type="module" src="/src/main.js"></script>',
  '<app-root></app-root>',
].join('\n');

/** @param {string} text */
const escaped = (text) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

void test('a page may write about development files in its text, its title and its links', async () => {
  const api = await namingUpstream({ '/api/': DEVELOPMENT_MARKUP });
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      await build(prerenderStage(['/'], { upstreams: [api.upstream] }));
      const home = await readFile(join(outDir, 'public', 'index.html'), 'utf8');
      assert.match(home, /<title[^>]*>[^<]*src="\/src\/main\.js"/u);
      assert.match(home, /<h1>[^]*data-artifact="source-only"[^]*<\/h1>/u);
    });
  } finally {
    api.close();
  }
  await withPlainFixture(async (build) => {
    await build(
      aboutStage(
        `<app-root><pre><code>${escaped(DEVELOPMENT_MARKUP)}</code></pre>` +
          '<a href="https://git.example.test/app/src/main.js" title="web/src/main.js">source</a></app-root>',
      ),
    );
  });
});

void test('a document that loads a development file fails the build', async () => {
  await withPlainFixture(async (build) => {
    await assert.rejects(
      build(
        aboutStage(
          '<app-root><template><script type="module" src="/src/main.js"></script></template>' +
            '<script src="/lib/vendor/tailwind-browser.js"></script>' +
            '<style type="text/tailwindcss"></style><p data-artifact="source-only"></p>' +
            '<link rel="stylesheet" href="/components/style.css">' +
            '<link rel="stylesheet" href="/components/theme-default.css"></app-root>',
        ),
      ),
      /public\/about\/index\.html retains tailwind-browser, text\/tailwindcss, data-artifact, \/src\/, \/lib\/, \/components\/style\.css, \/components\/theme-default\.css\./u,
    );
  });
});

void test("a page's text stands in for no markup the build requires", async () => {
  await withPlainFixture(async (build) => {
    await assert.rejects(
      build(
        rewrittenStage((shell) =>
          shell
            .replace(/<link rel="stylesheet"[^>]*href="(\/assets\/[^"]+)"[^>]*>/u, '<meta name="description" content="$1">')
            .replace('<app-root></app-root>', '<app-root>about</app-root>'),
        ),
      ),
      /public\/about\/index\.html does not load assets\/[^ ]+\.css/u,
    );
    await assert.rejects(
      build(
        rewrittenStage((shell) =>
          shell
            .replace(/<noscript>.*<\/noscript>/u, '')
            .replace('<app-root></app-root>', '<app-root><p title="<noscript>">about</p></app-root>'),
        ),
      ),
      /public\/about\/index\.html lost root or noscript markup/u,
    );
  });
});

void test('a build renders every route, and says when the application has no router', async () => {
  await withPlainFixture(async (build, outDir) => {
    const routerless = 'no navigation settled within 1000 ms, because the application attached no router.';
    for (const renderer of /** @type {const} */ (['chrome', 'node'])) {
      await assert.rejects(build(prerenderStage(['/a', '/b'], { timeout: 1_000, renderer })), (error) => {
        const lines = String(error).split('\n');
        assert.equal(lines.length, 2, renderer);
        assert.ok(lines[0]?.includes(`prerender: /a: ${routerless}`), lines[0]);
        assert.ok(lines[1]?.startsWith(`prerender: /b: ${routerless}`), lines[1]);
        return true;
      });
    }
    await assert.rejects(readdir(join(outDir, 'public', 'a')), { code: 'ENOENT' });
  });
});

/**
 * An API whose every path answers with the text `names` gives it, or a 404.
 *
 * @param {Record<string, string>} names
 */
async function namingUpstream(names) {
  const server = createServer((request, response) => {
    const name = names[request.url ?? ''];
    response.writeHead(name === undefined ? 404 : 200, { 'Content-Type': 'text/plain' }).end(name);
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    upstream: parseUpstream(`/api/=http://127.0.0.1:${String(port)}`),
    names,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

void test('/ is prerendered like any route, at build time or after it', async () => {
  const api = await namingUpstream({ '/api/': 'Home', '/api/one': 'First' });
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      const publicDir = join(outDir, 'public');
      const report = await build(prerenderStage(['/', '/one'], { upstreams: [api.upstream] }));
      assert.deepEqual(
        report.documents.map(({ path, route }) => [path, route]),
        [
          ['public/index.csr.html', null],
          ['public/index.html', '/'],
          ['public/one/index.html', '/one'],
        ],
      );
      const home = await readFile(join(publicDir, 'index.html'), 'utf8');
      assert.match(home, /<h1><!--\?lit\$\d+\$-->Home<\/h1>/u);
      assert.match(home, /<title data-srl-head="routes">Home<\/title>/u);
      const fallback = await readFile(join(publicDir, 'index.csr.html'), 'utf8');
      assert.match(fallback, /<app-root><\/app-root>/u);

      // The page starts on the fallback, not on the home page the served tree holds.
      const served = `${outDir}-served`;
      await cp(publicDir, served, { recursive: true });
      api.names['/api/'] = 'Home, edited';
      const refreshed = await refreshDocuments({
        artifactRoot: outDir,
        servedDir: served,
        routes: ['/'],
        upstreams: [api.upstream],
      });
      assert.deepEqual(refreshed.map(({ file, error }) => ({ file, error })), [
        { file: join(served, 'index.html'), error: null },
      ]);
      const edited = await readFile(join(served, 'index.html'), 'utf8');
      assert.match(edited, /Home, edited<\/h1>/u);
      assert.equal(edited.split('<named-page').length, 2);

      // The served tree still passes as this build once the check expects refreshes.
      const immutable = new Set(report.files.filter((file) => file.cache === 'immutable').map((file) => file.path));
      const origin = await serveOrigin({
        mounts: [['/', served]],
        fallback: join(served, 'index.csr.html'),
        headers: (_pathname, file) => ({
          'Cache-Control': String(report.cache[immutable.has(`public${file.slice(served.length)}`) ? 'immutable' : 'revalidate']),
          ...(file.endsWith('.html') ? { 'Content-Security-Policy': report.security.csp } : {}),
        }),
      });
      try {
        const verify = { artifactRoot: outDir, origin: origin.url };
        await assert.rejects(verifyHttpArtifact(verify), /served bytes differ for \/index\.html/u);
        assert.deepEqual((await verifyHttpArtifact({ ...verify, refreshed: true })).refreshed, ['/']);
      } finally {
        await origin.close();
      }
    });
  } finally {
    api.close();
  }
});

void test('a build and a refresh say why a page has no document, and a refresh keeps the old one', async () => {
  const api = await namingUpstream({ '/api/posts/hello': 'Hello', '/api/one': 'First' });
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      const options = { upstreams: [api.upstream] };
      await assert.rejects(build(prerenderStage(['/one', '/posts/nope', '/nowhere'], options)), {
        message:
          'artifact:artifact-routes:documents: ' +
          'prerender: /posts/nope: it answered 404 (/api/posts/nope answered 404), so it has no document of its own.\n' +
          'prerender: /nowhere: it answered 404, so it has no document of its own.',
      });

      await build(prerenderStage(['/posts/hello', '/one'], options));
      const artifactRoot = outDir.replace(/1$/u, '2');
      const served = `${outDir}-served`;
      await cp(join(artifactRoot, 'public'), served, { recursive: true });
      const document = join(served, 'posts', 'hello', 'index.html');
      const before = await readFile(document, 'utf8');

      delete api.names['/api/posts/hello'];
      const refreshed = await refreshDocuments({
        artifactRoot,
        servedDir: served,
        routes: ['/posts/hello', '/one'],
        record: join(outDir, '..', 'record.json'),
        ...options,
      });
      assert.deepEqual(
        refreshed.map(({ route, rendered, status, error }) => ({ route, rendered, status, error })),
        [
          {
            route: '/posts/hello',
            rendered: false,
            status: 404,
            error: 'it answered 404 (/api/posts/hello answered 404), so it has no document of its own.',
          },
          { route: '/one', rendered: true, status: 200, error: null },
        ],
      );
      assert.equal(await readFile(document, 'utf8'), before, 'the old document stays');
    });
  } finally {
    api.close();
  }
});

void test('routes render at once, and each keeps its own reads and failures', async () => {
  /** @type {Set<string>} */
  const asked = new Set();
  /** @type {Array<() => void>} */
  const held = [];
  const server = createServer((request, response) => {
    held.push(() => {
      if (request.url === '/api/two') request.socket.destroy();
      else response.writeHead(200, { 'Content-Type': 'text/plain' }).end(request.url);
    });
    // Nothing answers until all three pages have asked, so one at a time never settles.
    if (asked.add(String(request.url)).size < 3) return;
    for (const answer of held.splice(0)) answer();
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      const report = await build(fallbackStage);
      const outcomes = await renderDocuments(
        ['/one', '/two', '/three'],
        { ...report, root: outDir, fallback: fallbackDocument(report) },
        {
          upstreams: [parseUpstream(`/api/=http://127.0.0.1:${String(port)}`)],
          concurrency: 3,
          recordReads: true,
          timeout: 10_000,
        },
      );
      assert.deepEqual(
        outcomes.map(({ route, record }) => [route, record?.reads.map(({ href }) => href) ?? null]),
        [
          ['/one', ['/api/one']],
          ['/two', null],
          ['/three', ['/api/three']],
        ],
      );
      assert.match(String(outcomes[0]?.html), /<title[^>]*>\/api\/one<\/title>/u);
      const failure = String(outcomes[1]?.error);
      assert.match(failure, /^its navigation failed, because \/api\/two answered 502\..*No upstream answered: .*\/api\/two/u);
      assert.doesNotMatch(failure, /\/api\/(?:one|three)/u);
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

void test('a route starts without what the route before it left in the tab', async () => {
  /** @type {Array<{ url: string, visited: boolean, language: string | undefined }>} */
  const seen = [];
  const server = createServer((request, response) => {
    const { cookie = '', 'accept-language': language } = request.headers;
    seen.push({ url: String(request.url), visited: cookie.includes('visitor='), language });
    response.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'visitor=1; Path=/' }).end(request.url);
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  try {
    await withFixture('artifact-routes', async (build) => {
      await build(
        prerenderStage(['/one', '/two', '/three'], {
          upstreams: [parseUpstream(`/api/=http://127.0.0.1:${String(port)}`)],
          concurrency: 1,
          checkTakeover: true,
        }),
      );
    });
    assert.deepEqual(
      seen,
      // Each page renders and is then taken over once, and both are first visits.
      ['/api/one', '/api/one', '/api/two', '/api/two', '/api/three', '/api/three'].map((url) => ({
        url,
        visited: false,
        language: 'en',
      })),
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

void test('a build reports what the takeover of a document loses', async () => {
  let asked = 0;
  const api = await namingUpstream({
    '/api/one': 'First',
    // The render is admitted and the visit after it isn't, so the two show other pages.
    get '/api/admitted'() {
      asked += 1;
      return asked === 1 ? 'yes' : 'no';
    },
  });
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      const report = await build(fallbackStage);
      const outcomes = await renderDocuments(
        ['/one', '/once'],
        { ...report, root: outDir, fallback: fallbackDocument(report) },
        { upstreams: [api.upstream], checkTakeover: true },
      );
      assert.deepEqual(outcomes.map(({ error }) => error), [null, null], 'a loss fails nothing');
      assert.deepEqual(outcomes[0]?.losses, []);
      assert.equal(outcomes[1]?.losses.length, 1);
      assert.match(
        String(outcomes[1]?.losses[0]),
        /^The document showed <once-page>, and the entry navigation drew <named-page> in its place\./u,
      );
    });
  } finally {
    api.close();
  }
});

void test('a click on a prerendered page is answered once the page is live', async () => {
  const api = await namingUpstream({ '/api/one': 'First' });
  /** @type {import('puppeteer-core').Browser | undefined} */
  let browser;
  try {
    await withFixture('artifact-routes', async (build, outDir) => {
      const report = await build(prerenderStage(['/one'], { upstreams: [api.upstream] }));
      const publicDir = join(outDir, 'public');
      /** @type {() => void} */
      let answer = () => undefined;
      const clicked = new Promise((resolve) => {
        answer = () => {
          resolve(undefined);
        };
      });
      const origin = await serveOrigin({
        mounts: [['/', publicDir]],
        fallback: join(publicDir, 'index.csr.html'),
        /** @returns {Record<string, string>} */
        headers: (_pathname, file) => (file.endsWith('.html') ? { 'Content-Security-Policy': report.security.csp } : {}),
        route: async (_request, response, url) => {
          if (url.pathname !== '/api/one') return false;
          // The data waits for the click, so the page is still carried when it lands.
          await clicked;
          response.writeHead(200, { 'Content-Type': 'text/plain' }).end('First');
          return true;
        },
      });
      try {
        browser = await launchChrome(origin.url);
        const page = await browser.newPage();
        await page.goto(`${origin.url}/one`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => performance.getEntriesByName('srl:startup:root').length > 0);
        await page.click('named-page button');
        assert.equal(await page.$eval('named-page output', (output) => output.textContent), '0');

        answer();
        await page.waitForFunction(() => document.querySelector('named-page output')?.textContent === '1', {
          timeout: 10_000,
        });
      } finally {
        await browser?.close();
        await origin.close();
      }
    });
  } finally {
    api.close();
  }
});

void test('the capture reads the newest navigation measure', async () => {
  const browser = await launchChrome('http://127.0.0.1:1');
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<p>no root</p>');
    await page.evaluate(() => {
      performance.measure('srl:navigation', { start: 0, detail: { failed: true, status: 500, reason: 'no data' } });
      performance.measure('srl:navigation', { start: 0, detail: { failed: false, status: 404, reason: 'no post' } });
    });
    const capture = await page.evaluate(
      captureRoot,
      'srl:navigation',
      '/unused',
      'test.clock',
      'data-srl-head',
      'srl:takeover',
    );
    assert.deepEqual(
      [capture.failed, capture.status, capture.reason],
      [false, 404, 'no post'],
    );
  } finally {
    await browser.close();
  }
});

void test('a refresh writes only beside the files of its own build', async () => {
  await withPlainFixture(async (build, outDir) => {
    await build(aboutStage('<app-root>about</app-root>'));
    const publicDir = join(outDir, 'public');
    const served = `${outDir}-served`;
    await cp(publicDir, served, { recursive: true });
    /** @param {string} servedDir @param {string[]} [routes] */
    const refresh = (servedDir, routes = ['/about']) =>
      refreshDocuments({ artifactRoot: outDir, servedDir, routes });

    await assert.rejects(refresh(publicDir), /is the artifact's own public\//u);
    await assert.rejects(refresh(served, ['/assets/x']), /\/assets\/x is not a plain path/u);
    await assert.rejects(refresh(served, ['/sw.js/x']), /would sit inside \/sw\.js/u);

    const fallback = await readFile(join(served, 'index.csr.html'), 'utf8');
    await writeFile(join(served, 'index.csr.html'), `${fallback}<!-- the next build -->`);
    await assert.rejects(refresh(served), /serves another build than/u);

    await writeFile(join(served, 'index.csr.html'), fallback);
    await assert.rejects(
      refreshDocuments({
        artifactRoot: outDir,
        servedDir: served,
        routes: ['/about'],
        record: join(served, 'record.json'),
        route: () => Promise.resolve(false),
      }),
      /a record cannot vouch for reads a route hook answers/u,
    );

    await writeFile(join(publicDir, 'index.csr.html'), `${fallback}<!-- edited -->`);
    await assert.rejects(refresh(served), /differs from the hash its report records/u);
  });
});

void test('the clock watcher flags a read of the wall clock and nothing else', async () => {
  const browser = await launchChrome('http://127.0.0.1:1');
  try {
    /** @param {string} expression */
    const evaluate = async (expression) => {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(watchClock, 'test.clock');
      await page.goto('data:text/html,<p>clock</p>');
      return page.evaluate((source) => {
        const value = /** @type {unknown} */ ((0, eval)(source));
        return { value, clock: /** @type {Record<symbol, unknown>} */ (globalThis)[Symbol.for('test.clock')] };
      }, expression);
    };

    for (const expression of [
      'new Date(0).getTime()',
      'Date.parse("2026-12-20")',
      'Date.UTC(2026, 11, 20)',
      'new (class extends Date {})(0).getTime()',
    ]) {
      assert.equal((await evaluate(expression)).clock, false, expression);
    }
    for (const expression of ['Date.now()', 'new Date().getTime()', 'Date()', 'new (class extends Date {})().getTime()']) {
      assert.equal((await evaluate(expression)).clock, true, expression);
    }
    assert.deepEqual(
      await evaluate(
        '[new Date(0) instanceof Date, new (class extends Date {})(0) instanceof Date, ' +
          'Object.prototype.toString.call(new Date(0)), Date.name, Date.length]',
      ),
      { value: [true, true, '[object Date]', 'Date', 7], clock: false },
      'a watched Date still behaves as Date',
    );
  } finally {
    await browser.close();
  }
});

/**
 * The example's session endpoint, answering that nobody is signed in.
 *
 * @type {PrerenderRoute}
 */
const signedOut = (_request, response, url) => {
  if (url.pathname !== '/auth/session') return Promise.resolve(false);
  response.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
  return Promise.resolve(true);
};

/**
 * The example's auth backend as an upstream, recording what the prerender asked. A
 * test changes `answer.body` to change what it says.
 */
async function signedOutUpstream() {
  /** @type {string[]} */
  const seen = [];
  const answer = { body: '{}' };
  const server = createServer((request, response) => {
    seen.push(`${request.method ?? ''} ${request.url ?? ''}`);
    response.writeHead(401, { 'Content-Type': 'application/json', Vary: 'Cookie' }).end(answer.body);
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    upstream: parseUpstream(`/auth/=http://127.0.0.1:${String(port)}`),
    seen,
    answer,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

void test("the example's /login prerenders through its upstream, and the application takes its document over", async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'example-prerender-'));
  const auth = await signedOutUpstream();
  /** @type {Awaited<ReturnType<typeof serveOrigin>> | undefined} */
  let origin;
  /** @type {import('puppeteer-core').Browser | undefined} */
  let browser;
  try {
    const app = (await apps()).find((candidate) => candidate.name === 'example');
    assert.ok(app !== undefined);
    const remotes = await Promise.all(
      ['billing', 'analytics'].map((name) =>
        buildRemoteArtifact({ app, name, outDir: join(temporary, name), release: RELEASE }),
      ),
    );
    const shell = await buildArtifact({
      app,
      outDir: join(temporary, 'shell'),
      release: RELEASE,
      remotes,
      documents: prerenderStage(['/login'], { upstreams: [auth.upstream] }),
    });

    assert.ok(auth.seen.includes('GET /auth/session'), 'the page read its session through the upstream');

    assert.deepEqual(
      shell.documents.map((document) => document.route),
      [null, '/', '/login'],
    );
    const publicDir = join(String(shell.root), 'public');
    const fallback = await readFile(join(publicDir, 'index.csr.html'), 'utf8');
    const login = await readFile(join(publicDir, 'login', 'index.html'), 'utf8');
    // The document's head is its own. It holds the stylesheet and names what the page
    // read, and its import map is the fallback's. ADR-0153.
    assert.equal(importMapOf(login), importMapOf(fallback));
    const stylesheet = /<link rel="stylesheet"[^>]*href="([^"]+)"/u.exec(fallback)?.[1];
    assert.ok(stylesheet !== undefined && !login.includes(`href="${stylesheet}"`));
    assert.ok(login.includes(`<style>${await readFile(join(publicDir, stylesheet), 'utf8')}</style>`));
    const hinted = hintsOf(login);
    for (const href of hintsOf(fallback)) assert.ok(hinted.includes(href), `${href} is still hinted`);
    assert.ok(hinted.some((href) => /^\/assets\/i18n\/en-[^/]+\.json$/u.test(href)), 'the locale is hinted');
    assert.ok(hinted.some((href) => /login-page[^/]*\.html$/u.test(href)), 'the page template is hinted');
    assert.ok(hinted.includes('/auth/session'), 'the session read is hinted');
    // The router's title replaced the fallback's, and remembers it. ADR-0157.
    const fallbackTitle = /<title>([^<]+)<\/title>/u.exec(fallback)?.[1];
    assert.ok(fallbackTitle !== undefined);
    assert.equal(
      /<title[^>]*>[^<]*<\/title>/u.exec(headOf(login))?.[0],
      `<title data-srl-head="${fallbackTitle}">Sign in — Meridian</title>`,
    );
    assert.match(login, /<app-root data-projects-content="">/u);
    assert.match(login, /<main [^>]*data-mounts-view="">\s*<login-page data-projects-content="">/u);
    // The page read the document's own language, not the machine's.
    assert.match(login, /<h1[^>]*><!--\?lit\$\d+\$-->Sign in<\/h1>/u);

    // Rendering the route again gives the served copy the same document, and leaves the
    // artifact alone. The artifact's own document is marked, and the mark would survive
    // takeover, so its absence shows that the page started on the fallback.
    const served = join(temporary, 'served');
    await cp(publicDir, served, { recursive: true });
    await writeFile(join(served, 'login', 'index.html'), 'an old document');
    const marked = login.replace('<app-root ', '<app-root data-old ');
    await writeFile(join(publicDir, 'login', 'index.html'), marked);
    const refreshed = await refreshDocuments({
      artifactRoot: String(shell.root),
      servedDir: served,
      routes: ['/login'],
      upstreams: [auth.upstream],
    });
    assert.deepEqual(refreshed, [
      {
        route: '/login',
        file: join(served, 'login', 'index.html'),
        rendered: true,
        reason: 'the record has no render of it',
        status: 200,
        error: null,
      },
    ]);
    /** @param {string} html lit names its markers at random in each page */
    const unmarked = (html) => html.replace(/lit\$\d+\$/gu, 'lit$');
    assert.equal(unmarked(await readFile(join(served, 'login', 'index.html'), 'utf8')), unmarked(login));
    assert.deepEqual(await readdir(join(served, 'login')), ['index.html'], 'no temporary file is left');
    assert.equal(await readFile(join(publicDir, 'login', 'index.html'), 'utf8'), marked);
    await writeFile(join(publicDir, 'login', 'index.html'), login);

    // With a record, the first refresh renders /login, and the next leaves it alone
    // while its read answers as before. ADR-0155.
    const record = join(temporary, 'render-record.json');
    const servedLogin = join(served, 'login', 'index.html');
    const refreshLogin = () =>
      refreshDocuments({
        artifactRoot: String(shell.root),
        servedDir: served,
        routes: ['/login'],
        upstreams: [auth.upstream],
        record,
      });
    /** @param {Awaited<ReturnType<typeof refreshDocuments>>} result */
    const outcome = (result) => result.map(({ rendered, reason }) => ({ rendered, reason }));

    assert.deepEqual(outcome(await refreshLogin()), [{ rendered: true, reason: 'the record has no render of it' }]);
    const entry = /** @type {import('../delivery/render-record.mjs').DocumentRecord} */ (
      JSON.parse(await readFile(record, 'utf8')).documents['/login']
    );
    assert.equal(entry.clock, false, 'starting the application reads no clock');
    assert.deepEqual(
      entry.reads.map((read) => read.href),
      ['/auth/session'],
    );

    await writeFile(servedLogin, 'left alone');
    auth.seen.length = 0;
    assert.deepEqual(outcome(await refreshLogin()), [{ rendered: false, reason: null }]);
    assert.equal(await readFile(servedLogin, 'utf8'), 'left alone');
    assert.deepEqual(auth.seen, ['GET /auth/session'], 'the check asked the read again, and no page loaded');

    auth.answer.body = '{"error":"expired"}';
    assert.deepEqual(outcome(await refreshLogin()), [{ rendered: true, reason: '/auth/session changed' }]);
    assert.match(await readFile(servedLogin, 'utf8'), /<login-page data-projects-content="">/u);
    auth.answer.body = '{}';

    // A route that fails keeps its document and its record entry, and the routes that
    // rendered are written. /sales sends a signed-out visitor to /login. ADR-0151.
    const servedSales = join(served, 'sales', 'index.html');
    await mkdir(join(served, 'sales'));
    await writeFile(servedSales, 'kept');
    const stale = { clock: false, reads: [{ href: '/auth/session', headers: {}, digest: 'stale' }] };
    const saved = /** @type {{ documents: Record<string, unknown> }} */ (JSON.parse(await readFile(record, 'utf8')));
    saved.documents['/sales'] = stale;
    await writeFile(record, JSON.stringify(saved));
    await writeFile(servedLogin, 'an old document');
    const mixed = await refreshDocuments({
      artifactRoot: String(shell.root),
      servedDir: served,
      routes: ['/login', '/sales'],
      upstreams: [auth.upstream],
      record,
    });
    assert.deepEqual(
      mixed.map(({ route, rendered, reason, error }) => ({ route, rendered, reason, error: error !== null })),
      [
        { route: '/login', rendered: true, reason: '/auth/session changed', error: false },
        { route: '/sales', rendered: false, reason: '/auth/session changed', error: true },
      ],
    );
    assert.match(String(mixed[1]?.error), /^it redirected to \/login, so it has no document of its own\./u);
    assert.match(await readFile(servedLogin, 'utf8'), /<login-page data-projects-content="">/u);
    assert.equal(await readFile(servedSales, 'utf8'), 'kept');
    assert.deepEqual(JSON.parse(await readFile(record, 'utf8')).documents['/sales'], stale);

    /** @type {string[]} */
    const requested = [];
    const documents = new Set([join(publicDir, 'index.csr.html'), join(publicDir, 'login', 'index.html')]);
    origin = await serveOrigin({
      mounts: [['/', publicDir]],
      fallback: join(publicDir, 'index.csr.html'),
      headers: (_pathname, file) => ({
        'Cache-Control': 'no-store',
        ...(documents.has(file) ? { 'Content-Security-Policy': shell.security.csp } : {}),
      }),
      route: (request, response, url) => {
        requested.push(`${url.pathname}${url.search}`);
        return signedOut(request, response, url);
      },
    });
    browser = await launchChrome(origin.url);

    const still = await browser.newPage();
    await still.setJavaScriptEnabled(false);
    await still.goto(`${origin.url}/login`, { waitUntil: 'load' });
    assert.equal(
      await still.evaluate(() => document.querySelectorAll('login-page form').length),
      1,
      'without JavaScript the document already shows the form',
    );

    const live = await browser.newPage();
    /** @type {string[]} */
    const thrown = [];
    live.on('pageerror', (error) => thrown.push(String(error)));

    // Once parsing ends, before any module runs, remember the page the document
    // carried and count every frame that paints without its form. ADR-0150.
    await live.evaluateOnNewDocument(() => {
      const watch = /** @type {{ carried?: Element | null, emptyFrames?: number }} */ (window);
      document.addEventListener('readystatechange', () => {
        if (document.readyState !== 'interactive') return;
        watch.carried = document.querySelector('login-page');
        watch.emptyFrames = 0;
        const sample = () => {
          if (document.querySelectorAll('login-page form').length === 0) {
            watch.emptyFrames = (watch.emptyFrames ?? 0) + 1;
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
    });

    requested.length = 0;
    await live.goto(`${origin.url}/login`, { waitUntil: 'load' });
    await live.waitForFunction(() => performance.getEntriesByName('srl:navigation').length > 0, {
      timeout: 15_000,
    });
    assert.deepEqual(
      await live.evaluate(() => {
        const watch = /** @type {{ carried?: Element | null, emptyFrames?: number }} */ (window);
        return {
          pages: document.querySelectorAll('login-page').length,
          forms: document.querySelectorAll('form').length,
          mains: document.querySelectorAll('app-root main').length,
          upgraded: document.querySelector('login-page') instanceof (customElements.get('login-page') ?? Object),
          carried: watch.carried !== null && document.querySelector('login-page') === watch.carried,
          emptyFrames: watch.emptyFrames,
          titles: document.head.querySelectorAll('title').length,
          // In the visitor's language, which may not be the document's.
          titled: document.title === `${document.querySelector('login-page h1')?.textContent ?? ''} — Meridian`,
        };
      }),
      { pages: 1, forms: 1, mains: 1, upgraded: true, carried: true, emptyFrames: 0, titles: 1, titled: true },
      'the router keeps the carried page, and takeover replaces its render instead of adding to it',
    );
    assert.deepEqual(thrown, []);
    // The origin sends `no-store`, so a hint the page's own request didn't match would
    // show here as a second request.
    assert.deepEqual(
      hinted.map((href) => [href, requested.filter((url) => url === href).length]),
      hinted.map((href) => [href, 1]),
    );
  } finally {
    await browser?.close();
    await origin?.close();
    auth.close();
    await rm(temporary, { recursive: true, force: true });
  }
});
