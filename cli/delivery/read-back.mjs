/**
 * Whether a browser reads a render back as the page that wrote it. ADR-0170.
 *
 * `outerHTML` writes a comment and the text of a `<style>` as they are. Text that ends its
 * own node is then markup in the document, though the page only ever held it as text.
 *
 * So each renderer lists the nodes its page holds beside the HTML. The parser reads that
 * HTML again, and each tag, text and comment has to come back as it was written. Nothing
 * here decides which text is dangerous.
 *
 * What the parser then builds may differ. It gives a table a `<tbody>` and ends a `<p>` at a
 * `<div>`, and the document still holds only what the page wrote.
 */

import { createRequire } from 'node:module';

/**
 * A token as the tokenizer gives it. Characters have `chars`, a tag its `tagName`, a start
 * tag its `attrs`, and a comment its `data`.
 *
 * @typedef {{ type: string, chars?: string, tagName?: string, attrs?: Array<{ name: string }>, data?: string }} Token
 */

/**
 * What this module uses of the parser inside parse5, which parse5's own types leave out. The
 * package pins one version of parse5.
 *
 * @typedef {{
 *   new (options: { scriptingEnabled: boolean }): {
 *     tokenizer: { getNextToken: () => Token },
 *     insertionMode: string,
 *     _bootstrap(document: unknown, context: unknown): void,
 *     parse: (html: string) => unknown,
 *   },
 * }} ParserClass
 */

const load = createRequire(import.meta.url);
const Parser = /** @type {ParserClass} */ (load('parse5/lib/parser/index.js'));
const Tokenizer = /** @type {Record<'START_TAG_TOKEN' | 'END_TAG_TOKEN' | 'COMMENT_TOKEN', string>} */ (
  load('parse5/lib/tokenizer/index.js')
);

const HTML = 'http://www.w3.org/1999/xhtml';

/** The elements HTML writes without an end tag. */
export const VOID_ELEMENTS =
  'area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'.split(' ');

/** The elements whose text HTML writes as it is. */
export const RAW_ELEMENTS = 'style script xmp iframe noembed noframes plaintext noscript'.split(' ');

/** What `nodesWritten` needs to know of HTML, because it runs where it can import nothing. */
export const ELEMENTS = { namespace: HTML, voids: VOID_ELEMENTS, texts: [...RAW_ELEMENTS, 'textarea', 'title'] };

/**
 * Runs in the page, or over the server's DOM. The nodes `outerHTML` writes for `root`, in
 * order and split by spaces.
 *
 * An element is its name, and `/` where it ends. A text is `#` and a comment `!`, each with
 * its length. An element that holds only text in a document, such as a `<style>`, has all
 * it holds as one text, because lit puts its markers there too.
 *
 * A browser without scripts reads a `<noscript>` as markup and any other reads it as text.
 * A page that holds one has a second list, for the browser without.
 *
 * Most pages have no list, because HTML escapes all they hold and no browser could read it
 * otherwise. Parsing them would take up to a third of their render.
 *
 * @param {Element} root
 * @param {typeof ELEMENTS} elements
 * @returns {string[]}
 */
export function nodesWritten(root, { namespace, voids, texts }) {
  // A form answers `firstChild` with its field of that name, which could hide a node.
  /** @param {Node} node @param {'firstChild' | 'nextSibling'} name */
  const own = (node, name) => /** @type {ChildNode | null} */ (Reflect.get(Node.prototype, name, node));

  // A tokenizer reads anything but tags and escaped text only in these elements and in a
  // comment, which needs a `>` to end early.
  /** @param {Node} node @returns {boolean} */
  const escaped = (node) => {
    if (node.nodeType === 3) return true;
    if (node.nodeType === 8) return !(/** @type {Comment} */ (node).data.includes('>'));
    const name = node.nodeName.toLowerCase();
    if (node.nodeType !== 1 || !/^[a-z]/u.test(name) || name === 'template' || texts.includes(name)) return false;
    for (let child = own(node, 'firstChild'); child !== null; child = own(child, 'nextSibling')) if (!escaped(child)) return false;
    return true;
  };
  if (escaped(root)) return [];

  let differs = false;

  /** @param {boolean} scripting */
  const list = (scripting) => {
    /** @type {string[]} */
    const nodes = [];
    let text = '';

    // The parser joins texts that touch, and reads a line break as one character.
    /** @param {string} written */
    const lengthOf = (written) => String(written.replaceAll('\r\n', '\n').length);
    const endText = () => {
      if (text !== '') nodes.push(`#${lengthOf(text)}`);
      text = '';
    };

    /** @param {Node} node @param {boolean} asText */
    const visit = (node, asText) => {
      if (node.nodeType === 3) {
        text += /** @type {Text} */ (node).data;
        return;
      }
      const comment = node.nodeType === 8 ? /** @type {Comment} */ (node).data : null;
      if (asText) {
        text += comment === null ? /** @type {Element} */ (node).outerHTML : `<!--${comment}-->`;
        return;
      }
      endText();
      if (comment !== null) {
        nodes.push(`!${lengthOf(comment)}`);
        return;
      }
      const name = node.nodeName.toLowerCase();
      if (node.nodeType !== 1) {
        nodes.push(`?${name}`);
        return;
      }
      nodes.push(name);
      const html = /** @type {Element} */ (node).namespaceURI === namespace;
      if (html && voids.includes(name)) return;
      if (html && name === 'noscript') differs = true;
      const holdsText = html && texts.includes(name) && (scripting || name !== 'noscript');
      const parent = html && name === 'template' ? /** @type {HTMLTemplateElement} */ (node).content : node;
      for (let child = own(parent, 'firstChild'); child !== null; child = own(child, 'nextSibling')) visit(child, holdsText);
      endText();
      nodes.push('/');
    };
    visit(root, false);
    return nodes.join(' ');
  };

  const scripted = list(true);
  return differs ? [scripted, list(false)] : [scripted];
}

/**
 * A parser that notes each node it reads, as `nodesWritten` lists them.
 *
 * An older browser drops a `<title>` or a `<style>` inside a `<select>` and reads on as
 * markup, as parse5 does. A newer one reads the element and its text. `divided` says that
 * a render has such an element, and with `newer` a `<select>` is like any other element.
 */
class NotingParser extends Parser {
  /** @type {string[]} */
  nodes = [];
  divided = false;
  #newer;
  #text = 0;

  /** @param {{ scriptingEnabled: boolean, newer: boolean }} options */
  constructor({ scriptingEnabled, newer }) {
    super({ scriptingEnabled });
    this.#newer = newer;
  }

  /** @override @param {unknown} document @param {unknown} context */
  _bootstrap(document, context) {
    super._bootstrap(document, context);
    const { tokenizer } = this;
    const next = tokenizer.getNextToken.bind(tokenizer);

    // The tokenizer's own answer, because the parser drops the first line break of a `<pre>`.
    tokenizer.getNextToken = () => {
      const token = next();
      this.#note(token);
      if (this.#newer && token.tagName === 'select') token.tagName = 'x-select';
      return token;
    };
  }

  /** @param {Token} token */
  #note({ type, chars, tagName = '', attrs = [], data = '' }) {
    if (chars !== undefined) {
      this.#text += chars.length;
      return;
    }
    if (this.#text > 0) this.nodes.push(`#${String(this.#text)}`);
    this.#text = 0;
    if (type === Tokenizer.END_TAG_TOKEN) this.nodes.push('/');
    if (type === Tokenizer.COMMENT_TOKEN) this.nodes.push(`!${String(data.length)}`);
    if (type !== Tokenizer.START_TAG_TOKEN) return;
    this.divided ||= this.insertionMode.startsWith('IN_SELECT') && ELEMENTS.texts.includes(tagName);

    // A page's template is inert, and the parser makes a live shadow root of this one.
    const shadow = tagName === 'template' && attrs.some(({ name }) => name === 'shadowrootmode');
    this.nodes.push(shadow ? '?shadowroot' : tagName);
  }
}

/**
 * A render is read inside a document, because parse5 reads a fragment otherwise. There no
 * `<table>` ends an `<svg>`.
 *
 * @param {string} html
 * @param {{ scriptingEnabled: boolean, newer: boolean }} options
 */
function nodesRead(html, options) {
  const parser = new NotingParser(options);
  try {
    parser.parse(`<!DOCTYPE html><body>${html}`);
  } catch {
    // parse5 can throw after a `<template>` inside an `<svg>`. What it read until there is
    // short, so the render is refused.
  }
  return { read: parser.nodes.slice(1).join(' '), divided: parser.divided };
}

/**
 * The first node of a render that a browser would read as another, in the words of an
 * error, or null when it reads them all back.
 *
 * It names the node by its place and never quotes it, because it can hold a visitor's data.
 *
 * @param {string} html
 * @param {readonly string[]} written what `nodesWritten` listed
 * @returns {string | null}
 */
export function misread(html, written) {
  for (const [index, nodes] of written.entries()) {
    const scriptingEnabled = index === 0;
    const { read, divided } = nodesRead(html, { scriptingEnabled, newer: false });
    const readings = divided ? [read, nodesRead(html, { scriptingEnabled, newer: true }).read] : [read];
    const other = readings.find((one) => one !== nodes);
    if (other !== undefined) return firstMisread(nodes.split(' '), other.split(' '));
  }
  return null;
}

/** @param {readonly string[]} written @param {readonly string[]} read */
function firstMisread(written, read) {
  const at = written.findIndex((node, index) => node !== read[index]);

  /** The elements open there. @type {string[]} */
  const open = [];
  for (const node of written.slice(0, at)) {
    if (node === '/') open.pop();
    else if (!/^[#!?]/u.test(node) && !VOID_ELEMENTS.includes(node)) open.push(node);
  }
  const node = written[at] ?? '/';
  const kind = node === '/' ? open.pop() : node;
  const parent = open.at(-1) ?? 'app-root';
  const host = open.findLast((name) => name.includes('-')) ?? 'app-root';
  const where = parent === host ? `<${host}>` : `the <${parent}> of <${host}>`;
  if (node.startsWith('!')) return `a comment in ${where} that a browser would end early and read on as markup`;
  if (node.startsWith('#')) return `text in ${where} that a browser would read as markup`;
  return `a <${String(kind)}> in ${where} that a browser would read as something else`;
}
