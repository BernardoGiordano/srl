/**
 * Compiles a template tree to static strings and a plan for each binding.
 *
 * The walk reads the tree reader.js builds, so it touches no DOM, and it imports
 * nothing that does, so Node compiles a template the same way the browser does. It
 * refuses every markup error the dialect defines and parses every expression. A hole
 * stays data. template.js turns each one into a lit evaluator, and only template.js
 * imports lit. ADR-0146.
 *
 * Imports are relative, because Node loads this file by path.
 */

import {
  classifyAttributeName,
  classifyBindingTarget,
  FOR_HEAD,
  FOR_INDEX_CLAUSE,
  FOR_KEY_CLAUSE,
  isAnimationSink,
  parseFragmentHead,
  refusedContent,
  refusedProperty,
  refusedStaticAttribute,
  REFUSED_ELEMENTS,
  securityContextFor,
  VOID_ELEMENTS,
} from './dialect.js';
import { parseExpression } from './expression-parser.js';
import { hasPlaceholder, splitPlaceholders } from './reader.js';
import { refuseAttributeTarget, refusePropertyTarget } from './security.js';
import { OWNER_ATTRIBUTE } from '../elements/style-scope.js';

/**
 * @import {
 *   CompiledBody,
 *   CompiledExpression,
 *   ConditionalHole,
 *   Hole,
 *   MergedPiece,
 *   TemplateElement,
 *   TemplateNode,
 *   TemplateTree,
 *   ValueParts,
 * } from '@core/template/types.js'
 */

/**
 * @typedef {object} CompileContext
 * @property {string} where
 * @property {readonly string[]} expressions
 * @property {string | undefined} owner
 * @property {boolean} svg The element being compiled sits inside `<svg>`.
 */

/**
 * Attributes a structural directive has already handled, which the element's own
 * compile skips.
 *
 * @typedef {ReadonlySet<string>} Handled
 */

/** @type {Handled} */
const NONE = new Set();

/**
 * Compile a template tree.
 *
 * @param {TemplateTree} tree
 * @param {string} where URL or label used in error messages.
 * @param {string} [owner] The styled Element whose tag every rendered element carries.
 * @returns {CompiledBody}
 * @internal
 */
export function compileTree(tree, where, owner) {
  const body = new Body(false);
  compileNodes(tree.nodes, { where, expressions: tree.expressions, owner, svg: false }, body);
  return body.finish();
}

/**
 * Collects one lit template's strings and holes.
 */
class Body {
  /** @type {string[]} */
  #strings = [];
  #current = '';
  /** @type {Hole[]} */
  #holes = [];
  #svg;

  /** @param {boolean} svg The markup sits inside `<svg>`. */
  constructor(svg) {
    this.#svg = svg;
  }

  /** @param {string} text */
  text(text) {
    this.#current += text;
  }

  /** @param {Hole} hole */
  hole(hole) {
    this.#strings.push(this.#current);
    this.#current = '';
    this.#holes.push(hole);
  }

  /** @returns {CompiledBody} */
  finish() {
    this.#strings.push(this.#current);
    return { strings: this.#strings, holes: this.#holes, svg: this.#svg };
  }
}

/**
 * @param {readonly TemplateNode[]} nodes
 * @param {CompileContext} context
 * @param {Body} body
 */
function compileNodes(nodes, context, body) {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = /** @type {TemplateNode} */ (nodes[index]);
    if (node.kind === 'text') {
      compileText(node.value, context, body);
      continue;
    }
    // An `*if` takes the `*else` after it and every node between them.
    index = compileElement(nodes, index, context, body, NONE);
  }
}

/**
 * @param {string} text
 * @param {CompileContext} context
 * @param {Body} body
 */
function compileText(text, context, body) {
  for (const piece of splitPlaceholders(text)) {
    if (typeof piece === 'string') {
      body.text(escapeText(piece));
      continue;
    }
    const expression = expressionAt(piece, context, false);
    body.hole({ kind: 'text', expression, where: expression.where });
  }
}

/**
 * Compile the element at `nodes[index]`.
 *
 * @param {readonly TemplateNode[]} nodes The element and its siblings.
 * @param {number} index
 * @param {CompileContext} context
 * @param {Body} body
 * @param {Handled} handled
 * @returns {number} The index of the last sibling the element consumed.
 */
function compileElement(nodes, index, context, body, handled) {
  const element = /** @type {TemplateElement} */ (nodes[index]);
  const { tag } = element;

  const refused = REFUSED_ELEMENTS.get(tag);
  if (refused !== undefined) throw new Error(`${context.where} contains <${tag}>. ${refused}`);

  const structuralFor = attribute(element, '*for', handled);
  const structuralIf = attribute(element, '*if', handled);

  if (structuralFor !== undefined && structuralIf !== undefined) {
    throw new Error(
      `<${tag}> in ${context.where} carries both *for and *if. Wrap one in an ` +
        `element of its own, so which applies first is written down rather than guessed.`,
    );
  }

  if (structuralFor !== undefined) {
    body.hole(compileFor(element, structuralFor, context, handled));
    return index;
  }

  if (structuralIf !== undefined) {
    const { hole, last } = compileIf(nodes, index, structuralIf, context, handled);
    body.hole(hole);
    return last;
  }

  if (attribute(element, '*else', handled) !== undefined) {
    throw new Error(
      `<${tag}> in ${context.where} has *else but the element before it has no *if.`,
    );
  }

  // A `<template>` reaching here lacks a fragment head or an element to belong to.
  if (tag === 'template') {
    throw new Error(
      attribute(element, '*fragment', handled) !== undefined
        ? `<template *fragment> in ${context.where} has no element to belong to. ` +
          `A fragment is a property of the element it is written inside.`
        : `<template> in ${context.where} has no *fragment. A template element renders ` +
          `nothing on its own; declare it as <template *fragment="name(row)"> inside ` +
          `the element that renders it.`,
    );
  }

  if (attribute(element, '*fragment', handled) !== undefined) {
    throw new Error(
      `<${tag}> in ${context.where} has *fragment. Only <template> may declare one, ` +
        `so unrendered markup is never mistaken for markup that renders.`,
    );
  }

  // Fragments first, because they compile to property bindings inside the start tag.
  const { fragments, children } = takeFragments(element, context);

  body.text(`<${tag}`);
  compileAttributes(element, context, body, handled);
  if (context.owner !== undefined) body.text(` ${OWNER_ATTRIBUTE}="${context.owner}"`);
  for (const fragment of fragments) {
    body.text(` .${fragment.property}=`);
    body.hole(fragment);
  }
  body.text('>');

  if (!VOID_ELEMENTS.has(tag)) {
    const content = refusedContent(tag);
    if (content !== undefined && hasPlaceholder(textContent(children))) {
      throw new Error(`<${tag}> in ${context.where} holds a {{ }} binding. ${content}`);
    }
    compileNodes(children, childContext(tag, context), body);
    body.text(`</${tag}>`);
  }
  return index;
}

/**
 * The context an element's children compile in. `<svg>` switches its children to
 * SVG, and `<foreignObject>` switches them back to HTML.
 *
 * @param {string} tag
 * @param {CompileContext} context
 * @returns {CompileContext}
 */
function childContext(tag, context) {
  if (tag === 'svg' && !context.svg) return { ...context, svg: true };
  if (tag === 'foreignObject' && context.svg) return { ...context, svg: false };
  return context;
}

/**
 * Compile this element's `<template *fragment>` children into property bindings on
 * it, and return the children that remain.
 *
 * @param {TemplateElement} element
 * @param {CompileContext} context
 * @returns {{ fragments: Extract<Hole, { kind: 'fragment' }>[], children: TemplateNode[] }}
 */
function takeFragments(element, context) {
  /** @type {Extract<Hole, { kind: 'fragment' }>[]} */
  const fragments = [];
  /** @type {TemplateNode[]} */
  const children = [];
  /** @type {Set<string>} */
  const seen = new Set();

  for (const child of element.children) {
    const source = child.kind === 'element' ? attribute(child, '*fragment', NONE) : undefined;
    if (child.kind !== 'element' || source === undefined || child.tag !== 'template') {
      children.push(child);
      continue;
    }

    const head = parseFragmentHead(source);
    if (head === undefined) {
      throw new Error(
        `Cannot read *fragment="${source}" in ${context.where}. ` +
          `Expected *fragment="name(local, local)" with distinct local names.`,
      );
    }

    const { property, params } = head;

    // A fragment is a function, and these names only accept strings (event
    // properties, forbidden members, markup or URL sinks), so the name is refused.
    if (
      refusedProperty(property, element.tag) !== undefined ||
      securityContextFor(element.tag, property) !== undefined
    ) {
      throw new Error(
        `<${element.tag}> in ${context.where} declares *fragment ${property}. ` +
          `That property is a text sink, not a place a fragment can go.`,
      );
    }

    if (seen.has(property)) {
      throw new Error(`<${element.tag}> in ${context.where} declares *fragment ${property} twice.`);
    }
    seen.add(property);

    const where = `${context.where} *fragment ${property}`;
    const body = new Body(context.svg);
    compileNodes(child.children, { ...context, where }, body);
    fragments.push({
      kind: 'fragment',
      property,
      // `of` only matters to the checker. At runtime a local is whatever was passed.
      params: params.map((param) => param.name),
      body: body.finish(),
      where,
    });
  }

  return { fragments, children };
}

/**
 * Every source of one `class` or `style` attribute on an element. ADR-0135.
 *
 * @typedef {{ name: 'class' | 'style', statics: string[], pieces: MergedPiece[] }} Merged
 */

/**
 * @param {TemplateElement} element
 * @param {CompileContext} context
 * @param {Body} body
 * @param {Handled} handled
 */
function compileAttributes(element, context, body, handled) {
  const { tag } = element;
  /** @type {Merged} */
  const classes = { name: 'class', statics: [], pieces: [] };
  /** @type {Merged} */
  const styles = { name: 'style', statics: [], pieces: [] };

  for (const { name, value } of element.attributes) {
    if (handled.has(name)) continue;

    // Only the compiler writes ownership. ADR-0119.
    if (name === OWNER_ATTRIBUTE || name === `[${OWNER_ATTRIBUTE}]`) {
      throw new Error(
        `<${tag}> in ${context.where} writes ${OWNER_ATTRIBUTE}, which the ` +
          "template compiler stamps to scope an Element's stylesheet.",
      );
    }

    const syntax = classifyAttributeName(name);
    const target = syntax.kind === 'binding' ? classifyBindingTarget(syntax.target).name : name;
    if (isAnimationSink(tag, target) && (syntax.kind === 'binding' || hasPlaceholder(value))) {
      throw new Error(`${context.where} binds an SVG animation target or value. Use static animation attributes.`);
    }

    if (syntax.kind === 'inline-handler') {
      throw new Error(
        `<${tag} ${name}> in ${context.where}: inline event handler ` +
          `attributes are not supported. Use (${syntax.event})="handler()".`,
      );
    }

    if (syntax.kind === 'reserved-name') {
      throw new Error(`<${tag}> in ${context.where}: ${syntax.reason}`);
    }

    if (syntax.kind === 'event') {
      const where = `${context.where} (${syntax.event})`;
      body.text(` @${syntax.event}=`);
      body.hole({ kind: 'event', handler: expression(value, where, true), where });
      continue;
    }

    if (syntax.kind === 'binding') {
      const classified = classifyBindingTarget(syntax.target);
      const where = `${context.where} [${syntax.target}]`;
      if (classified.kind === 'class-toggle') {
        classes.pieces.push({ kind: 'class-toggle', token: classified.name, test: expression(value, where) });
        continue;
      }
      if (classified.kind === 'style-property') {
        styles.pieces.push({
          kind: 'style-property',
          tag,
          property: classified.name,
          unit: classified.unit,
          value: expression(value, where),
          where,
        });
        continue;
      }
      if (classified.kind === 'attribute' && classified.name === 'class') {
        classes.pieces.push({ kind: 'class', value: [expression(value, where)] });
        continue;
      }
      if (classified.kind === 'attribute' && classified.name === 'style') {
        styles.pieces.push({ kind: 'style', tag, value: [expression(value, where)], where });
        continue;
      }
      compileBinding(element, syntax.target, value, context, body);
      continue;
    }

    // A plain attribute may still interpolate, for example
    //   class="rounded border {{ active ? 'bg-sky-50' : 'bg-white' }}"
    const pieces = splitPlaceholders(value);
    const merged = name === 'class' ? classes : name === 'style' ? styles : undefined;
    if (pieces.length === 1 && typeof pieces[0] === 'string') {
      const refusal = refusedStaticAttribute(tag, name);
      if (refusal !== undefined) throw new Error(`<${tag}> in ${context.where}: ${refusal}`);
      if (merged !== undefined) {
        merged.statics.push(value);
        continue;
      }
      body.text(value === '' ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`);
      continue;
    }

    const parts = interpolation(pieces, context);
    const where = `${context.where} ${name} interpolation`;
    if (merged === classes) {
      classes.pieces.push({ kind: 'class', value: parts });
      continue;
    }
    if (merged === styles) {
      styles.pieces.push({ kind: 'style', tag, value: parts, where });
      continue;
    }
    refuseAttributeTarget(name, where);
    body.text(` ${name}="`);
    body.hole({ kind: 'attribute', tag, name, value: parts, where });
    body.text('"');
  }

  compileMerged(classes, ' ', context, body);
  compileMerged(styles, '; ', context, body);
}

/**
 * Write one `class` or `style` attribute from all its sources.
 *
 * Angular merges `class="base"` with `[class]` and `[class.on]`, and an application
 * coming from it writes them together. lit allows one binding per attribute name, so
 * the sources are joined into one value and the binding owns the whole attribute. An
 * attribute with no dynamic source stays static markup.
 *
 * @param {Merged} merged
 * @param {string} separator
 * @param {CompileContext} context
 * @param {Body} body
 */
function compileMerged(merged, separator, context, body) {
  const statics = merged.statics.map((value) => trimPart(value, merged.name)).filter((value) => value !== '');
  if (merged.pieces.length === 0) {
    if (merged.statics.length > 0) body.text(` ${merged.name}="${escapeAttribute(statics.join(separator))}"`);
    return;
  }

  body.text(` ${merged.name}="`);
  body.hole({
    kind: 'merged',
    name: merged.name,
    statics,
    pieces: merged.pieces,
    where: `${context.where} ${merged.name}`,
  });
  body.text('"');
}

/**
 * One part of a `class` or `style` value without its edge whitespace, and for a
 * style without its trailing semicolons.
 *
 * @param {string} value
 * @param {'class' | 'style'} name
 * @returns {string}
 * @internal
 */
export function trimPart(value, name) {
  const trimmed = value.trim();
  return name === 'style' ? trimmed.replace(/;+$/u, '').trim() : trimmed;
}

/**
 * @param {TemplateElement} element
 * @param {string} target Inside of the brackets: `href`, `?disabled`, `.limit`.
 * @param {string} source
 * @param {CompileContext} context
 * @param {Body} body
 */
function compileBinding(element, target, source, context, body) {
  const { tag } = element;
  const where = `${context.where} [${target}]`;
  const classified = classifyBindingTarget(target);
  const { name } = classified;

  switch (classified.kind) {
    case 'inline-handler':
      throw new Error(
        `<${tag}> in ${context.where} binds inline event attribute ${target}. ` +
          `Use (${target.slice(2)})="handler()".`,
      );
    case 'empty-property':
      throw new Error(`<${tag}> in ${context.where} has an empty property binding.`);
    case 'empty-attribute':
      throw new Error(`<${tag}> in ${context.where} has an empty [] binding.`);
    case 'reserved-name':
    case 'refused':
      throw new Error(`<${tag}> in ${context.where}: ${classified.reason ?? ''}`);
    default:
      break;
  }

  const parsed = expression(source, where);

  if (classified.kind === 'property') {
    refusePropertyTarget(tag, name, where);
    body.text(` .${name}=`);
    body.hole({ kind: 'property', tag, name, expression: parsed, where });
    return;
  }

  if (classified.kind === 'boolean') {
    body.text(` ?${name}=`);
    body.hole({ kind: 'boolean', expression: parsed, where });
    return;
  }

  refuseAttributeTarget(name, where);
  body.text(` ${name}="`);
  body.hole({ kind: 'attribute', tag, name, value: [parsed], where });
  body.text('"');
}

/**
 * Compile the `*if` at `nodes[index]`, with the `*else` or `*else *if` after it.
 *
 * @param {readonly TemplateNode[]} nodes
 * @param {number} index
 * @param {string} source
 * @param {CompileContext} context
 * @param {Handled} handled
 * @returns {{ hole: ConditionalHole, last: number }}
 */
function compileIf(nodes, index, source, context, handled) {
  const element = /** @type {TemplateElement} */ (nodes[index]);
  const test = expression(source, `${context.where} *if`);
  const branch = compileSubtree(element, context, including(handled, '*if'));

  /** @type {ConditionalHole['alternate']} */
  let alternate;
  let last = index;

  // Whatever sits between the pair goes with the `*else`, or it would render as a
  // stray node.
  const next = nextElement(nodes, index);
  const sibling = next === -1 ? undefined : /** @type {TemplateElement} */ (nodes[next]);
  if (sibling !== undefined && attribute(sibling, '*else', NONE) !== undefined) {
    last = next;
    const chained = attribute(sibling, '*if', NONE);
    if (chained === undefined) {
      alternate = { kind: 'else', body: compileSubtree(sibling, context, ELSE) };
    } else {
      if (attribute(sibling, '*for', NONE) !== undefined) {
        throw new Error(
          `<${sibling.tag}> in ${context.where} carries both *for and *if. Wrap one in an ` +
            `element of its own, so which applies first is written down rather than guessed.`,
        );
      }
      const chain = compileIf(nodes, next, chained, context, ELSE);
      alternate = chain.hole;
      last = chain.last;
    }
  }

  return {
    hole: { kind: 'if', test, branch, alternate, where: `${context.where} *if="${source}"` },
    last,
  };
}

/** @type {Handled} */
const ELSE = new Set(['*else']);

/**
 * `*for="user of users"`, with optional clauses defined in dialect.js.
 *
 * @param {TemplateElement} element
 * @param {string} source
 * @param {CompileContext} context
 * @param {Handled} handled
 * @returns {Hole}
 */
function compileFor(element, source, context, handled) {
  const where = `${context.where} *for`;
  const [head = '', ...clauses] = source.split(';');

  const parsed = FOR_HEAD.exec(head);
  if (parsed === null) {
    throw new Error(
      `Cannot read *for="${source}" in ${context.where}. ` +
        `Expected *for="item of items", optionally followed by "; key: expr" or "; index as name".`,
    );
  }
  const [, alias = '', listSource = ''] = parsed;

  /** @type {CompiledExpression | undefined} */
  let key;
  let indexAlias = '$index';

  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (trimmed === '') continue;

    const keyed = FOR_KEY_CLAUSE.exec(trimmed);
    if (keyed?.[1] !== undefined) {
      key = expression(keyed[1], `${where} key`);
      continue;
    }
    const indexed = FOR_INDEX_CLAUSE.exec(trimmed);
    if (indexed?.[1] !== undefined) {
      indexAlias = indexed[1];
      continue;
    }
    throw new Error(`Cannot read *for clause "${trimmed}" in ${context.where}.`);
  }

  const list = expression(listSource, `${where} list`);
  const row = compileSubtree(element, context, including(handled, '*for'));
  return { kind: 'for', alias, indexAlias, list, key, row, where: `${context.where} *for="${source}"` };
}

/**
 * Compile one element as its own template, so lit can insert and remove a structural
 * directive's body as a unit.
 *
 * @param {TemplateElement} element
 * @param {CompileContext} context
 * @param {Handled} handled
 * @returns {CompiledBody}
 */
function compileSubtree(element, context, handled) {
  const body = new Body(context.svg);
  compileElement([element], 0, context, body, handled);
  return body.finish();
}

/* ── Small helpers ─────────────────────────────────────────────────────── */

/**
 * @param {string} source
 * @param {string} where
 * @param {boolean} [allowAssignment]
 * @returns {CompiledExpression}
 */
function expression(source, where, allowAssignment = false) {
  return { source, node: parseExpression(source, where, { allowAssignment }), where };
}

/**
 * @param {number} index
 * @param {CompileContext} context
 * @param {boolean} allowAssignment
 * @returns {CompiledExpression}
 */
function expressionAt(index, context, allowAssignment) {
  const source = context.expressions[index];
  if (source === undefined) throw new Error(`Lost interpolation ${String(index)} in ${context.where}.`);
  return expression(source, `${context.where} {{ ${source.trim()} }}`, allowAssignment);
}

/**
 * @param {(string | number)[]} pieces
 * @param {CompileContext} context
 * @returns {ValueParts}
 */
function interpolation(pieces, context) {
  return pieces.map((piece) => (typeof piece === 'string' ? piece : expressionAt(piece, context, false)));
}

/**
 * The value of the first attribute named `name`, unless a directive handled it.
 *
 * @param {TemplateElement} element
 * @param {string} name
 * @param {Handled} handled
 * @returns {string | undefined}
 */
function attribute(element, name, handled) {
  if (handled.has(name)) return undefined;
  return element.attributes.find((candidate) => candidate.name === name)?.value;
}

/**
 * @param {Handled} handled
 * @param {string} name
 * @returns {Handled}
 */
function including(handled, name) {
  return new Set([...handled, name]);
}

/**
 * The index of the next element after `index`, or -1.
 *
 * @param {readonly TemplateNode[]} nodes
 * @param {number} index
 * @returns {number}
 */
function nextElement(nodes, index) {
  for (let next = index + 1; next < nodes.length; next += 1) {
    if (nodes[next]?.kind === 'element') return next;
  }
  return -1;
}

/**
 * The text of these nodes and their descendants, as the DOM's `textContent` reads it,
 * which leaves a `<template>`'s content out.
 *
 * @param {readonly TemplateNode[]} nodes
 * @returns {string}
 */
function textContent(nodes) {
  let text = '';
  for (const node of nodes) {
    if (node.kind === 'text') text += node.value;
    else if (node.tag !== 'template') text += textContent(node.children);
  }
  return text;
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeText(text) {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeAttribute(text) {
  return text.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;');
}
