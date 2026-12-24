/**
 * Reads template source into a tree that no parser owns.
 *
 * Each `{{ }}` body is lifted into a numbered placeholder before an HTML parser sees
 * the source, because `{{ a < b }}` would otherwise open a `<b>` tag. A tree adapter
 * parses what remains. The browser's adapter is dom-tree.js and Node's is
 * `cli/checks/template-tree.mjs`, which uses parse5. The compiler, the minifier's proof
 * and the template checker all walk the tree that comes back. ADR-0146.
 *
 * The import is relative, because Node loads this file by path.
 */

import { INTERPOLATION } from './dialect.js';

/** @import { LiftedTemplate, TemplateTree, TreeAdapter } from '@core/template/types.js' */

const PLACEHOLDER = /⟦(\d+)⟧/u;
const PLACEHOLDER_ALL = /⟦(\d+)⟧/gu;

/**
 * Read template source through a tree adapter.
 *
 * @param {string} source
 * @param {TreeAdapter} adapter
 * @returns {TemplateTree}
 * @internal
 */
export function readTemplate(source, adapter) {
  const lifted = liftInterpolations(source);
  return { nodes: adapter(lifted), expressions: lifted.expressions };
}

/**
 * Replace each `{{ }}` with a placeholder, and record where each one stood.
 *
 * @param {string} source
 * @returns {LiftedTemplate}
 * @internal
 */
export function liftInterpolations(source) {
  /** @type {string[]} */
  const expressions = [];
  /** @type {{ at: number, length: number, from: number, sourceLength: number }[]} */
  const lifts = [];
  let shift = 0;

  const prepared = source.replace(INTERPOLATION, (all, body, from) => {
    const placeholder = `⟦${String(expressions.length)}⟧`;
    expressions.push(typeof body === 'string' ? body : '');
    lifts.push({ at: Number(from) + shift, length: placeholder.length, from: Number(from), sourceLength: all.length });
    shift += placeholder.length - all.length;
    return placeholder;
  });

  return { source, prepared, expressions, lifts };
}

/**
 * The source offset of an offset into the prepared text. An offset inside a
 * placeholder maps to the start of its `{{`.
 *
 * @param {LiftedTemplate} lifted
 * @param {number} offset
 * @returns {number}
 * @internal
 */
export function sourceOffset(lifted, offset) {
  let mapped = offset;
  for (const lift of lifted.lifts) {
    if (lift.at >= offset) break;
    if (offset < lift.at + lift.length) return lift.from;
    mapped += lift.sourceLength - lift.length;
  }
  return mapped;
}

/**
 * Split text into its literal runs and the numbers of the placeholders between them.
 *
 * @param {string} text
 * @returns {(string | number)[]}
 * @internal
 */
export function splitPlaceholders(text) {
  if (!PLACEHOLDER.test(text)) return [text];

  /** @type {(string | number)[]} */
  const pieces = [];
  let last = 0;

  for (const match of text.matchAll(PLACEHOLDER_ALL)) {
    if (match.index > last) pieces.push(text.slice(last, match.index));
    pieces.push(Number(match[1]));
    last = match.index + match[0].length;
  }
  if (last < text.length) pieces.push(text.slice(last));
  return pieces;
}

/**
 * @param {string} text
 * @returns {boolean}
 * @internal
 */
export function hasPlaceholder(text) {
  return PLACEHOLDER.test(text);
}

/**
 * Put each placeholder's `{{ }}` back. A number with no expression stays as written.
 *
 * @param {string} text
 * @param {readonly string[]} expressions
 * @returns {string}
 * @internal
 */
export function restoreInterpolations(text, expressions) {
  return text.replace(PLACEHOLDER_ALL, (all, index) => {
    const body = expressions[Number(index)];
    return body === undefined ? all : `{{${body}}}`;
  });
}
