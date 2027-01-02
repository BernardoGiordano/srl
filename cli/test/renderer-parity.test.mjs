/**
 * The same pages in both renderers. ADR-0166.
 *
 * Chrome is the reference. The fixture holds every element of the collection in its usual
 * states, and pages that ask the platform one question for each case. A page rendered in
 * Node has to be the document Chrome gives, with the same head, hints, record and status.
 *
 * `GAPS` lists where it isn't, and what that costs a page. A case that differs and isn't
 * listed fails, and so does a listed one that no longer differs.
 */

import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

import { elementsManifestText } from '../../tools/delivery/package-elements.mjs';
import { fallbackDocument } from '../delivery/artifact-report.mjs';
import { buildArtifact, fallbackStage } from '../delivery/build.mjs';
import { renderDocuments } from '../delivery/prerender.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { serveArtifact } from '../server/host.mjs';
import { api, asked } from './support/parity-api.mjs';

/** @import { AddressInfo } from 'node:net' */
/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { RouteOutcome } from '../delivery/prerender.mjs' */

const FIXTURE = join(REPO, 'cli/test/fixtures/artifact-parity');

/** The pages of the collection, which are all but the one that shows a probe's answers. */
const COLLECTION = (await readdir(join(FIXTURE, 'src/pages')))
  .filter((file) => file.endsWith('-page.html') && file !== 'probes-page.html')
  .map((file) => `/${file.slice(0, -'-page.html'.length)}`);

const PROBES = ['/address', '/controls', '/cookies', '/dom', '/globals', '/hash', '/reads'];

/** @param {string} href */
const left = (href) => `it left for ${href}, so it has no document of its own.`;

/** The pages without a document, and why. @type {Record<string, string>} */
const REFUSED = {
  '/leave-by-assign': left('https://idp.example/authorize?state=1#x'),
  '/leave-by-replace': left('http://127.0.0.1/auth/login?next=%2F'),
  '/leave-by-href': left('http://idp.example/'),
  '/leave-by-part': left('http://127.0.0.1/leave-by-part?a'),
  '/leave-by-reload': left('http://127.0.0.1/leave-by-reload'),
  '/moved': 'it redirected to /topbar, so it has no document of its own.',
  '/broken': 'its navigation failed, because the order is gone.',
};

/** What a page may look for that only a page on a screen has. */
const ABSENT = [
  'Audio', 'CSS.supports', 'DOMParser', 'DOMRect', 'FileReader', 'HTMLFormControlsCollection', 'NodeList', 'Notification', 'Path2D',
  'Range', 'SharedWorker', 'Worker', 'XMLHttpRequest', 'XMLSerializer', 'alert', 'caches', 'getSelection', 'indexedDB', 'navigation',
  'open', 'screen.width', 'visualViewport', 'document.createAttribute', 'document.createEvent', 'document.createRange',
  'document.elementFromPoint', 'document.execCommand', 'document.fonts', 'document.implementation', 'document.startViewTransition',
  'document.styleSheets', 'navigator.clipboard', 'navigator.geolocation', 'navigator.locks', 'navigator.mediaDevices',
  'navigator.platform', 'navigator.sendBeacon', 'navigator.serviceWorker', 'navigator.storage', 'Element.prototype.animate',
  'Element.prototype.checkVisibility', 'Element.prototype.requestFullscreen', 'Element.prototype.setHTMLUnsafe',
  'Element.prototype.setPointerCapture', 'HTMLCanvasElement.prototype.getContext', 'HTMLElement.prototype.attachInternals',
  'HTMLFormElement.prototype.requestSubmit',
];

/**
 * Where a page rendered in Node differs, and what that costs it. With `hides`, only what it
 * matches may differ, and the rest of the case must be the same.
 *
 * @type {Array<{ effect: string, cases: readonly string[], hides?: RegExp }>}
 */
const GAPS = [
  {
    effect: 'Nothing is laid out. An open panel is placed as if its anchor were empty, and again once the page is live.',
    cases: [
      '/combobox: open',
      '/combobox: open on several, the chosen ones hidden',
      '/combobox: open with an expanded option',
      '/combobox: open on nothing',
      '/combobox: open on nothing, in its own words',
      '/filter: open',
      '/table: columns to choose, open',
    ],
    hides: /(?<= popover="manual" )style="position: fixed;[^"]*"/gu,
  },
  {
    effect: 'An inline style keeps the text a component wrote. A browser drops a value it can’t parse and rewrites others.',
    cases: ['/dom: a style a browser rewrites'],
  },
  {
    effect: 'A list of nodes holds what was there when the page asked for it.',
    cases: ['/dom: a list of nodes follows what changes'],
  },
  {
    effect: 'A page that asks a field whether it is valid fails.',
    cases: ['/controls: validity'],
  },
  {
    effect: 'A read resolves once its whole answer is there, so a page that waits for an endless one never settles.',
    cases: ['/reads: an answer without an end'],
  },
  {
    effect: 'A page that uses one of these fails, and its error names it.',
    cases: ABSENT.map((name) => `/globals: ${name}`),
  },
];

/** @type {string} */
let temporary;
/** @type {string} */
let root;
/** @type {ReturnType<typeof parseUpstream>[]} */
let upstreams;
/** @type {RouteOutcome[]} */
let chrome;
/** @type {RouteOutcome[]} */
let node;

/** A port nothing listens on. */
async function closedPort() {
  const server = createServer();
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {AddressInfo} */ (server.address());
  await new Promise((resolve) => server.close(resolve));
  return port;
}

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'renderer-parity-'));
  // A copy in the repository, because a build refuses modules under a test directory.
  const dir = await mkdtemp(join(REPO, '.artifact-parity-'));
  root = join(temporary, 'artifact');
  /** @type {ShellArtifactReport} */
  let report;
  try {
    await cp(FIXTURE, dir, { recursive: true });
    report = await buildArtifact({
      app: { name: 'artifact-parity', dir },
      outDir: root,
      release: { commit: '0'.repeat(40), sourceDateEpoch: 0 },
      documents: fallbackStage,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await new Promise((resolve) => {
    api.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  upstreams = [
    parseUpstream(`/api/=http://127.0.0.1:${String(/** @type {AddressInfo} */ (api.address()).port)}`),
    parseUpstream(`/down/=http://127.0.0.1:${String(await closedPort())}`),
  ];
  const artifact = { ...report, root, fallback: fallbackDocument(report) };
  /** @param {'chrome' | 'node'} renderer */
  const render = (renderer) =>
    renderDocuments([...COLLECTION, ...PROBES, ...Object.keys(REFUSED)], artifact, {
      renderer,
      upstreams,
      recordReads: true,
      concurrency: 4,
      timeout: 20_000,
    });
  [chrome, node] = await Promise.all([render('chrome'), render('node')]);
});

after(async () => {
  api.closeAllConnections();
  api.close();
  await rm(temporary, { recursive: true, force: true });
});

const CASE = /<section data-case="([^"]+)"[^>]*>([\s\S]*?)<\/section>/gu;

/**
 * A page as its cases by name, and the document around them.
 *
 * @param {RouteOutcome | undefined} outcome
 */
function partsOf(outcome) {
  assert.ok(outcome !== undefined);
  assert.equal(outcome.error, null, outcome.route);
  // lit names its markers at random in each page.
  const html = outcome.html.replace(/lit\$\d+\$/gu, 'lit$');
  return {
    around: html.replace(CASE, ''),
    cases: new Map([...html.matchAll(CASE)].map(([, name, drawn]) => [`${outcome.route}: ${String(name)}`, String(drawn)])),
  };
}

const gapOf = new Map(GAPS.flatMap((gap) => gap.cases.map((name) => [name, gap])));

for (const route of [...COLLECTION, ...PROBES]) {
  void test(`${route} is the same page in both renderers`, () => {
    /** @param {readonly RouteOutcome[]} outcomes */
    const pageIn = (outcomes) => outcomes.find((outcome) => outcome.route === route);
    const [expected, actual] = [partsOf(pageIn(chrome)), partsOf(pageIn(node))];
    assert.ok(expected.cases.size > 0, 'the page has cases');
    assert.deepEqual([...actual.cases.keys()], [...expected.cases.keys()]);

    for (const [name, drawn] of expected.cases) {
      const other = String(actual.cases.get(name));
      const gap = gapOf.get(name);
      if (gap === undefined) {
        assert.equal(other, drawn, name);
        continue;
      }
      assert.notEqual(other, drawn, `${name} is the same by now, so take it out of GAPS`);
      if (gap.hides !== undefined) assert.equal(other.replace(gap.hides, ''), drawn.replace(gap.hides, ''), name);
    }

    assert.equal(actual.around, expected.around, 'the head, its hints and the rest of the document');
    assert.equal(pageIn(node)?.status, pageIn(chrome)?.status);
    assert.deepEqual(pageIn(node)?.record, pageIn(chrome)?.record);
  });
}

void test('every gap names a case', () => {
  const drawn = new Set(chrome.filter(({ error }) => error === null).flatMap((outcome) => [...partsOf(outcome).cases.keys()]));
  assert.deepEqual([...gapOf.keys()].filter((name) => !drawn.has(name)), []);
});

void test('both renderers say why a page has no document', () => {
  for (const outcomes of [chrome, node]) {
    assert.deepEqual(
      outcomes
        .filter(({ route }) => route in REFUSED)
        // A browser words its console its own way.
        .map(({ route, html, status, error }) => ({ route, html, status, error: error?.split(' The console logged:')[0] })),
      Object.entries(REFUSED).map(([route, error]) => ({ route, html: null, status: null, error })),
    );
  }
});

void test('no read reaches a site a redirect names, and no upstream sees a write', () => {
  assert.ok(asked.some(({ url }) => url === '/api/elsewhere'));
  assert.deepEqual(asked.filter(({ url }) => url === '/api/secret'), []);
  assert.deepEqual([...new Set(asked.map(({ method }) => method))].sort(), ['GET', 'HEAD']);
});

void test('the pages hold every element of the collection, with every input it has', async () => {
  const markup = (await Promise.all(COLLECTION.map((route) => readFile(join(FIXTURE, `src/pages${route}-page.html`), 'utf8')))).join('\n');
  /** The inputs each element is given somewhere, in the spelling of an attribute. @type {Map<string, Set<string>>} */
  const given = new Map();
  for (const [, tag, attributes] of markup.matchAll(/<(ui-[a-z-]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*>/gu)) {
    const inputs = given.get(String(tag)) ?? new Set();
    given.set(String(tag), inputs);
    for (const [, name] of String(attributes).matchAll(/\s([^\s=>]+)(?:="[^"]*")?/gu)) inputs.add(String(name).replace(/^\[\.?\??|\]$/gu, ''));
  }

  const manifest = /** @type {{ modules: Array<{ path: string, declarations: Array<{ tagName?: string, members?: Array<{ name: string }>, attributes?: Array<{ name: string, fieldName?: string }> }> }> }} */ (
    JSON.parse(await elementsManifestText())
  );
  const elements = manifest.modules.flatMap(({ declarations }) => declarations).filter(({ tagName }) => tagName?.startsWith('ui-') === true);
  assert.ok(elements.length > 15);

  /** @type {string[]} */
  const missing = [];
  for (const { tagName = '', members = [], attributes = [] } of elements) {
    const inputs = given.get(tagName);
    if (inputs === undefined) {
      missing.push(tagName);
      continue;
    }
    const spelled = new Map(members.map(({ name }) => [name, [name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)]]));
    for (const { name, fieldName } of attributes) spelled.set(fieldName ?? name, [...(spelled.get(fieldName ?? name) ?? []), name]);
    for (const [name, spellings] of spelled) if (!spellings.some((one) => inputs.has(one))) missing.push(`${tagName} ${name}`);
  }
  assert.deepEqual(missing, []);
});

/* ── What a host answers ───────────────────────────────────────────────── */

/**
 * Serve the fixture with a page for each request, and visit it.
 *
 * @param {import('node:test').TestContext} t
 * @param {(visit: (path: string, visitor?: { method?: string, cookie?: string }) => Promise<{ status: number, location: string | null, cookies: string[], html: string }>, logged: () => string[]) => Promise<void>} body
 */
async function withHost(t, body) {
  const log = t.mock.method(console, 'error', () => {});
  const site = await serveArtifact({ artifactRoot: root, origin: 'https://shop.example', upstreams, render: true, threads: 1 });
  try {
    await body(
      async (path, { method = 'GET', cookie = '' } = {}) => {
        const response = await fetch(`${site.url}${path}`, { method, redirect: 'manual', headers: { accept: 'text/html', cookie } });
        return {
          status: response.status,
          location: response.headers.get('location'),
          cookies: response.headers.getSetCookie(),
          html: await response.text(),
        };
      },
      () => log.mock.calls.map(({ arguments: [line] }) => String(line)),
    );
  } finally {
    await site.close();
  }
}

void test('a visitor gets the cookies their page was given, and nobody else does', async (t) => {
  await withHost(t, async (visit) => {
    const [ada, other] = await Promise.all([visit('/cookies', { cookie: 'session=ada; seen=1' }), visit('/topbar')]);
    const said = new Map([...ada.html.matchAll(CASE)].map(([, name, drawn]) => [name, String(drawn).replace(/<!--.*?-->/gu, '')]));
    assert.equal(said.get('a visitor without cookies'), '"session=ada; seen=1"', 'what the visitor sent');
    assert.equal(said.get('an answer renews it'), '["seen=1; session=2","seen=1"]', 'the next read sends what the last one set');
    assert.deepEqual(ada.cookies, [
      'session=1; Path=/',
      'session=2; Path=/; HttpOnly',
      'inner=1; Path=/api/deep',
      'session=3; Path=/api/deep',
      'session=; Path=/; Max-Age=0',
    ]);
    assert.deepEqual(other.cookies, []);

    // The API has renewed the session, whatever becomes of the page.
    const moved = await visit('/moved');
    assert.deepEqual([moved.status, moved.location, moved.cookies], [302, '/topbar', ['session=moved; Path=/']]);
    const broken = await visit('/broken');
    assert.deepEqual([broken.status, broken.cookies], [500, ['session=broken; Path=/']]);
    assert.deepEqual((await visit('/broken', { method: 'HEAD' })).cookies, ['session=broken; Path=/']);
  });
});

void test('a page that leaves gives its visitor the application, and no address to follow', async (t) => {
  await withHost(t, async (visit, logged) => {
    for (const route of Object.keys(REFUSED).filter((one) => one.startsWith('/leave-'))) {
      const { status, location, html } = await visit(route);
      assert.deepEqual([status, location], [200, null], route);
      assert.match(html, /<app-root><\/app-root>/u, route);
      assert.doesNotMatch(html, /idp\.example|auth\/login/u, route);
    }
    assert.deepEqual(logged().slice(0, 2), [
      'render: /leave-by-assign: it left for https://idp.example, and the browser takes it there.',
      'render: /leave-by-replace: it left for https://shop.example, and the browser takes it there.',
    ]);
  });
});

void test('an open dialog leaves no scroll lock on the document', async (t) => {
  await withHost(t, async (visit) => {
    const { html } = await visit('/dialog');
    assert.match(html, /<dialog data-ui-part="dialog"[^>]* open=""/u);
    const [written = ''] = /<html[^>]*>/u.exec(html) ?? [];
    assert.match(written, / style="color-scheme: light;"/u);
    assert.doesNotMatch(written, /overflow/u);
  });
});
