/**
 * Read what a served document runs and loads.
 *
 * A document's text belongs to its author, who may write about `/src/main.js` or print a
 * `<script>` in a code sample. So a check on a document asks its elements, and never
 * searches its HTML. The build, a refresh and `verify-http` share this reader. ADR-0159.
 */

import { parse } from 'parse5';

import { carriedScript } from './document-head.mjs';

/** @import { ShellArtifactReport } from './artifact-report.mjs' */

/**
 * One element. `text` joins the element's own text nodes, and `empty` says it has no
 * child at all. An SVG `xlink:href` keeps its prefix.
 *
 * @typedef {{
 *   tagName: string,
 *   attributes: ReadonlyMap<string, string>,
 *   text: string,
 *   empty: boolean,
 * }} DocumentElement
 */

/**
 * @typedef {{
 *   tagName?: string,
 *   attrs?: ReadonlyArray<{ name: string, value: string, prefix?: string }>,
 *   childNodes?: readonly ParsedNode[],
 *   content?: ParsedNode,
 *   value?: string,
 * }} ParsedNode
 */

/**
 * Every element of a document, in order, with those inside a `<template>` or a
 * `<noscript>`. A shadow root declared in a template runs its scripts, and a browser
 * without JavaScript loads what a `<noscript>` holds.
 *
 * @param {string} html
 * @returns {DocumentElement[]}
 */
export function elementsOf(html) {
  /** @type {DocumentElement[]} */
  const elements = [];
  /** @param {ParsedNode} node */
  const visit = ({ tagName, attrs = [], childNodes = [], content }) => {
    if (tagName !== undefined) {
      elements.push({
        tagName,
        attributes: new Map(attrs.map(({ prefix, name, value }) => [prefix ? `${prefix}:${name}` : name, value])),
        text: childNodes.map(({ value = '' }) => value).join(''),
        empty: childNodes.length === 0,
      });
    }
    if (content !== undefined) visit(content);
    for (const child of childNodes) visit(child);
  };
  // With scripting on, the parser reads a `<noscript>` as text.
  visit(/** @type {ParsedNode} */ (/** @type {unknown} */ (parse(html, { scriptingEnabled: false }))));
  return elements;
}

/** The files only source delivery serves, by the start of their path. */
const SOURCE_FILES = ['/src/', '/lib/', '/components/style.css', '/components/theme-default.css'];

const TAILWIND_BUILD = 'tailwind-browser';
const TAILWIND_INPUT = 'text/tailwindcss';
const SOURCE_ONLY = 'data-artifact';

/**
 * What a document still carries from development, in one fixed order. It is empty for a
 * production document.
 *
 * @param {readonly DocumentElement[]} elements
 * @returns {string[]}
 */
export function developmentMarkers(elements) {
  const found = new Set(elements.flatMap(markersOf));
  return [TAILWIND_BUILD, TAILWIND_INPUT, SOURCE_ONLY, ...SOURCE_FILES].filter((marker) => found.has(marker));
}

/** @param {DocumentElement} element @returns {string[]} */
function markersOf(element) {
  const { tagName, attributes } = element;
  const type = tagName === 'style' || tagName === 'script' ? attributes.get('type') : undefined;
  const framed = attributes.get('srcdoc');
  return [
    ...(attributes.has(SOURCE_ONLY) ? [SOURCE_ONLY] : []),
    ...(type?.trim().toLowerCase() === TAILWIND_INPUT ? [TAILWIND_INPUT] : []),
    ...loadedUrls(element).flatMap(markersInUrl),
    ...scriptsIn(element).flatMap((code) => [TAILWIND_BUILD, ...SOURCE_FILES].filter((marker) => code.includes(marker))),
    ...(framed === undefined ? [] : developmentMarkers(elementsOf(framed))),
  ];
}

/** The attributes that name a file the browser fetches, on any built-in element. */
const URL_ATTRIBUTES = ['src', 'href', 'xlink:href', 'poster', 'data'];
const URL_LIST_ATTRIBUTES = ['srcset', 'imagesrcset'];

/** The elements whose `href` is somewhere to go. */
const NAVIGATING = new Set(['a', 'area']);

/** The `rel` of a `<link>` the browser fetches. Others, such as `canonical`, name a page. */
const FETCHED_REL = /(?:^|\s)(?:stylesheet|preload|modulepreload|prefetch|manifest|\S*icon\S*)(?:\s|$)/iu;

/**
 * Every URL an element makes the browser fetch. A custom element's attributes are its
 * own, and only its `style` loads anything.
 *
 * @param {DocumentElement} element
 * @returns {string[]}
 */
function loadedUrls({ tagName, attributes, text }) {
  const styles = [...(tagName === 'style' ? [text] : []), attributes.get('style') ?? ''].flatMap(stylesheetUrls);
  const inert =
    tagName.includes('-') ||
    NAVIGATING.has(tagName) ||
    (tagName === 'link' && !FETCHED_REL.test(attributes.get('rel') ?? ''));
  if (inert) return styles;
  return [
    ...styles,
    ...URL_ATTRIBUTES.map((name) => attributes.get(name) ?? ''),
    ...URL_LIST_ATTRIBUTES.flatMap((name) => (attributes.get(name) ?? '').split(/[\s,]+/u)),
  ].filter((url) => url !== '');
}

/**
 * An escape, a comment, a quoted string with whatever opens it, or a bare `url()`. A
 * string with no opener is text, such as the value of `content`.
 */
const CSS_TOKEN =
  /\\[^]|\/\*[^]*?\*\/|(@import\s*|\b(?:url|src|image-set)\(\s*|,\s*)?(?:"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)')|\burl\(\s*([^"'()\s]+)\s*\)/giu;

/** @param {string} css @returns {string[]} the URLs its imports, images and fonts name */
function stylesheetUrls(css) {
  return [...css.matchAll(CSS_TOKEN)].flatMap(([, opener, double, single, bare]) => {
    const url = bare ?? (opener === undefined ? undefined : (double ?? single));
    return url === undefined ? [] : [url];
  });
}

/** The `type` of a script the browser acts on. Any other, such as JSON-LD, holds data. */
const RUN_TYPE = /^\s*(?:$|module\s*$|importmap\s*$|speculationrules\s*$|(?:text|application)\/(?:x-)?(?:java|ecma)script)/iu;

/** @param {DocumentElement} element @returns {string[]} the code it holds, in a script or an event handler */
function scriptsIn({ tagName, attributes, text }) {
  const handlers = [...attributes].flatMap(([name, value]) => (/^on[a-z]+$/u.test(name) ? [value] : []));
  return tagName === 'script' && RUN_TYPE.test(attributes.get('type') ?? '') ? [text, ...handlers] : handlers;
}

/** Stands for the origin that serves the document. */
const OWN_ORIGIN = 'https://artifact.invalid';

/** A development server's own address, which a document may name in full. */
const LOOPBACK = /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|\[::1\])$/u;

/**
 * Which development files a URL names. A relative one is read from the root, because the
 * fallback answers at every path. Another origin's `/lib/` is its own.
 *
 * @param {string} reference
 * @returns {string[]}
 */
function markersInUrl(reference) {
  if (!URL.canParse(reference, OWN_ORIGIN)) return [];
  const { origin, hostname, pathname } = new URL(reference, OWN_ORIGIN);
  const own = origin === OWN_ORIGIN || LOOPBACK.test(hostname);
  return [
    ...(/\/tailwind-browser[^/]*\.m?js$/u.test(pathname) ? [TAILWIND_BUILD] : []),
    ...(own ? SOURCE_FILES.filter((path) => pathname.startsWith(path)) : []),
  ];
}

/**
 * Judges whether one build rendered a page, and says why not, or null. It serves a document
 * written again, one a refresh may withdraw, and a page rendered per request alike.
 *
 * A page's content is newer than the artifact, so it is judged by what it runs.
 *
 * - Its root must hold a render, because an empty one is the fallback.
 * - Its scripts must be the fallback's, which are the import map and the entry, with the
 *   build's rules for a rendered page ahead of the entry. Then it belongs to this build.
 * - Each module it preloads must carry the build's pin. ADR-0159, ADR-0169.
 *
 * @param {string} shell The build's fallback
 * @param {Pick<ShellArtifactReport, 'chunks' | 'security'>} report
 * @returns {(html: string) => string | null}
 */
export function renderedBy(shell, report) {
  const pinned = new Map(report.security.pins.map(({ path, integrity }) => [path, integrity]));
  const carried = carriedScript(report);
  const scripts = scriptsOf(elementsOf(shell));
  if (carried !== null) {
    const entry = scripts.findIndex(([attributes]) => attributes.some(([name, value]) => name === 'type' && value === 'module'));
    scripts.splice(entry, 0, [carried.map(({ name, value }) => [name, value]), '']);
  }
  const expected = JSON.stringify(scripts);
  return (html) => {
    const elements = elementsOf(html);
    const root = elements.find(({ tagName }) => tagName === 'app-root');
    if (root === undefined || root.empty) return 'it holds no render';
    if (JSON.stringify(scriptsOf(elements)) !== expected) return "its scripts are not the build's";
    for (const { tagName, attributes } of elements) {
      const href = attributes.get('href') ?? '';
      if (
        tagName === 'link' &&
        attributes.get('rel') === 'modulepreload' &&
        pinned.get(href) !== attributes.get('integrity')
      ) {
        return `it preloads ${href} without the build's pin`;
      }
    }
    return null;
  };
}

/**
 * @param {readonly DocumentElement[]} elements
 * @returns {Array<[attributes: Array<[string, string]>, text: string]>} every script, in order
 */
function scriptsOf(elements) {
  return elements
    .filter(({ tagName }) => tagName === 'script')
    .map(({ attributes, text }) => [[...attributes], text]);
}
