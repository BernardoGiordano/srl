/**
 * Write the head of every document the build serves, naming the transfers the browser
 * is going to need in the document that starts them.
 *
 * There are two heads, because a document knows its route or it doesn't.
 *
 *   withEntryHints  The fallback answers any URL. Its head names what every start
 *                   needs, which is the manifest, the entry's static closure and the
 *                   root module.
 *   withRouteHead   A prerendered document answers one route. Its head also names
 *                   what that route read while it rendered, and holds the stylesheet
 *                   itself. ADR-0153. Its title and `<meta>` tags are the ones the
 *                   router wrote for the route. ADR-0157. It also runs the rules for a
 *                   page that arrives rendered. ADR-0169.
 *
 * The build computes the whole module graph in `chunks[].imports` and
 * `chunks[].dynamicImports`, validates it, and writes it to `artifact.json`. The
 * document is produced by `productionHtml`, a `transformIndexHtml` with
 * `order: 'pre'`, which runs before a single chunk has been emitted and therefore
 * cannot name one. Without this module a cold start discovers its own dependency
 * graph one round trip at a time. Fetch the entry, evaluate it, learn the root
 * module's URL, fetch that, evaluate it, learn the next one. Around twenty serial
 * round trips deliver ten kilobytes of JavaScript.
 *
 * Nothing here changes evaluation order. `@core/application/runtime.js` imports the
 * root module dynamically because a static import is evaluated before any of the
 * startup steps run, and that constraint is about evaluation. A `modulepreload` moves
 * only the transfer, so the bytes arrive while the seven startup steps run and step 7
 * gets a module that is already fetched and compiled. ADR-0080.
 *
 * Pure, and deliberately so, with a report in and a document out. A hint list is
 * asserted without running Vite over an application.
 */

import { parse, serialize } from 'parse5';

import { carriedChunk } from './artifact-report.mjs';

/** @import { ShellArtifactReport } from './artifact-report.mjs' */

/**
 * Where startup step 2 reads the application's policy from. `loadManifest` defaults
 * to this path and every artifact this toolchain builds emits the file there, so the
 * document can name it without learning anything about the application.
 */
const MANIFEST = '/app.manifest.json';

/**
 * The release identity `watchRelease` reads once a navigation has committed. No page
 * waits for it, so no document hints it.
 */
const RELEASE = '/build.json';

/**
 * One transfer a document starts. `integrity` is the digest the page's own import map
 * already pins for that URL, and repeating it on the hint makes the preloaded response
 * the one the later module request consumes, rather than a second copy fetched under
 * different integrity metadata.
 *
 * A `fetch` hint carries none. Chrome ignores the attribute there and logs a warning
 * for each tag, and the page's own `fetch()` still checks the bytes it consumes.
 *
 * @typedef {{ rel: 'modulepreload', href: string, integrity: string | null }
 *   | { rel: 'preload', href: string, as: 'fetch' }} Hint
 */

/**
 * The facts a hint list is derived from. A whole `ShellArtifactReport` satisfies it,
 * and so does a literal in a test, which is why the subset is named.
 *
 * @typedef {Pick<ShellArtifactReport, 'entry' | 'chunks' | 'security'>} HeadFacts
 */

/**
 * One same-origin GET a route's page made while it rendered, as a path and query, with
 * the `Vary` header of its answer.
 *
 * @typedef {{ href: string, as: 'script' | 'fetch', vary: string | null }} RouteRead
 */

/**
 * One element the router's head module wrote into the live page, read back as a
 * `<title>` with its text or a `<meta>`.
 *
 * @typedef {{ name: string, attrs: Array<{ name: string, value: string }>, text: string | null }} HeadTag
 */

/**
 * What a prerendered document's head is written from besides the report. `stylesheets`
 * holds the text of each stylesheet the build emitted, by the URL the fallback links it
 * at. `head` holds the elements the router wrote for the route. `attributes` go on
 * `<html>`, for a document rendered for one visitor.
 *
 * @typedef {{
 *   reads: readonly RouteRead[],
 *   stylesheets: ReadonlyMap<string, string>,
 *   head?: readonly HeadTag[],
 *   attributes?: ReadonlyArray<{ name: string, value: string }>,
 * }} RouteHead
 */

/**
 * Every transfer a start needs whatever its route, in the order to begin them.
 *
 * Two groups, in the order the browser should begin them. The manifest comes first,
 * because it is startup step 2, it is small, and otherwise it is not requested until
 * the entry chunk has been fetched and evaluated. Then the module graph, which is the
 * entry's static closure the browser needs before it may evaluate the entry at all,
 * followed by the root module and its own static closure. The root module is the one
 * dynamic import the document can predict, because `startApplication`'s last step
 * always makes it.
 *
 * Route chunks are not here. The fallback answers every URL, so it can't know which
 * route a visitor lands on, and preloading all of them would trade a round trip for
 * the whole application's bytes. `routeHints` adds them where the route is known.
 *
 * @param {HeadFacts} facts
 * @returns {Hint[]}
 */
export function entryHints(facts) {
  const byPath = new Map(facts.chunks.map((chunk) => [chunk.path, chunk]));
  const entry = byPath.get(facts.entry);
  if (entry === undefined) {
    throw new Error(`document-head: the report names ${facts.entry}, which is not one of its chunks.`);
  }

  const pins = pinsOf(facts);

  // The entry chunk itself is already a <script src> in the document; preloading it
  // a second time is a duplicate request in every browser that does not de-duplicate
  // a hint against a script tag it has not reached yet.
  const seen = new Set([entry.path]);

  /** @param {readonly string[]} roots @returns {string[]} */
  const closure = (roots) => {
    /** @type {string[]} */
    const found = [];
    const queue = [...roots];
    while (queue.length > 0) {
      const path = /** @type {string} */ (queue.shift());
      if (seen.has(path)) continue;
      seen.add(path);
      found.push(path);
      const chunk = byPath.get(path);
      if (chunk !== undefined) queue.push(...chunk.imports);
    }
    return found.sort((left, right) => left.localeCompare(right));
  };

  const statics = closure(entry.imports);
  const carried = carriedChunk(facts.chunks);
  const roots = closure(entry.dynamicImports.filter((path) => path !== carried));

  /** @type {Hint[]} */
  const hints = [{ rel: 'preload', href: MANIFEST, as: 'fetch' }];
  for (const path of [...statics, ...roots]) {
    hints.push({ rel: 'modulepreload', href: `/${path}`, integrity: pins.get(`/${path}`) ?? null });
  }
  return hints;
}

/**
 * The entry's hints, then one for each file the route read that they don't name.
 *
 * The list is what the page requested, so it holds the route's chunks, their
 * templates, the locale bundle and the API reads without any of them being declared.
 * A script that isn't one of the build's chunks gets no hint, because nothing pins it,
 * and an API read gets one only when `variesByCookie` allows it.
 *
 * Modules come before files, each sorted by URL. Requests race, and two renders of one
 * route must write the same head. ADR-0153.
 *
 * @param {HeadFacts} facts
 * @param {readonly RouteRead[]} reads
 * @returns {Hint[]}
 */
export function routeHints(facts, reads) {
  const pins = pinsOf(facts);
  const chunks = new Set(facts.chunks.map((chunk) => `/${chunk.path}`));
  const hints = entryHints(facts);
  const named = new Set([RELEASE, `/${facts.entry}`, ...hints.map((hint) => hint.href)]);
  /** @type {Set<string>} */
  const modules = new Set();
  /** @type {Set<string>} */
  const files = new Set();
  for (const { href, as, vary } of reads) {
    if (named.has(href)) continue;
    if (as === 'script') {
      if (chunks.has(href)) modules.add(href);
    } else if (pins.has(href) || variesByCookie(vary)) {
      files.add(href);
    }
  }
  for (const href of inOrder(modules)) {
    hints.push({ rel: 'modulepreload', href, integrity: pins.get(href) ?? null });
  }
  for (const href of inOrder(files)) hints.push({ rel: 'preload', href, as: 'fetch' });
  return hints;
}

/** @param {Iterable<string>} hrefs */
function inOrder(hrefs) {
  return [...hrefs].sort((left, right) => left.localeCompare(right));
}

/** The request headers a preload sends as the page's own `fetch()` would. */
const PRELOADED_ALIKE = new Set(['cookie', 'accept-encoding', 'origin']);

/**
 * Whether a preload of an API read gets the answer the page's own request would.
 *
 * A preload sends the cookie and none of the headers a page adds, and the browser gives
 * its answer to the page's request whatever headers that one carries. Hinting a read an
 * `Authorization` header answers would show a signed-in visitor the signed-out data. So
 * the server has to say that the cookie decides, by naming it in `Vary` with nothing a
 * preload sends differently. ADR-0153.
 *
 * @param {string | null} vary
 * @returns {boolean}
 */
function variesByCookie(vary) {
  const names = (vary ?? '').split(/[,\n]/u).map((name) => name.trim().toLowerCase());
  return names.includes('cookie') && names.every((name) => PRELOADED_ALIKE.has(name));
}

/**
 * Write the entry's hints into the fallback, immediately before the module script that
 * starts the application.
 *
 * Before the script rather than after it, so the transfers are in flight by the time
 * the parser reaches the tag that needs them, and after the import map, which
 * `emitSecurity` has already placed there. An import map has to precede every module
 * load a document starts, and a `modulepreload` is one.
 *
 * @param {string} html The production document, import map already inlined.
 * @param {HeadFacts} facts
 * @returns {string}
 */
export function withEntryHints(html, facts) {
  const hints = entryHints(facts).map((hint) => linkFor(hint));
  return rewriteHead(html, hints, (nodes) => nodes);
}

/**
 * Turn the finished fallback into the head of one route's document. ADR-0153.
 *
 * The body already holds the route's render, so two things change. Each stylesheet the
 * build emitted moves into the document, and the render paints without waiting for a
 * second file. Every hint is `fetchpriority="low"`, because the files it names serve
 * the takeover and would otherwise compete with the document and its images.
 *
 * The stylesheet and the hints ship together. Hints beside a linked stylesheet delay
 * the first paint, because they share the connection it waits on.
 *
 * The router's title and `<meta>` tags take the place of the fallback's namesakes, as
 * they did in the live page. ADR-0157.
 *
 * The rules for a rendered page come as a script ahead of the hints. ADR-0169.
 *
 * @param {string} html The fallback, as `withEntryHints` left it.
 * @param {HeadFacts} facts
 * @param {RouteHead} route
 * @returns {string}
 */
export function withRouteHead(html, facts, { reads, stylesheets, head = [], attributes = [] }) {
  const replaced = new Set(entryHints(facts).map(({ rel, href }) => `${rel} ${href}`));
  const hints = routeHints(facts, reads).map((hint) => linkFor(hint, 'low'));
  const written = head.map(({ name, attrs, text }) => element(name, attrs, text ?? undefined));
  const write = (/** @type {HeadNode[]} */ nodes) =>
    withWrittenTags(
      nodes.flatMap((node) => {
        if (node.tagName !== 'link') return [node];
        const rel = attribute(node, 'rel') ?? '';
        const href = attribute(node, 'href') ?? '';
        const css = rel === 'stylesheet' ? stylesheets.get(href) : undefined;
        if (css !== undefined) return [element('style', [], styleText(css))];
        return replaced.has(`${rel} ${href}`) ? [] : [node];
      }),
      written,
    );
  const carried = carriedScript(facts);
  const script = carried === null ? [] : [element('script', carried)];
  return rewriteHead(html, [...script, ...hints], write, attributes);
}

/**
 * The attributes of the script that holds the rules for a rendered page, or null when the
 * build has none. ADR-0169.
 *
 * Module scripts run in document order, so this one runs before the entry and doesn't wait
 * for the library. It names its own pin, because the browser starts the request before it
 * has read the import map, and would fetch the file again to check it.
 *
 * @param {Pick<HeadFacts, 'chunks' | 'security'>} facts
 * @returns {Array<{ name: string, value: string }> | null}
 */
export function carriedScript(facts) {
  const path = carriedChunk(facts.chunks);
  if (path === undefined) return null;
  const pin = pinsOf(facts).get(`/${path}`);
  return [
    { name: 'type', value: 'module' },
    { name: 'crossorigin', value: '' },
    { name: 'src', value: `/${path}` },
    ...(pin === undefined ? [] : [{ name: 'integrity', value: pin }]),
  ];
}

/**
 * `nodes` with each written tag in place of the first one it shares a key with. A tag
 * the fallback lacks follows its last title or `<meta>`, so the metadata stays together
 * ahead of the inlined stylesheet.
 *
 * @param {HeadNode[]} nodes
 * @param {readonly HeadNode[]} written
 * @returns {HeadNode[]}
 */
function withWrittenTags(nodes, written) {
  const byKey = new Map(written.map((node) => [tagKey(node), node]));
  const placed = nodes.map((node) => {
    const key = tagKey(node);
    const tag = key === null ? undefined : byKey.get(key);
    if (tag === undefined) return node;
    byKey.delete(key);
    return tag;
  });
  const last = placed.findLastIndex((node) => node.tagName === 'title' || node.tagName === 'meta');
  placed.splice(last + 1, 0, ...byKey.values());
  return placed;
}

/**
 * Which title or `<meta>` a head element is, as the router's head module keys them.
 *
 * @param {HeadNode} node
 * @returns {string | null}
 */
function tagKey(node) {
  if (node.tagName === 'title') return 'title';
  if (node.tagName !== 'meta') return null;
  const name = attribute(node, 'name');
  if (name !== null) return `name:${name}`;
  const property = attribute(node, 'property');
  return property === null ? null : `property:${property}`;
}

/**
 * A stylesheet as the text of a `<style>`. The parser ends the element at the first
 * `</style`, and CSS reads `\/` as a slash.
 *
 * @param {string} css
 * @returns {string}
 */
export function styleText(css) {
  return css.replace(/<\/(?=style)/giu, '<\\/');
}

/**
 * A hint's tag. Both kinds carry `crossorigin`, and it is not decoration. A module
 * script is always fetched in CORS mode, and a `fetch()` of a same-origin file defaults
 * to CORS mode with same-origin credentials. A hint without the attribute is a no-CORS
 * request, which the browser will not hand to either caller. It would fetch the bytes
 * twice and report the first copy as an unused preload.
 *
 * @param {Hint} hint
 * @param {'low'} [priority]
 * @returns {HeadNode}
 */
function linkFor(hint, priority) {
  return element('link', [
    { name: 'rel', value: hint.rel },
    { name: 'href', value: hint.href },
    ...(hint.rel === 'preload' ? [{ name: 'as', value: hint.as }] : []),
    { name: 'crossorigin', value: '' },
    ...(hint.rel === 'preload' || hint.integrity === null
      ? []
      : [{ name: 'integrity', value: hint.integrity }]),
    ...(priority === undefined ? [] : [{ name: 'fetchpriority', value: priority }]),
  ]);
}

/** @param {Pick<HeadFacts, 'security'>} facts @returns {Map<string, string>} */
function pinsOf(facts) {
  return new Map(facts.security.pins.map((pin) => [pin.path, pin.integrity]));
}

/**
 * A document with its head's nodes as `rewrite` returns them, and `ahead` in front of
 * the module script that starts the application.
 *
 * @param {string} html
 * @param {readonly HeadNode[]} ahead
 * @param {(nodes: HeadNode[]) => HeadNode[]} rewrite
 * @param {ReadonlyArray<{ name: string, value: string }>} [attributes] written on `<html>`
 * @returns {string}
 */
function rewriteHead(html, ahead, rewrite, attributes = []) {
  const document = /** @type {HeadNode} */ (/** @type {unknown} */ (parse(html)));
  const root = document.childNodes?.find((node) => node.tagName === 'html');
  if (root !== undefined) {
    const kept = (root.attrs ?? []).filter(({ name }) => !attributes.some((one) => one.name === name));
    root.attrs = [...kept, ...attributes];
  }
  const head = findHead(document);
  if (head?.childNodes === undefined) {
    throw new Error('document-head: production HTML has no head element.');
  }
  const entry = head.childNodes.find(
    (node) => node.tagName === 'script' && attribute(node, 'type') === 'module',
  );
  if (entry === undefined) {
    throw new Error('document-head: production HTML has no module entry to hint for.');
  }
  head.childNodes = rewrite(head.childNodes).flatMap((node) => (node === entry ? [...ahead, entry] : [node]));
  return serialize(/** @type {never} */ (document));
}

/**
 * @typedef {{
 *   nodeName: string,
 *   tagName?: string,
 *   namespaceURI?: string,
 *   attrs?: Array<{ name: string, value: string }>,
 *   childNodes?: HeadNode[],
 *   parentNode?: HeadNode,
 *   value?: string,
 * }} HeadNode
 */

/**
 * An element as parse5 holds one. The serializer reads a text node's parent to know that
 * a `<style>` holds raw text.
 *
 * @param {string} tagName
 * @param {Array<{ name: string, value: string }>} attrs
 * @param {string} [text]
 * @returns {HeadNode}
 */
function element(tagName, attrs, text) {
  /** @type {HeadNode} */
  const node = {
    nodeName: tagName,
    tagName,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    attrs,
    childNodes: [],
  };
  if (text !== undefined) node.childNodes = [{ nodeName: '#text', value: text, parentNode: node }];
  return node;
}

/**
 * @param {HeadNode} node
 * @returns {HeadNode | null}
 */
function findHead(node) {
  if (node.tagName === 'head') return node;
  for (const child of node.childNodes ?? []) {
    const found = findHead(child);
    if (found !== null) return found;
  }
  return null;
}

/**
 * @param {HeadNode} node
 * @param {string} name
 * @returns {string | null}
 */
function attribute(node, name) {
  return node.attrs?.find((attr) => attr.name === name)?.value ?? null;
}
