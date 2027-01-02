/**
 * A page may hold any text in any node, and its document may hold only what the page held.
 * Both renderers follow one rule. ADR-0170.
 */

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, before } from 'node:test';

import { fallbackDocument } from '../delivery/artifact-report.mjs';
import { buildArtifact, fallbackStage } from '../delivery/build.mjs';
import { elementsOf } from '../delivery/document-reader.mjs';
import { prerenderStage, renderDocuments } from '../delivery/prerender.mjs';
import { refreshDocuments } from '../delivery/refresh-documents.mjs';
import { REPO } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { createRenderer } from '../server/renderer.mjs';

/** @import { ShellArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { RouteOutcome } from '../delivery/prerender.mjs' */

/** An element no page of the fixture has, so one in a document came from a text. */
const IMAGE = '<img src=x>';

/** @param {string} where */
const comment = (where) => `a comment in ${where} that a browser would end early and read on as markup`;
/** @param {string} where */
const text = (where) => `text in ${where} that a browser would read as markup`;

const PAGE = 'the <section> of <written-page>';

/**
 * The nodes that can't be written with a text, and what the error says of each.
 *
 * @type {ReadonlyArray<[node: string, text: string, refusal: string]>}
 */
const REFUSED = [
  ['comment', `-->${IMAGE}`, comment(PAGE)],
  ['comment', `--!>${IMAGE}`, comment(PAGE)],
  ['comment', `>${IMAGE}`, comment(PAGE)],
  ['comment', `->${IMAGE}`, comment(PAGE)],
  // It reads as a comment, an image and a comment, which are written as the same text again.
  ['comment', '--><img src="x"><!--', comment(PAGE)],
  ['comment-in-template', `-->${IMAGE}`, comment('the <template> of <written-page>')],
  // The form has a field named `firstChild` and one named `nextSibling`.
  ['comment-in-form', `-->${IMAGE}`, comment('the <form> of <written-page>')],
  ['comment-in-svg-title', `-->${IMAGE}`, comment('the <title> of <written-page>')],
  ['comment-in-moved-title', `</title>${IMAGE}`, comment('the <title> of <written-page>')],
  ['comment-in-select-title', `</title>${IMAGE}`, comment('the <title> of <written-page>')],
  ...['style', 'iframe', 'xmp', 'noembed', 'noframes', 'noscript'].map(
    (name) => /** @type {[string, string, string]} */ ([name, `</${name}>${IMAGE}`, text(`the <${name}> of <written-page>`)]),
  ),
  ['style-in-template', `</style>${IMAGE}`, text('the <style> of <written-page>')],
  ['style-in-svg', IMAGE, text('the <style> of <written-page>')],
  ['style-by-lit', `</style>${IMAGE}`, text('the <style> of <written-page>')],
  // A browser without scripts reads what a `<noscript>` holds.
  ['noscript', IMAGE, text('the <noscript> of <written-page>')],
  // Nothing ends it, so it holds the rest of the document.
  ['plaintext', 'a', text('the <plaintext> of <written-page>')],
  // A tag's name starts with a letter, so this one reads as text.
  ['odd-name', 'a', `a <_a> in ${PAGE} that a browser would read as something else`],
  ['shadow-root', 'a', 'a <template> in the <div> of <written-page> that a browser would read as something else'],
];

/** The nodes that hold a text safely, each with texts that are trouble in another. */
const ADMITTED = /** @type {const} */ ([
  ...['text', 'attribute', 'textarea', 'title', 'pre', 'style-of-svg', 'noscript-by-lit'].flatMap((node) =>
    [`-->${IMAGE}`, `</style>${IMAGE}`, `"></textarea></title></pre></noscript>${IMAGE}`, '\n\r\na\r\0&amp;'].map((one) => [node, one]),
  ),
  ['comment', 'a > b -- c - <!-- <img>'],
  ['comment', '?lit$1$'],
  ['comment', ''],
  ['comment-in-svg-title', `</title>${IMAGE}`],
  ['style', 'a > b::after { content: "<b>&amp;"; }\r\n'],
  ['style-by-lit', 'a > b { color: red }'],
  ['noframes', 'a'],
  ...['row-in-table', 'block-in-paragraph', 'link-in-link', 'form-in-form'].map((node) => [node, `-->${IMAGE}`]),
]);

/** Each case's route, by the place of its text in the API. */
const TEXTS = [...REFUSED.map(([, one]) => one), ...ADMITTED.map(([, one]) => String(one))];
const refusedRoutes = REFUSED.map(([node], at) => `/written/${node}/${String(at)}`);
const admittedRoutes = ADMITTED.map(([node], at) => `/written/${String(node)}/${String(REFUSED.length + at)}`);

const api = createServer((request, response) => {
  const found = TEXTS[Number(/^\/api\/texts\/(\d+)$/u.exec(String(request.url))?.[1])];
  response.writeHead(found === undefined ? 404 : 200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(found);
});

/** @type {string} */
let temporary;
/** @type {string} */
let root;
/** @type {ShellArtifactReport} */
let report;
/** @type {ReturnType<typeof parseUpstream>[]} */
let upstreams;
/** @type {Record<'chrome' | 'node', RouteOutcome[]>} */
let outcomes;

const artifact = () => ({ ...report, root, fallback: fallbackDocument(report) });

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'read-back-'));
  root = join(temporary, 'artifact');
  // A copy in the repository, because a build refuses modules under a test directory.
  const dir = await mkdtemp(join(REPO, '.artifact-read-back-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-routes'), dir, { recursive: true });
    report = await buildArtifact({
      app: { name: 'artifact-routes', dir },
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
  const { port } = /** @type {import('node:net').AddressInfo} */ (api.address());
  upstreams = [parseUpstream(`/api/=http://127.0.0.1:${String(port)}`)];

  /** @param {'chrome' | 'node'} renderer */
  const render = (renderer) =>
    renderDocuments([...refusedRoutes, ...admittedRoutes], artifact(), { renderer, upstreams, concurrency: 4, timeout: 20_000 });
  const [chrome, node] = await Promise.all([render('chrome'), render('node')]);
  outcomes = { chrome, node };
});

after(async () => {
  api.closeAllConnections();
  api.close();
  await rm(temporary, { recursive: true, force: true });
});

/** How many images a document has, for a browser with scripts or without. @param {string} html */
const imagesIn = (html) => elementsOf(html).filter(({ tagName }) => tagName === 'img').length;

for (const renderer of /** @type {const} */ (['chrome', 'node'])) {
  void test(`${renderer}: a text that would be markup in a document fails its page`, () => {
    assert.deepEqual(
      outcomes[renderer].slice(0, REFUSED.length).map(({ route, html, error }) => ({ route, html, error })),
      REFUSED.map(([, , refusal], at) => ({ route: refusedRoutes[at], html: null, error: `its render holds ${refusal}.` })),
    );
  });

  void test(`${renderer}: a text a document can hold is in it as text`, () => {
    for (const { route, html, error } of outcomes[renderer].slice(REFUSED.length)) {
      assert.equal(error, null, route);
      assert.equal(imagesIn(html), 0, `${route} has the text as markup`);
    }
  });

  void test(`${renderer}: a build and a refresh say which node it is, and a refresh keeps the old document`, async () => {
    const [bad = '', style = ''] = [refusedRoutes[0], refusedRoutes[REFUSED.findIndex(([node]) => node === 'style')]];
    const good = admittedRoutes[0] ?? '';
    const options = { renderer, upstreams };
    await assert.rejects(Promise.resolve(prerenderStage([bad, style], options)(artifact())), {
      message:
        `prerender: ${bad}: its render holds ${comment(PAGE)}.\n` +
        `prerender: ${style}: its render holds ${text('the <style> of <written-page>')}.`,
    });

    const served = join(temporary, `served-${renderer}`);
    await cp(join(root, 'public'), served, { recursive: true });
    const document = join(served, bad, 'index.html');
    await mkdir(dirname(document), { recursive: true });
    await writeFile(document, 'the old document');
    const refreshed = await refreshDocuments({ artifactRoot: root, servedDir: served, routes: [bad, good], ...options });
    assert.deepEqual(refreshed.map(({ rendered, error }) => ({ rendered, error })), [
      { rendered: false, error: `its render holds ${comment(PAGE)}.` },
      { rendered: true, error: null },
    ]);
    assert.equal(await readFile(document, 'utf8'), 'the old document');
  });
}

void test('both renderers write the same document around every text', () => {
  /** @param {RouteOutcome[]} rendered lit names its markers at random in each page */
  const written = (rendered) => rendered.map(({ route, html }) => [route, html?.replace(/lit\$\d+\$/gu, 'lit$')]);
  assert.deepEqual(written(outcomes.node), written(outcomes.chrome));
});

void test('a server answers such a page with the fallback and a 500, and only its log says why', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const renderer = await createRenderer({ artifactRoot: root, upstreams, threads: 1 });
  /** @param {string} route */
  const visit = async (route) => {
    const response = await renderer.respond(new Request(`https://shop.example${route}`));
    return { status: response.status, headers: JSON.stringify([...response.headers, response.statusText]), html: await response.text() };
  };
  try {
    for (const [at, [, , refusal]] of REFUSED.entries()) {
      const route = String(refusedRoutes[at]);
      logged.mock.resetCalls();
      const { status, headers, html } = await visit(route);
      assert.equal(status, 500, route);
      assert.match(html, /<app-root><\/app-root>/u, route);
      assert.equal(imagesIn(html), 0, route);
      assert.ok(!html.includes('its render holds') && !headers.includes('its render holds'), route);
      assert.deepEqual(
        logged.mock.calls.map(({ arguments: [line] }) => String(line)),
        [`render: ${route}: its render holds ${refusal}.`],
      );
    }
    // The title, the description and an attribute of `<html>` hold the text too.
    for (const route of admittedRoutes) {
      const { status, html } = await visit(route);
      assert.equal(status, 200, route);
      assert.equal(imagesIn(html), 0, `${route} has the text as markup`);
      assert.match(html, /<html[^>]* data-noted="/u, route);
    }
  } finally {
    await renderer.close();
  }
});
