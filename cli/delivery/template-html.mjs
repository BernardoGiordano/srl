/**
 * Minify one component template, and prove the minified bytes parse to the same
 * thing the source did.
 *
 * A template is authored HTML, indented to be read and commented to be understood.
 * The runtime compiler reads it through a tree that has no comments, so every byte
 * of that indentation and every comment is paid for over the wire and thrown away
 * on arrival. In this repository's own applications it is a third of the markup.
 *
 * Development serves the authored bytes and production serves these, so the "same
 * compiler over the same bytes" property that makes the optional bundle
 * behaviour-preserving (ADR-0042) does not hold for the artifact build. A proof
 * carried out on every template on every build replaces it. `templateShape` reduces
 * source and output to the same token stream the compiler cares about, meaning
 * elements, their attributes, and text with runs of whitespace normalised, and
 * `minifyTemplate` throws when the two disagree. A transform that deletes a node,
 * reorders one, drops an attribute, or eats the one space between two words fails
 * the build rather than the page. ADR-0070.
 *
 * What it does:
 *
 *   - Drops comments, which the template reader leaves out anyway
 *     (`source/lib/core/template/reader.js`).
 *   - Collapses each run of ASCII whitespace in text to one space. Conservative
 *     on purpose, because a run is never removed. `a<span> </span>b` and
 *     `a<span></span>b` are two different renderings, and only the author knows
 *     which was meant.
 *   - Collapses whitespace in `class`, which is a token list.
 *   - Trims the template's own leading and trailing whitespace.
 *
 * It leaves alone everything inside an element whose whitespace is significant,
 * which is `pre`, `textarea`, `script`, `style`, and any element that says so in
 * markup the build can read, such as `style="white-space: pre-wrap"` or a
 * Tailwind `whitespace-pre`, `whitespace-pre-line`, `whitespace-pre-wrap` or
 * `whitespace-break-spaces` class. Preservation inherits, so the whole subtree is
 * left verbatim, comments included.
 *
 * The one thing it cannot see is a stylesheet. An element made preformatted by a
 * class of the application's own, with no such token in it, has its literal
 * whitespace collapsed. Both escape hatches above are markup the author writes on
 * the element, and `<pre>` is the one to reach for first.
 *
 * `{{ ... }}` bodies are lifted out before parsing and put back after, by the same
 * reader the runtime compiler uses, because `{{ a < b }}` in text would otherwise be
 * parsed as a tag. The proof compares the tree that reader builds, through parse5,
 * which is the tree the compiler would walk. ADR-0146.
 *
 * parse5 owns HTML syntax here, as it does for `index.html` (ADR-0041). Its
 * normalisations, such as an implied `<tbody>`, lowercased attribute names and
 * `selected` becoming `selected=""`, are the ones a browser's own parser performs on
 * the same bytes, which makes a re-serialised tree safe to ship.
 *
 * A dropped start tag is the exception. parse5 6 parses `<select>` content by the
 * rules from before customizable select, and drops a `<button>` or a `<div>` there
 * that a current browser keeps. Source and output lose the same element, so the proof
 * can't see it. A template where parsing dropped a start tag ships as authored, which
 * is the bytes development serves. ADR-0132.
 */

import { parseFragment, serialize } from 'parse5';

import { liftInterpolations, restoreInterpolations } from '@srljs/core/lib/core/template/reader.js';
import { readTemplateTree, treeOf } from '../checks/template-tree.mjs';

/** @import { TemplateElement, TemplateNode } from '@srljs/core/lib/core/template/types.js' */

/**
 * The subset of a parse5 tree this module reads, spelled out for the same reason
 * `build.mjs` spells out its own. parse5 6 ships no declarations, and a structural
 * typedef describes exactly what is touched.
 *
 * @typedef {{
 *   nodeName: string,
 *   tagName?: string,
 *   attrs?: Array<{ name: string, value: string }>,
 *   childNodes?: HtmlNode[],
 *   content?: HtmlNode,
 *   value?: string,
 * }} HtmlNode
 */

/**
 * ASCII whitespace, which is what HTML collapses. Deliberately not `\s`, which
 * matches U+00A0, because collapsing a non-breaking space would change the rendering
 * of every `&nbsp;` in the repository.
 */
const ASCII_WHITESPACE = /[\t\n\f\r ]+/gu;

/** Elements whose text content is theirs, byte for byte. */
const VERBATIM_ELEMENTS = new Set(['pre', 'textarea', 'script', 'style']);

/** A `class` token that makes whitespace significant, Tailwind's or arbitrary. */
const VERBATIM_CLASS = /^(?:whitespace-pre|whitespace-break-spaces)|white-space:\s*(?:pre|break-spaces)/u;

/** `white-space` in an inline style, set to a value that keeps whitespace. */
const VERBATIM_STYLE = /white-space\s*:\s*(?:pre|pre-wrap|pre-line|break-spaces)/u;

/** A start tag's name, as the tokenizer reads it. */
const START_TAG = /<([a-z][^\t\n\f\r />]*)/giu;

/**
 * Minify a template, or throw naming the first thing that changed.
 *
 * The verification is inside rather than beside, so no caller can take the bytes
 * without the proof that they are the same bytes.
 *
 * @param {string} source Authored template markup.
 * @returns {string} Markup the runtime compiler reads identically.
 */
export function minifyTemplate(source) {
  const { prepared, expressions } = liftInterpolations(source);
  const fragment = parseFragment(prepared);
  if (dropsStartTag(prepared, treeOf(fragment, undefined, undefined))) return source.trim();
  squeeze(fragment, false);
  const minified = restoreInterpolations(serialize(fragment), expressions).trim();

  const before = templateShape(source);
  const after = templateShape(minified);
  const drift = firstDifference(before, after);
  if (drift !== null) {
    throw new Error(
      `minified template is not equivalent to its source: ${drift}`,
    );
  }
  return minified;
}

/**
 * What the compiler will see, as a token stream of every element with its
 * attributes and every text run with its whitespace normalised.
 *
 * The one thing this is not allowed to be is a description of the transform.
 * Adjacent text nodes are joined because the DOM renders them as one. Runs of
 * whitespace are normalised because that is the change under test. A run that
 * existed still has to exist, which is what makes "collapse, never delete"
 * checkable. An element, an attribute, a word or an expression has to survive byte
 * for byte, and text inside a verbatim element has to survive exactly.
 *
 * The tokens come from the template tree, not from compiled output. Compiled strings
 * join text and markup, so a whitespace rule there couldn't tell `<pre>` text from
 * the rest.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function templateShape(source) {
  const { nodes, expressions } = readTemplateTree(source);
  const tokens = shapeOf(nodes, false, []).map((token) => restoreInterpolations(token, expressions));
  // The template's own edges. `trim()` is part of the transform, so leading and
  // trailing whitespace at the top level is not a difference.
  while (tokens[0] === 'text: ') tokens.shift();
  while (tokens.at(-1) === 'text: ') tokens.pop();
  return tokens;
}

/**
 * @param {readonly TemplateNode[]} nodes
 * @param {boolean} verbatim
 * @param {string[]} tokens
 * @returns {string[]}
 */
function shapeOf(nodes, verbatim, tokens) {
  let text = '';
  const flush = () => {
    if (text === '') return;
    const value = verbatim ? text : text.replace(ASCII_WHITESPACE, ' ');
    tokens.push(value.trim() === '' ? 'text: ' : `text:${value.trim()}`);
    text = '';
  };

  for (const node of nodes) {
    if (node.kind === 'text') {
      text += node.value;
      continue;
    }
    flush();
    tokens.push(`<${node.tag} ${describeAttributes(node)}>`);
    shapeOf(node.children, verbatim || isVerbatim(node.tag, node.attributes), tokens);
    tokens.push(`</${node.tag}>`);
  }
  flush();
  return tokens;
}

/**
 * `class` is compared as a token list because collapsing it is the transform;
 * every other attribute is compared exactly.
 *
 * @param {TemplateElement} element
 * @returns {string}
 */
function describeAttributes(element) {
  return element.attributes
    .map(
      (attribute) =>
        `${attribute.name}=${
          attribute.name === 'class'
            ? attribute.value.replace(ASCII_WHITESPACE, ' ').trim()
            : attribute.value
        }`,
    )
    .sort()
    .join(' ');
}

/**
 * @param {string[]} before
 * @param {string[]} after
 * @returns {string | null}
 */
function firstDifference(before, after) {
  const length = Math.max(before.length, after.length);
  for (let index = 0; index < length; index += 1) {
    if (before[index] === after[index]) continue;
    return (
      `at node ${String(index)}, source has ${describeToken(before[index])} ` +
      `and the output has ${describeToken(after[index])}`
    );
  }
  return null;
}

/** @param {string | undefined} token */
function describeToken(token) {
  return token === undefined ? 'nothing' : JSON.stringify(token);
}

/**
 * Whether parsing built fewer elements of some name than the source writes start tags
 * for. Text that only looks like a tag, in a comment, an attribute or `<style>`,
 * counts too, which costs that template its minification and nothing else.
 *
 * @param {string} source
 * @param {readonly TemplateNode[]} nodes
 * @returns {boolean}
 */
function dropsStartTag(source, nodes) {
  /** @type {Map<string, number>} */
  const written = new Map();
  for (const [, name = ''] of source.matchAll(START_TAG)) {
    const tag = name.toLowerCase();
    written.set(tag, (written.get(tag) ?? 0) + 1);
  }
  /** @type {Map<string, number>} */
  const built = new Map();
  /** @param {readonly TemplateNode[]} children */
  const count = (children) => {
    for (const child of children) {
      if (child.kind !== 'element') continue;
      const tag = child.tag.toLowerCase();
      built.set(tag, (built.get(tag) ?? 0) + 1);
      count(child.children);
    }
  };
  count(nodes);
  return [...written].some(([tag, times]) => (built.get(tag) ?? 0) < times);
}

/**
 * Drop comments, collapse text and `class`, and recur. Mutates the tree, which is
 * private to one call of `minifyTemplate`.
 *
 * @param {HtmlNode} node
 * @param {boolean} verbatim
 */
function squeeze(node, verbatim) {
  /** @type {HtmlNode[]} */
  const kept = [];

  for (const child of node.childNodes ?? []) {
    if (child.nodeName === '#comment') {
      if (verbatim) kept.push(child);
      continue;
    }
    if (child.nodeName === '#text') {
      if (!verbatim) child.value = (child.value ?? '').replace(ASCII_WHITESPACE, ' ');
      // A dropped comment leaves the text either side of it adjacent, and two
      // adjacent text nodes are one run of text to the DOM. Joining them is what
      // stops `x <!-- note --> y` from collapsing to two spaces instead of one.
      const previous = kept.at(-1);
      if (previous?.nodeName === '#text' && !verbatim) {
        previous.value = `${previous.value ?? ''}${child.value ?? ''}`.replace(
          ASCII_WHITESPACE,
          ' ',
        );
        continue;
      }
      kept.push(child);
      continue;
    }
    if (child.tagName === undefined) {
      kept.push(child);
      continue;
    }
    for (const attribute of child.attrs ?? []) {
      if (attribute.name === 'class') {
        attribute.value = attribute.value.replace(ASCII_WHITESPACE, ' ').trim();
      }
    }
    squeeze(contentOf(child), verbatim || isVerbatim(child.tagName, child.attrs ?? []));
    kept.push(child);
  }

  node.childNodes = kept;
}

/**
 * Whether an element's whitespace is significant, by its own markup.
 *
 * @param {string} tag
 * @param {readonly { name: string, value: string }[]} attributes
 * @returns {boolean}
 */
function isVerbatim(tag, attributes) {
  if (VERBATIM_ELEMENTS.has(tag)) return true;
  for (const attribute of attributes) {
    if (attribute.name === 'class') {
      const tokens = attribute.value.split(ASCII_WHITESPACE);
      if (tokens.some((token) => VERBATIM_CLASS.test(token))) return true;
    }
    if (attribute.name === 'style' && VERBATIM_STYLE.test(attribute.value)) return true;
  }
  return false;
}

/**
 * A `<template>` keeps its children in `content`, and the serializer reads them
 * from there, so the transform has to as well.
 *
 * @param {HtmlNode} element
 * @returns {HtmlNode}
 */
function contentOf(element) {
  return element.tagName === 'template' && element.content !== undefined
    ? element.content
    : element;
}
