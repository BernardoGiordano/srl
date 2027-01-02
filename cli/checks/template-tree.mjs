/**
 * Node's tree adapter. parse5 reads the prepared source, the way the browser's
 * `<template>` does at runtime, and the result is the same tree the runtime compiler
 * walks. The minifier's proof and the template checker read templates through here.
 * ADR-0146.
 *
 * parse5 6 reads `<select>` content by the rules from before customizable select, so
 * it drops a `<button>` or `<div>` there that a current browser keeps. That is the one
 * known difference between the two adapters. ADR-0132.
 */

import { parseFragment } from 'parse5';

import { readTemplate, restoreInterpolations, sourceOffset } from '@srljs/core/lib/core/template/reader.js';

/** @import { LiftedTemplate, SourceText, TemplateAttribute, TemplateNode, TemplateTree, TreeAdapter } from '@srljs/core/lib/core/template/types.js' */

/**
 * The subset of a parse5 tree this module reads. parse5 6 ships no declarations.
 *
 * @typedef {{ startOffset: number, endOffset: number }} Span
 * @typedef {{
 *   nodeName: string,
 *   tagName?: string,
 *   attrs?: Array<{ name: string, value: string, prefix?: string }>,
 *   childNodes?: HtmlNode[],
 *   content?: HtmlNode,
 *   value?: string,
 *   sourceCodeLocation?: (Span & { startTag?: Span & { attrs?: Record<string, Span> } }) | null,
 * }} HtmlNode
 */

/**
 * Read a template through parse5.
 *
 * With `positions`, every element carries the offset of its `<`, and every attribute
 * and text node the bytes it was written as. Given `where`, a start tag the source
 * never closes throws, naming it.
 *
 * @param {string} source
 * @param {{ positions?: boolean, where?: string }} [options]
 * @returns {TemplateTree}
 */
export function readTemplateTree(source, options = {}) {
  return readTemplate(source, parse5Adapter(options));
}

/**
 * @param {{ positions?: boolean, where?: string }} options
 * @returns {TreeAdapter}
 */
export function parse5Adapter({ positions = false, where }) {
  return (lifted) => {
    /** @type {string[]} */
    const errors = [];
    // The declarations predate parse5 6's `onParseError`.
    const options = /** @type {import('parse5').ParserOptions} */ ({
      sourceCodeLocationInfo: positions,
      onParseError: where === undefined ? null : (/** @type {{ code: string }} */ error) => errors.push(error.code),
    });
    const fragment = /** @type {HtmlNode} */ (/** @type {unknown} */ (parseFragment(lifted.prepared, options)));
    if (errors.includes('eof-in-tag')) throw new Error(`${where ?? 'template'}: unterminated start tag`);
    return treeOf(fragment, positions ? lifted : undefined, undefined);
  };
}

/**
 * Convert a parsed fragment to template nodes. With `lifted`, positions come along.
 *
 * @param {HtmlNode} parent
 * @param {LiftedTemplate | undefined} lifted
 * @param {number | undefined} at The nearest positioned ancestor, for an implied element.
 * @returns {TemplateNode[]}
 */
export function treeOf(parent, lifted, at) {
  /** @type {TemplateNode[]} */
  const nodes = [];
  for (const child of contentOf(parent).childNodes ?? []) {
    if (child.nodeName === '#text') {
      const value = child.value ?? '';
      nodes.push({ kind: 'text', value, ...textSource(child, lifted, value, at) });
      continue;
    }
    if (child.tagName === undefined) continue;

    const location = child.sourceCodeLocation ?? undefined;
    const own = lifted === undefined || location === undefined ? at : sourceOffset(lifted, location.startOffset);
    nodes.push({
      kind: 'element',
      tag: child.tagName,
      attributes: attributesOf(child, lifted, own),
      children: treeOf(child, lifted, own),
      ...(own === undefined ? {} : { at: own }),
    });
  }
  return nodes;
}

/**
 * @param {HtmlNode} element
 * @param {LiftedTemplate | undefined} lifted
 * @param {number | undefined} at
 * @returns {TemplateAttribute[]}
 */
function attributesOf(element, lifted, at) {
  const spans = element.sourceCodeLocation?.startTag?.attrs;
  return (element.attrs ?? []).map((attribute) => {
    // The location table is keyed by the name as written, before SVG adjusts it.
    const name = attribute.prefix === undefined ? attribute.name : `${attribute.prefix}:${attribute.name}`;
    if (lifted === undefined) return { name, value: attribute.value };
    const span = spans?.[name.toLowerCase()];
    return {
      name,
      value: attribute.value,
      source: span === undefined
        ? { text: restoreInterpolations(attribute.value, lifted.expressions), at: at ?? 0 }
        : valueSource(lifted, span),
    };
  });
}

/**
 * The written value inside an attribute's span, or the name's offset when it has none.
 *
 * @param {LiftedTemplate} lifted
 * @param {Span} span
 * @returns {SourceText}
 */
function valueSource(lifted, span) {
  const written = lifted.prepared.slice(span.startOffset, span.endOffset);
  const equals = written.indexOf('=');
  if (equals === -1) return { text: '', at: sourceOffset(lifted, span.startOffset) };

  let start = equals + 1;
  while (/[\t\n\f\r ]/u.test(written[start] ?? '')) start += 1;
  let end = written.length;
  const quote = written[start];
  if (quote === '"' || quote === "'") {
    start += 1;
    if (written.endsWith(quote)) end -= 1;
  }
  const from = sourceOffset(lifted, span.startOffset + start);
  const to = sourceOffset(lifted, span.startOffset + end);
  return { text: lifted.source.slice(from, to), at: from };
}

/**
 * The written bytes of a text node.
 *
 * Foster parenting joins separate runs of text into one node whose span holds the
 * markup between them. Such a node gets its decoded value instead.
 *
 * @param {HtmlNode} node
 * @param {LiftedTemplate | undefined} lifted
 * @param {string} value
 * @param {number | undefined} at
 * @returns {{ source?: SourceText }}
 */
function textSource(node, lifted, value, at) {
  if (lifted === undefined) return {};
  const location = node.sourceCodeLocation ?? undefined;
  const decoded = restoreInterpolations(value, lifted.expressions);
  if (location === undefined) return { source: { text: decoded, at: at ?? 0 } };

  const from = sourceOffset(lifted, location.startOffset);
  const written = lifted.prepared.slice(location.startOffset, location.endOffset);
  if (MARKUP.test(written) && !MARKUP.test(value)) return { source: { text: decoded, at: from } };
  return { source: { text: lifted.source.slice(from, sourceOffset(lifted, location.endOffset)), at: from } };
}

/** A tag or comment opening, which written text holds only inside a raw-text element. */
const MARKUP = /<[A-Za-z/!]/u;

/**
 * A `<template>` keeps its children in `content`.
 *
 * @param {HtmlNode} element
 * @returns {HtmlNode}
 */
function contentOf(element) {
  return element.tagName === 'template' && element.content !== undefined ? element.content : element;
}
