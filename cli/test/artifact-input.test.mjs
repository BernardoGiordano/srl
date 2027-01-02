/**
 * What a visitor does on a prerendered page before it is live, on a built artifact.
 *
 * The browser suite drives the same rules over markup it mounts. This one uses real
 * clicks and real keys on every supported engine, because engines differ in what they
 * keep of a control nobody has answered yet. ADR-0161.
 *
 * Each visit holds back the scripts, the library or the record's data, so the input lands
 * while the page is still carried.
 */

import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildArtifact } from '../delivery/build.mjs';
import { prerenderStage } from '../delivery/prerender.mjs';
import { REPO } from '../layout.mjs';
import { serveOrigin } from '../origin/index.mjs';
import { ENGINES, launchEngine } from './support/journey/engines.mjs';

/** One build and three browsers don't fit the default timeout. */
const TIMEOUT_MS = 180_000;

const RELEASE = {
  commit: '0000000000000000000000000000000000000000',
  sourceDateEpoch: 0,
};

/** The chunk with the rules for a rendered page, which only its document asks for. ADR-0169. */
const RULES = /^\/assets\/carried-/u;
const RULES_URL = '**/assets/carried-*';

/** A promise and the function that settles it. */
function gate() {
  /** @type {() => void} */
  let open = () => undefined;
  const opened = new Promise((resolve) => {
    open = () => {
      resolve(undefined);
    };
  });
  return { opened, open };
}

/**
 * The artifact on an origin that waits for a visit's gates.
 *
 * @typedef {{
 *   url: string,
 *   deleted: string[],
 *   read: string[],
 *   loads: string[],
 *   scripts: string[],
 *   names: Record<string, string>,
 *   hold: (what: 'scripts' | 'library' | 'data') => () => void,
 *   close: () => Promise<void>,
 * }} Site
 */

/** @returns {Promise<Site>} */
async function stageSite() {
  // A copy, because a build refuses modules under a test directory.
  const dir = await mkdtemp(join(REPO, '.artifact-input-'));
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-input-'));
  /** @type {Record<string, string>} */
  const names = {};
  /** @type {string[]} */
  const deleted = [];
  /** @type {string[]} */
  const read = [];
  /** @type {string[]} */
  const loads = [];
  /** @type {string[]} */
  const scripts = [];
  /** @type {{ scripts: Promise<unknown>, library: Promise<unknown>, data: Promise<unknown> }} */
  const gates = { scripts: Promise.resolve(), library: Promise.resolve(), data: Promise.resolve() };

  /** @type {import('../delivery/chrome-renderer.mjs').PageRoute} */
  const api = async (request, response, url) => {
    if (url.pathname.startsWith('/posts/')) loads.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith('.js')) {
      scripts.push(url.pathname);
      await gates.scripts;
      if (!RULES.test(url.pathname)) await gates.library;
    }
    if (!url.pathname.startsWith('/api/posts/')) return false;
    const id = url.pathname.slice('/api/posts/'.length);
    if (request.method === 'DELETE') {
      deleted.push(id);
      response.writeHead(204).end();
      return true;
    }
    read.push(id);
    await gates.data;
    response.writeHead(200, { 'Content-Type': 'text/plain' }).end(names[id] ?? `The ${id} post`);
    return true;
  };

  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-routes'), dir, { recursive: true });
    const outDir = join(temporary, 'output');
    const report = await buildArtifact({
      app: { name: 'artifact-routes', dir },
      outDir,
      release: RELEASE,
      documents: prerenderStage(['/posts/hello'], { route: api }),
    });
    const publicDir = join(outDir, 'public');
    const origin = await serveOrigin({
      mounts: [['/', publicDir]],
      fallback: join(publicDir, 'index.csr.html'),
      /** @returns {Record<string, string>} */
      headers: (_pathname, file) => ({
        'Cache-Control': 'no-store',
        ...(file.endsWith('.html') ? { 'Content-Security-Policy': report.security.csp } : {}),
      }),
      route: api,
    });
    return {
      url: origin.url,
      deleted,
      read,
      loads,
      scripts,
      names,
      hold: (what) => {
        const { opened, open } = gate();
        gates[what] = opened;
        return open;
      },
      close: async () => {
        await origin.close();
        await rm(temporary, { recursive: true, force: true });
      },
    };
  } catch (cause) {
    await rm(temporary, { recursive: true, force: true });
    throw cause;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * What the page says now. `heard` is what its handlers were told, and `losses` the marks
 * the takeover left.
 *
 * @param {import('playwright').Page} page
 */
function reading(page) {
  return page.evaluate(() => ({
    title: document.querySelector('post-page h1')?.textContent,
    heard: document.querySelector('post-page output')?.textContent,
    note: /** @type {HTMLInputElement | null} */ (document.querySelector('[name="note"]'))?.value,
    tone: /** @type {HTMLSelectElement | null} */ (document.querySelector('[name="tone"]'))?.value,
    focused: document.activeElement?.getAttribute('name') ?? null,
    losses: performance
      .getEntriesByName('srl:takeover', 'mark')
      .map((mark) => /** @type {{ detail: { message: string } }} */ (/** @type {unknown} */ (mark)).detail.message),
  }));
}

/**
 * Wait until the router has settled at `path` and every repeat has run.
 *
 * @param {import('playwright').Page} page
 * @param {string} path
 */
async function liveAt(page, path) {
  await page.waitForFunction(
    (pathname) =>
      performance
        .getEntriesByName('srl:navigation', 'measure')
        .some((entry) => {
          const { detail } = /** @type {{ detail: { url: string, failed: boolean } }} */ (/** @type {unknown} */ (entry));
          return !detail.failed && new URL(detail.url).pathname === pathname;
        }),
    path,
  );
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, 100);
      }),
  );
}

const HEARD_NOTHING = 'note , tone , searched ';

void test('what a visitor does on a prerendered page stays with its record', { timeout: TIMEOUT_MS }, async (t) => {
  const site = await stageSite();
  try {
    for (const engine of ENGINES) {
      const browser = await launchEngine(engine);
      const page = await browser.newPage();
      /** @type {string[]} */
      const thrown = [];
      page.on('pageerror', (error) => thrown.push(String(error)));
      const visit = async () => {
        site.deleted.length = 0;
        site.read.length = 0;
        site.loads.length = 0;
        site.scripts.length = 0;
        await page.goto(`${site.url}/posts/hello`, { waitUntil: 'commit' });
        await page.waitForSelector('post-page select');
      };
      /** The router answers links, and its entry waits for the record. */
      const entering = async () => {
        while (site.read.length === 0) await page.waitForTimeout(20);
      };

      await t.test(`${engine.title}: a held Delete never reaches the next record`, async () => {
        const answer = site.hold('data');
        await visit();
        await entering();
        await page.click('post-page button');
        await page.fill('[name="note"]', 'for hello');
        await page.click('post-page a');
        await page.waitForURL('**/posts/world');
        answer();
        await liveAt(page, '/posts/world');

        const after = await reading(page);
        assert.deepEqual(site.deleted, []);
        assert.equal(after.title, 'The world post');
        assert.equal(after.heard, HEARD_NOTHING);
        assert.equal(after.note, '');
        assert.deepEqual(after.losses, [
          "The visitor's click on <button> in <post-page> was not repeated, because the page now shows something else.",
          "The visitor's edit on <input> in <post-page> was not repeated, because the page now shows something else.",
        ]);
      });

      await t.test(`${engine.title}: a click is repeated once on its own record`, async () => {
        const answer = site.hold('data');
        await visit();
        await entering();
        await page.click('post-page button');
        await page.click('post-page button');
        assert.deepEqual(site.deleted, []);
        answer();
        await liveAt(page, '/posts/hello');
        assert.deepEqual(site.deleted, ['hello']);
        assert.deepEqual((await reading(page)).losses, []);
      });

      await t.test(`${engine.title}: a page whose record changed since its render answers no click`, async () => {
        const answer = site.hold('data');
        await visit();
        await entering();
        await page.click('post-page button');
        site.names.hello = 'Another post';
        answer();
        await liveAt(page, '/posts/hello');
        delete site.names.hello;
        assert.deepEqual(site.deleted, []);
        assert.equal((await reading(page)).losses.length, 1);
      });

      await t.test(`${engine.title}: fields changed before the first script keep their values`, async () => {
        const start = site.hold('scripts');
        await visit();
        await page.click('[name="note"]');
        await page.keyboard.type('jünger');
        await page.selectOption('[name="tone"]', 'formal');
        await page.focus('[name="note"]');
        start();
        await liveAt(page, '/posts/hello');

        const after = await reading(page);
        assert.deepEqual(
          { note: after.note, tone: after.tone, heard: after.heard, focused: after.focused, losses: after.losses },
          {
            note: 'jünger',
            tone: 'formal',
            heard: 'note jünger, tone formal, searched ',
            focused: 'note',
            losses: [],
          },
        );
        await page.keyboard.type('!');
        assert.equal((await reading(page)).note, 'jünger!', 'the caret is where the visitor left it');
      });

      await t.test(`${engine.title}: Enter submits once the page is live, without a reload`, async () => {
        const answer = site.hold('data');
        await visit();
        await entering();
        await page.click('[name="note"]');
        await page.keyboard.type('ada');
        await page.keyboard.press('Enter');
        answer();
        await liveAt(page, '/posts/hello');
        assert.equal((await reading(page)).heard, 'note ada, tone , searched ada');
        assert.deepEqual(site.loads, ['/posts/hello'], 'the document was asked once');
        assert.equal(new URL(page.url()).search, '');
      });

      await t.test(`${engine.title}: a click before the library has arrived is repeated`, async () => {
        const arrive = site.hold('library');
        await visit();
        await page.waitForFunction(() => Symbol.for('srl.takeover') in globalThis);
        await page.click('post-page button');
        await page.click('[name="note"]');
        await page.keyboard.type('ada');
        await page.keyboard.press('Enter');
        arrive();
        await liveAt(page, '/posts/hello');

        const after = await reading(page);
        assert.deepEqual(site.deleted, ['hello']);
        assert.equal(after.heard, 'note ada, tone , searched ada');
        assert.deepEqual(after.losses, []);
        assert.deepEqual(site.loads, ['/posts/hello'], 'the document was asked once');
      });

      await t.test(`${engine.title}: only a rendered page asks for the rules, and it asks once`, async () => {
        await visit();
        await liveAt(page, '/posts/hello');
        assert.equal(site.scripts.filter((path) => RULES.test(path)).length, 1);

        site.scripts.length = 0;
        await page.goto(`${site.url}/posts/world`);
        await liveAt(page, '/posts/world');
        assert.ok(site.scripts.length > 0);
        assert.deepEqual(site.scripts.filter((path) => RULES.test(path)), []);
      });

      await t.test(`${engine.title}: a page whose rules never arrive still goes live`, async () => {
        await page.route(RULES_URL, (route) => route.abort());
        await visit();
        await liveAt(page, '/posts/hello');
        await page.unroute(RULES_URL);
        await page.click('post-page button');
        await page.waitForTimeout(50);
        assert.deepEqual(site.deleted, ['hello']);
      });

      assert.deepEqual(thrown, [], engine.title);
      await browser.close();
    }
  } finally {
    await site.close();
  }
});
