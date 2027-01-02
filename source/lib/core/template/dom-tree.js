/**
 * The browser's tree adapter. A `<template>` parses the prepared source with the
 * document's own parser, so the tree is the one the page would build. ADR-0146.
 */

/** @import { LiftedTemplate, TemplateNode } from '@core/template/types.js' */

/**
 * A Trusted Types policy for framework-owned template source. It stays private to
 * this module, so application code can't use it to bypass sanitization.
 *
 * It returns its input. Its only sink is the inert `<template>` this adapter reads,
 * and the compiler refuses what a template may not hold before anything reaches lit.
 * Sanitizing here would strip the bindings the compiler needs.
 *
 * @typedef {{ createHTML(value: string): unknown }} TemplatePolicy
 * @typedef {{ createPolicy(name: string, rules: { createHTML(value: string): string }): TemplatePolicy }} TemplatePolicyFactory
 */
const templatePolicyFactory = /** @type {{ trustedTypes?: TemplatePolicyFactory }} */ (
  /** @type {unknown} */ (globalThis)
).trustedTypes;
const templatePolicy = templatePolicyFactory?.createPolicy('ui-test-template', {
  createHTML: (value) => value,
});

/**
 * @param {LiftedTemplate} lifted
 * @returns {TemplateNode[]}
 * @internal
 */
export function domTree(lifted) {
  const holder = document.createElement('template');
  holder.innerHTML = /** @type {string} */ (
    /** @type {unknown} */ (templatePolicy?.createHTML(lifted.prepared) ?? lifted.prepared)
  );
  return nodesOf(holder.content.childNodes);
}

/**
 * @param {NodeListOf<ChildNode>} childNodes
 * @returns {TemplateNode[]}
 */
function nodesOf(childNodes) {
  /** @type {TemplateNode[]} */
  const nodes = [];
  for (const node of childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      nodes.push({ kind: 'text', value: node.textContent ?? '' });
      continue;
    }
    if (!(node instanceof Element)) continue;
    nodes.push({
      kind: 'element',
      tag: node.localName,
      attributes: Array.from(node.attributes, ({ name, value }) => ({ name, value })),
      // The HTML parser puts a template's children in `content`.
      children: nodesOf((node instanceof HTMLTemplateElement ? node.content : node).childNodes),
    });
  }
  return nodes;
}
