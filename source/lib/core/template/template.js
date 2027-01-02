/**
 * Compiles `.html` templates at runtime.
 *
 * Each `.html` file is fetched once, walked once and compiled to one strings array
 * plus one evaluator per binding. The result is cached per URL and never rebuilt,
 * because lit keys its parsed template on the array's identity. ADR-0014.
 *
 * Bindings use a restricted expression language over a component's public members
 * (see expression.js). `prefetchTemplates` starts template requests early without
 * compiling, and `seedTemplates` fills the cache from a bundle.
 *
 * `registerTemplateGroups` records which templates travel together. Startup starts
 * the entry group, and every other group starts on the first `attachTemplate` from
 * its chunk. ADR-0081.
 */

import { html, nothing, svg } from 'lit';
// `Directive` and `AsyncDirective` both come from lit's async-directive module.
import { AsyncDirective, Directive, directive } from 'lit/async-directive.js';
import { repeat } from 'lit/directives/repeat.js';
import { compileTree, trimPart } from '@core/template/compiler.js';
import { domTree } from '@core/template/dom-tree.js';
import { compileParsed } from '@core/template/expression.js';
import { FOR_LOCALS } from '@core/template/dialect.js';
import { readTemplate } from '@core/template/reader.js';
import { effect } from '@core/foundation/reactive.js';
import { rootRelative } from '@core/foundation/paths.js';
import { pinned } from '@core/foundation/pins.js';
import { outsideScope } from '@core/foundation/scope.js';
import { beginBindingUpdate, labelBinding } from '@core/diagnostics/updates.js';
import {
  attributeSinkFor,
  propertySinkFor,
} from '@core/template/security.js';

// i18n registers `t`, `num`, `dt` and the other template globals, so every template
// can translate.
import '@core/localization/i18n.js';

/** @import { BindingUpdateCause } from '@core/diagnostics/types.js' */
/**
 * @import {
 *   CompiledBody,
 *   CompiledExpression,
 *   CompiledTemplate,
 *   ConditionalHole,
 *   Evaluator,
 *   Hole,
 *   MergedHole,
 *   MergedPiece,
 *   Scope,
 *   TemplateChunks,
 *   TemplateFragment,
 *   TemplateLocals,
 *   ValueParts,
 * } from '@core/template/types.js'
 */

/* ── Registry ──────────────────────────────────────────────────────────── */

/**
 * Compiled templates by URL.
 *
 * Fetching and compiling are cached separately. `sourceByUrl` holds bytes, which
 * `prefetchTemplates` may start early. `byUrl` holds compiles, which happen in
 * `attachTemplate` once per component that mounts. Merging the two would compile
 * every prefetched template before the first paint.
 *
 * A source entry is a string when seeded from a bundle and a promise when fetched,
 * so a prefetch and the `attachTemplate` after it share one request.
 *
 * @type {Map<string, Promise<CompiledTemplate>>}
 */
const byUrl = new Map();

/** @type {Map<string, string | Promise<string>>} */
const sourceByUrl = new Map();

/** @type {WeakMap<object, CompiledTemplate>} */
const byClass = new WeakMap();

/**
 * Classes that attached each URL, so a development revision can update them all.
 *
 * @type {Map<string, Set<object>>}
 */
const attachedByUrl = new Map();

/**
 * The owner tag each template's compile stamps, or null when unstyled. It is fixed at
 * the first compile, because the stamp is part of the one strings array a URL has.
 * ADR-0119.
 *
 * @type {Map<string, string | null>}
 */
const ownerByUrl = new Map();

/**
 * The latest development revision of each edited template.
 *
 * A request already in flight when the edit arrived resolves afterwards.
 * `fetchAndCompile` returns the revision instead of compiling the stale bytes, which
 * would also create a second strings array for the URL. ADR-0014.
 *
 * @type {Map<string, CompiledTemplate>}
 */
const revisedByUrl = new Map();

/**
 * The group each template belongs to, for groups that haven't started yet.
 *
 * `attachTemplate` runs while a chunk's module body evaluates, which only happens
 * after the router let that chunk load. Starting the group there means markup
 * follows the same guards as code. ADR-0081.
 *
 * `prefetchTemplates` removes entries as it starts them, so each group starts at
 * most once, the entry group included.
 *
 * @type {Map<string, readonly string[]>}
 */
const groupByTemplate = new Map();

/**
 * What a template is kept under, which is its path when it is of the page's own origin. A
 * server answers for any host name it is asked by, and every page it renders shares these
 * caches. ADR-0165.
 *
 * @param {string | URL} url
 * @returns {string}
 */
function templateKey(url) {
  const base = new URL(document.baseURI);
  const target = new URL(url, base);
  return target.origin === base.origin ? rootRelative(target) : target.href;
}

/** Where a template is, for a request or a message. @param {string} key From `templateKey`. */
const templateUrl = (key) => new URL(key, document.baseURI).href;

/**
 * Load and compile a template, once per URL.
 *
 * The promise is cached, so two components mounting together share one compile.
 *
 * @param {string | URL} url
 * @returns {Promise<CompiledTemplate>}
 */
export function loadTemplate(url) {
  const href = templateKey(url);

  let pending = byUrl.get(href);
  if (pending === undefined) {
    if (!ownerByUrl.has(href)) ownerByUrl.set(href, null);
    pending = fetchAndCompile(href);
    byUrl.set(href, pending);
  }
  return pending;
}

/**
 * A template's source, fetched once per URL and not compiled.
 *
 * A seeded bundle returns a string synchronously. A rejection stays cached, so one
 * 404 isn't repeated for every component that mounts.
 *
 * The request belongs to no visitor, because every page a server renders shares its
 * answer and the page that asked first may end before it comes. ADR-0165.
 *
 * @param {string} href From `templateKey`.
 * @returns {string | Promise<string>}
 */
function sourceOf(href) {
  let source = sourceByUrl.get(href);
  if (source === undefined) {
    source = outsideScope(() => fetchSource(href));
    sourceByUrl.set(href, source);
  }
  return source;
}

/**
 * Fetch a template under the page's pin, so changed bytes fail the request. A
 * template is executable, because its bindings run against the component. ADR-0129.
 *
 * @param {string} href
 * @returns {Promise<string>}
 */
async function fetchSource(href) {
  const url = templateUrl(href);
  const response = await fetch(url, pinned(url));
  if (!response.ok) {
    throw new Error(
      `Cannot load template ${url}: ${String(response.status)} ${response.statusText}`,
    );
  }
  return response.text();
}

/**
 * Start fetching a list of templates without waiting for them.
 *
 * A component only learns its template URL when its module evaluates, so nine
 * components in one chunk would otherwise fetch one after another. The build knows
 * the URLs ahead of time, and this starts them together. ADR-0081.
 *
 * Only bytes are fetched. Compiling waits for `attachTemplate`, so the first paint
 * doesn't pay for templates nothing mounts.
 *
 * Duplicates cost nothing. Rejections are swallowed here, and the component that
 * needs the template sees the failure when it awaits.
 *
 * @param {Iterable<string | URL>} urls
 * @returns {void}
 */
export function prefetchTemplates(urls) {
  for (const url of urls) {
    const href = templateKey(url);
    // Starting a template counts as starting its group, so the entry group isn't
    // started again by its first component.
    groupByTemplate.delete(href);
    // Mark the cached promise itself as handled, so a 404 stays quiet until someone
    // awaits it.
    const source = sourceOf(href);
    if (typeof source !== 'string') source.catch(() => {});
  }
}

/**
 * Record how the artifact's templates are grouped. Startup calls this once with
 * `AppManifest.templateGroups`.
 *
 * Only membership matters, and the group keys are ignored. Source delivery and
 * `split-lazy` register nothing, so each component fetches its own template.
 * ADR-0081.
 *
 * @param {Readonly<Record<string, readonly string[]>>} groups
 * @returns {void}
 */
export function registerTemplateGroups(groups) {
  for (const urls of Object.values(groups)) {
    const group = urls.map((url) => templateKey(url));
    for (const href of group) groupByTemplate.set(href, group);
  }
}

/**
 * Start this template's group, unless it already started.
 *
 * The group includes the template itself, so the request started here is the one
 * the caller awaits. The rest of the group belongs to the chunk evaluating now.
 *
 * @param {string} href From `templateKey`.
 */
function startTemplateGroup(href) {
  const group = groupByTemplate.get(href);
  if (group !== undefined) prefetchTemplates(group);
}

/**
 * @param {string} href
 * @returns {Promise<CompiledTemplate>}
 */
async function fetchAndCompile(href) {
  const source = await sourceOf(href);
  // A revision published while this request was in flight wins. ADR-0111.
  return revisedByUrl.get(href) ?? compileTemplate(source, templateUrl(href), ownerByUrl.get(href) ?? undefined);
}

/**
 * Fill the source cache from a bundled `{ url: source }` map, so no template needs a
 * request of its own.
 *
 * Compilation is unchanged, so development and production run the same compiler
 * over the same bytes.
 *
 * `within` confines a remote's bundle to URLs under its own base. Without it, the
 * bundle could replace a shell template, such as the login screen. Every key is
 * checked before any is seeded, so a refused bundle seeds nothing. ADR-0129.
 *
 * @param {Readonly<Record<string, string>>} sources Keys are URLs, absolute or
 *   root-relative.
 * @param {string | URL} [within] The base every key must resolve under.
 */
export function seedTemplates(sources, within) {
  const base = within === undefined ? undefined : templateKey(within);
  const entries = Object.entries(sources).map(([url, source]) => {
    const href = templateKey(url);
    if (base !== undefined && !href.startsWith(base)) {
      throw new Error(`A template bundle confined to ${templateUrl(base)} names ${templateUrl(href)}, which is outside it.`);
    }
    return /** @type {const} */ ([href, source]);
  });
  for (const [href, source] of entries) sourceByUrl.set(href, source);
}

/**
 * Compile a template and make it the one a class renders.
 *
 * Also starts the rest of this template's chunk group (see `startTemplateGroup`),
 * because this is the only place that knows which chunk is running. ADR-0081.
 *
 * Only `defineComponent` calls this, before `customElements.define`.
 *
 * `owner` is the tag of a styled Element. Every element the template renders carries
 * it as `data-ui-owner`, so one template can't serve two owners, or an owner and an
 * unstyled class.
 *
 * @param {object} ctor
 * @param {string | URL} url
 * @param {string} [owner]
 * @returns {Promise<void>}
 */
export async function attachTemplate(ctor, url, owner) {
  const href = templateKey(url);
  const claimed = ownerByUrl.get(href);
  if (claimed === undefined) {
    ownerByUrl.set(href, owner ?? null);
  } else if (claimed !== (owner ?? null)) {
    throw new Error(
      `${templateUrl(href)} already renders ${claimed === null ? 'for an unstyled class' : `for <${claimed}>`}, ` +
        `so it cannot also render ${owner === undefined ? 'unstyled' : `for <${owner}>`}. A styled ` +
        'Element stamps its own markup, and one template has one compile. ADR-0119.',
    );
  }
  startTemplateGroup(href);

  // Record the class before awaiting, so an edit that lands mid-request reaches it.
  let attached = attachedByUrl.get(href);
  if (attached === undefined) {
    attached = new Set();
    attachedByUrl.set(href, attached);
  }
  attached.add(ctor);

  byClass.set(ctor, await loadTemplate(href));
}

/**
 * The compiled template registered for a class, if any. `SignalElement.render` reads
 * it.
 *
 * @param {object} ctor
 * @returns {CompiledTemplate | undefined}
 */
export function templateFor(ctor) {
  // Walk the prototype chain, so a subclass inherits its parent's template.
  /** @type {object | null} */
  let current = ctor;
  while (current !== null) {
    const found = byClass.get(current);
    if (found !== undefined) return found;
    // `Reflect.getPrototypeOf` returns `object | null`, where `Object.getPrototypeOf`
    // returns `any`.
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

/* ── Development revisions ─────────────────────────────────────────────── */

/**
 * A host that can be told its markup changed. `SignalElement` implements it.
 *
 * @typedef {{ renderRevisedTemplate?: () => void }} RevisableHost
 */

/**
 * Render an edited `.html` file in the page already showing it. Development only.
 * ADR-0111.
 *
 * Each host stays the same instance, so fields, signals and subscriptions survive.
 * The edit commits only if it compiles, so a half-written file changes nothing.
 * State held by the old DOM, such as focus, scroll and uncontrolled input values, is
 * lost.
 *
 * The new strings array is the one sanctioned exception to ADR-0014.
 *
 * @internal
 * @param {string | URL} url
 * @param {string} source
 * @returns {boolean} Whether this page had the template. `false` means nothing here
 *   asked for that URL, and the next component to mount fetches the edited file.
 */
export function reviseTemplate(url, source) {
  const href = templateKey(url);
  if (!sourceByUrl.has(href)) return false;

  const compiled = compileTemplate(source, templateUrl(href), ownerByUrl.get(href) ?? undefined);

  sourceByUrl.set(href, source);
  revisedByUrl.set(href, compiled);
  byUrl.set(href, Promise.resolve(compiled));
  for (const ctor of attachedByUrl.get(href) ?? []) byClass.set(ctor, compiled);

  renderRevision(compiled);
  return true;
}

/**
 * Ask every live host of a revised template to render.
 *
 * Walks the document instead of tracking hosts, so production pays nothing.
 * `templateFor` also matches subclasses. Detached hosts pick up the revision on their
 * next render. Shadow roots aren't walked, because components render into light DOM.
 *
 * @param {CompiledTemplate} compiled
 */
function renderRevision(compiled) {
  for (const element of document.querySelectorAll('*')) {
    if (templateFor(element.constructor) !== compiled) continue;
    // A method call, because signal-element.js imports this module.
    /** @type {RevisableHost} */ (/** @type {unknown} */ (element)).renderRevisedTemplate?.();
  }
}

/* ── Bindings ──────────────────────────────────────────────────────────── */

/**
 * Gives each compiled binding its own signal dependencies and lit Part, so a signal
 * change updates one Part without re-rendering the template.
 *
 * A binding re-evaluates in three cases.
 *
 * 1. A signal it reads changes, and the effect commits this Part.
 * 2. The host renders. Lit properties aren't signals, so the binding runs again in a
 *    fresh effect, which also picks up a branch that reads different signals.
 * 3. Its `*for` row gets a new item or index.
 *
 * Otherwise it does no work. The scope keeps its identity, and `scope.version` says
 * when to re-read. ADR-0014.
 */
class ReactiveBindingDirective extends AsyncDirective {
  /** @type {Evaluator | undefined} */
  #evaluate;

  /** @type {Scope | undefined} */
  #scope;

  /** The `scope.version` this binding's `#value` was evaluated at. */
  #version = -1;

  /** @type {unknown} */
  #value;

  /** @type {(() => void) | undefined} */
  #dispose;

  /**
   * @param {Evaluator} evaluate
   * @param {Scope} scope
   * @returns {unknown}
   */
  render(evaluate, scope) {
    return this.#track(evaluate, scope, false, this.#causeOf(evaluate, scope));
  }

  /**
   * @param {unknown} _part
   * @param {[Evaluator, Scope]} values
   * @returns {unknown}
   */
  update(_part, [evaluate, scope]) {
    if (evaluate === this.#evaluate && scope === this.#scope && scope.version === this.#version) {
      return this.#value;
    }
    return this.#track(evaluate, scope, false, this.#causeOf(evaluate, scope));
  }

  disconnected() {
    this.#dispose?.();
    this.#dispose = undefined;
  }

  reconnected() {
    if (this.#evaluate !== undefined && this.#scope !== undefined) {
      this.#track(this.#evaluate, this.#scope, true, 'reconnect');
    }
  }

  /**
   * Why this evaluation happens. A new evaluator or scope means the Part holds a
   * different binding, such as a flipped `*if` or a moved row. A new version on the
   * same pair means the host rendered or the row changed.
   *
   * @param {Evaluator} evaluate
   * @param {Scope} scope
   * @returns {BindingUpdateCause}
   */
  #causeOf(evaluate, scope) {
    if (this.#version === -1) return 'mount';
    if (evaluate !== this.#evaluate || scope !== this.#scope) return 'rebind';
    return 'rerender';
  }

  /**
   * @param {Evaluator} evaluate
   * @param {Scope} scope
   * @param {boolean} commitInitial
   * @param {BindingUpdateCause} cause
   * @returns {unknown}
   */
  #track(evaluate, scope, commitInitial, cause) {
    this.#dispose?.();
    this.#dispose = undefined;
    this.#evaluate = evaluate;
    this.#scope = scope;
    this.#version = scope.version;

    if (!this.isConnected) {
      // Report detached evaluations too, so the report doesn't undercount.
      const finish = beginBindingUpdate(evaluate, cause);
      const previous = this.#value;
      this.#value = evaluate(scope);
      finish(previous !== this.#value);
      return this.#value;
    }

    let initial = true;
    this.#dispose = effect(() => {
      // Only the first run has the caller's cause. Later runs are the effect waking
      // on a signal.
      const finish = beginBindingUpdate(evaluate, initial ? cause : 'signal');
      const previous = this.#value;
      this.#value = evaluate(scope);
      if (!initial || commitInitial) this.setValue(this.#value);
      finish(previous !== this.#value);
      initial = false;
    });
    return this.#value;
  }
}

const reactiveBinding = directive(ReactiveBindingDirective);

/**
 * @param {TemplateChunks} chunks
 * @param {Scope} scope
 * @returns {unknown}
 */
function renderChunks(chunks, scope) {
  const values = chunks.values.map((value) => reactiveBinding(value, scope));
  // A structural body inside `<svg>` is its own lit template, and lit parses an `html`
  // one in the HTML namespace, where `<circle>` is an unknown element.
  return (chunks.svg ? svg : html)(chunks.strings, ...values);
}

/**
 * One rendered `*fragment` instance, holding the row scope for its DOM position.
 *
 * Lit ties a directive instance to its Part, so the scope lives exactly as long as
 * the cell and moves with a keyed row. Locals update in place, and the version
 * changes only when a local or the declaring scope changed. ADR-0014, ADR-0104.
 */
class FragmentDirective extends Directive {
  /** @type {Scope | undefined} */
  #scope;

  /** The declaring `scope.version` this instance's locals were refreshed against. */
  #parentVersion = -1;

  /**
   * @param {TemplateChunks} chunks
   * @param {Scope} parent
   * @param {readonly string[]} params
   * @param {readonly unknown[]} args
   * @returns {unknown}
   */
  render(chunks, parent, params, args) {
    let scope = this.#scope;
    if (scope === undefined) {
      scope = { host: parent.host, locals: childLocals(parent.locals), version: 0 };
      this.#scope = scope;
    }

    let changed = this.#parentVersion !== parent.version;
    for (const [index, param] of params.entries()) {
      const value = args[index];
      // `hasOwn`, because locals are prototype-chained and a parameter must shadow an
      // enclosing `*for` variable with the same name.
      if (Object.hasOwn(scope.locals, param) && scope.locals[param] === value) continue;
      scope.locals[param] = value;
      changed = true;
    }

    if (changed) {
      this.#parentVersion = parent.version;
      scope.version += 1;
    }
    return renderChunks(chunks, scope);
  }
}

const fragmentInstance = directive(FragmentDirective);

/* ── Compiler ──────────────────────────────────────────────────────────── */

/**
 * Compile template source into a render function. Application code uses
 * `loadTemplate`.
 *
 * The browser's `<template>` reads the source, compiler.js walks the tree, and
 * `link` turns its plan into lit strings and evaluators. ADR-0146.
 *
 * @param {string} source
 * @param {string} where URL or label used in error messages.
 * @param {string} [owner] The styled Element whose tag every rendered element carries.
 * @returns {CompiledTemplate}
 * @internal
 */
export function compileTemplate(source, where, owner) {
  const compiled = link(compileTree(readTemplate(source, domTree), where, owner));

  /**
   * One scope per host, for the host's lifetime. Each render bumps its version
   * instead of allocating a new scope, which would rebuild every binding's effect.
   *
   * @type {WeakMap<object, Scope>}
   */
  const byHost = new WeakMap();

  return (host) => {
    const existing = byHost.get(host);
    if (existing !== undefined) {
      // A lit render. Plain reactive properties aren't signals, so anything may have
      // changed.
      existing.version += 1;
      return renderChunks(compiled, existing);
    }

    /** @type {Scope} */
    const scope = {
      host: /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (host)),
      locals: EMPTY_LOCALS,
      version: 0,
    };
    byHost.set(host, scope);
    return renderChunks(compiled, scope);
  };
}

/**
 * Shared empty locals, never written to.
 *
 * Row locals chain with `Object.create`, so a nested `*for` sees outer variables.
 * The chain ends in `null`, so `{{ toString }}` can't reach `Object.prototype`.
 *
 * @type {TemplateLocals}
 */
const EMPTY_LOCALS = Object.freeze(childLocals(null));

/**
 * A locals object chained to `parent`, or a chain root when given `null`.
 *
 * A helper, because `Object.create` returns `any`.
 *
 * @param {TemplateLocals | null} parent
 * @returns {TemplateLocals}
 */
function childLocals(parent) {
  /** @type {unknown} */
  const created = Object.create(parent);
  return /** @type {TemplateLocals} */ (created);
}

/**
 * One `*for` row's scope, and the parent version it was last refreshed against.
 *
 * @typedef {{ scope: Scope, parentVersion: number }} Row
 */

/* ── Linking ───────────────────────────────────────────────────────────── */

/**
 * Turn a compiled body into the strings and evaluators lit renders. The strings
 * array is built once, because lit caches on its identity.
 *
 * @param {CompiledBody} body
 * @returns {TemplateChunks}
 */
function link(body) {
  const strings = /** @type {string[] & { raw?: readonly string[] }} */ ([...body.strings]);
  // lit reads `strings.raw`. It is non-enumerable, so the array still looks plain.
  Object.defineProperty(strings, 'raw', { value: Object.freeze([...body.strings]) });

  const values = body.holes.map((hole) => {
    const evaluate = linkHole(hole);
    // Every binding passes through here with its final evaluator, so the diagnostics
    // label attaches here.
    labelBinding(evaluate, hole.where);
    return evaluate;
  });

  return {
    strings: /** @type {TemplateStringsArray} */ (/** @type {unknown} */ (strings)),
    values,
    svg: body.svg,
  };
}

/**
 * @param {Hole} hole
 * @returns {Evaluator}
 */
function linkHole(hole) {
  switch (hole.kind) {
    case 'text':
    case 'boolean':
      return evaluator(hole.expression);
    case 'event':
      return linkEvent(hole.handler);
    case 'property':
      return throughSink(evaluator(hole.expression), propertySinkFor(hole.tag, hole.name, hole.where));
    case 'attribute':
      return throughSink(valueOf(hole.value), attributeSinkFor(hole.tag, hole.name, hole.where));
    case 'merged':
      return linkMerged(hole);
    case 'fragment':
      return linkFragment(link(hole.body), hole.params);
    case 'if':
      return linkIf(hole);
    case 'for':
      return linkFor(hole);
  }
}

/**
 * @param {CompiledExpression} expression
 * @returns {Evaluator}
 */
function evaluator(expression) {
  return compileParsed(expression.node, expression.where);
}

/**
 * A plain attribute keeps lit's string coercion, so an object renders as its
 * JavaScript string. A lone expression keeps its value, which lets TrustedHTML reach
 * sinks such as `srcdoc` without string concatenation.
 *
 * @param {ValueParts} parts
 * @returns {Evaluator}
 */
function valueOf(parts) {
  const compiled = parts.map((part) => (typeof part === 'string' ? part : evaluator(part)));
  const [only] = compiled;
  if (compiled.length === 1 && typeof only === 'function') return only;

  return (scope) =>
    compiled
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      .map((part) => (typeof part === 'string' ? part : String(part(scope) ?? '')))
      .join('');
}

/**
 * @param {CompiledExpression} expression
 * @returns {Evaluator}
 */
function linkEvent(expression) {
  const handler = evaluator(expression);
  return (scope) =>
    /** @param {Event} domEvent */
    (domEvent) => {
      // `childLocals`, because a spread would drop inherited `*for` variables.
      const locals = childLocals(scope.locals);
      locals.$event = domEvent;
      handler({ host: scope.host, locals, version: scope.version });
    };
}

/**
 * Write one `class` or `style` attribute from all its sources. ADR-0135.
 *
 * @param {MergedHole} hole
 * @returns {Evaluator}
 */
function linkMerged(hole) {
  const { name, statics } = hole;
  const separator = name === 'class' ? ' ' : '; ';
  const pieces = hole.pieces.map(linkPiece);

  return (scope) => {
    const parts = [...statics];
    for (const piece of pieces) {
      const part = piece(scope);
      if (typeof part !== 'string') continue;
      const trimmed = trimPart(part, name);
      if (trimmed !== '') parts.push(trimmed);
    }
    return parts.length === 0 ? nothing : parts.join(separator);
  };
}

/**
 * Each piece evaluates to a part of the value, or null when it contributes nothing.
 *
 * @param {MergedPiece} piece
 * @returns {Evaluator}
 */
function linkPiece(piece) {
  switch (piece.kind) {
    case 'class-toggle': {
      const test = evaluator(piece.test);
      const { token } = piece;
      return (scope) => (test(scope) ? token : null);
    }
    case 'class': {
      const evaluate = valueOf(piece.value);
      return (scope) => classTokens(evaluate(scope));
    }
    case 'style':
      return throughStyle(valueOf(piece.value), attributeSinkFor(piece.tag, 'style', piece.where));
    case 'style-property':
      return styleProperty(piece.tag, piece.property, piece.unit, evaluator(piece.value), piece.where);
  }
}

/**
 * The tokens a `[class]` value adds: a string as written, the truthy strings of an
 * array, or the keys of an object whose values are truthy, as Angular reads them.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function classTokens(value) {
  if (value === null || value === undefined || value === false) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.filter((token) => typeof token === 'string' && token !== '').join(' ');
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .filter(([, on]) => Boolean(on))
      .map(([token]) => token)
      .join(' ');
  }
  return typeof value === 'number' ? String(value) : null;
}

/**
 * A `[style]` value through the style sink. A refused value contributes nothing, so
 * the declarations beside it survive.
 *
 * @param {Evaluator} evaluate
 * @param {((value: unknown) => unknown | null) | null} sink
 * @returns {Evaluator}
 */
function throughStyle(evaluate, sink) {
  return (scope) => {
    const value = sink === null ? evaluate(scope) : sink(evaluate(scope));
    return typeof value === 'string' ? value : null;
  };
}

/** A declaration value that could end its declaration and start another. */
const STYLE_VALUE_BREAK = /[;{}]/u;

/**
 * One `[style.property.unit]` declaration. Null, undefined, false and the empty string
 * leave the property unset, as `style.setProperty` does for them.
 *
 * @param {string} tag
 * @param {string} property
 * @param {string | undefined} unit
 * @param {Evaluator} evaluate
 * @param {string} where
 * @returns {Evaluator}
 */
function styleProperty(tag, property, unit, evaluate, where) {
  const sink = attributeSinkFor(tag, 'style', where);
  return (scope) => {
    const value = evaluate(scope);
    if (value === null || value === undefined || value === false || value === '') return null;
    // A trusted value is a whole style, not a property value, and has no place here.
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value);
    if (STYLE_VALUE_BREAK.test(text)) return null;
    const declaration = `${property}: ${text}${unit ?? ''}`;
    const safe = sink === null ? declaration : sink(declaration);
    return typeof safe === 'string' ? safe : null;
  };
}

/**
 * The evaluator that binds a fragment body to a scope.
 *
 * The function is cached per declaring scope, so the property keeps the same value
 * across renders. A new function on each render would retrigger elements that react
 * to the property, such as `<ui-table-column>`.
 *
 * @param {TemplateChunks} body
 * @param {readonly string[]} params
 * @returns {Evaluator}
 */
function linkFragment(body, params) {
  /** @type {WeakMap<Scope, TemplateFragment>} */
  const byScope = new WeakMap();

  return (scope) => {
    let fragment = byScope.get(scope);
    if (fragment === undefined) {
      fragment = (...args) => fragmentInstance(body, scope, params, args);
      byScope.set(scope, fragment);
    }
    return fragment;
  };
}

/**
 * @param {ConditionalHole} hole
 * @returns {Evaluator}
 */
function linkIf(hole) {
  const test = evaluator(hole.test);
  const branch = link(hole.branch);

  /** @type {Evaluator | undefined} */
  let alternate;
  if (hole.alternate?.kind === 'else') {
    const chunks = link(hole.alternate.body);
    alternate = (scope) => renderChunks(chunks, scope);
  } else if (hole.alternate !== undefined) {
    alternate = linkIf(hole.alternate);
  }

  return (scope) => {
    if (test(scope)) return renderChunks(branch, scope);
    return alternate === undefined ? nothing : alternate(scope);
  };
}

/**
 * `*for`. Without `key`, a reorder re-renders every row. The locals in `FOR_LOCALS`
 * are always in scope.
 *
 * @param {Extract<Hole, { kind: 'for' }>} hole
 * @returns {Evaluator}
 */
function linkFor(hole) {
  const { alias, indexAlias } = hole;
  const key = hole.key === undefined ? undefined : evaluator(hole.key);
  const list = evaluator(hole.list);
  const row = link(hole.row);

  /**
   * Row scopes held by position, per enclosing scope. One compiled `*for` serves
   * every host and every outer row, and the parent scope tells them apart. The key
   * expression can't index these, because it evaluates against a row scope.
   *
   * @type {WeakMap<Scope, Row[]>}
   */
  const byParent = new WeakMap();

  return (scope) => {
    const items = toArray(list(scope));
    const count = items.length;

    let rows = byParent.get(scope);
    if (rows === undefined) {
      rows = [];
      byParent.set(scope, rows);
    }

    /** @type {Scope[]} */
    const scopes = [];
    for (let index = 0; index < count; index += 1) {
      const item = items[index];
      let entry = rows[index];
      if (entry === undefined) {
        entry = {
          scope: { host: scope.host, locals: childLocals(scope.locals), version: 0 },
          parentVersion: -1,
        };
        rows[index] = entry;
      }

      const { locals } = entry.scope;
      // Bump the row's version only when its item, position, list length or host
      // changed, so an unchanged row costs one comparison.
      if (
        entry.parentVersion !== scope.version ||
        locals[alias] !== item ||
        locals.$index !== index ||
        locals.$count !== count
      ) {
        locals[alias] = item;
        if (indexAlias !== '$index') locals[indexAlias] = index;
        for (const local of FOR_LOCALS) locals[local.name] = local.value(index, count);
        entry.parentVersion = scope.version;
        entry.scope.version += 1;
      }
      scopes.push(entry.scope);
    }
    // Drop scopes past the end, so a list that grows again doesn't reuse old locals.
    rows.length = count;

    if (key === undefined) return scopes.map((child) => renderChunks(row, child));

    const keyOf = key;
    return repeat(
      scopes,
      (child) => keyOf(child),
      (child) => renderChunks(row, child),
    );
  };
}

/* ── Small helpers ─────────────────────────────────────────────────────── */

/**
 * Wrap a binding's evaluator in the sink chosen at compile time.
 *
 * A binding outside any security context gets no sanitizer. `nothing` removes the
 * attribute for a nullish or refused value.
 *
 * @param {Evaluator} evaluate
 * @param {((value: unknown) => unknown | null) | null} sink
 * @returns {Evaluator}
 */
function throughSink(evaluate, sink) {
  if (sink === null) return (scope) => evaluate(scope) ?? nothing;
  return (scope) => sink(evaluate(scope)) ?? nothing;
}

/**
 * @param {unknown} value
 * @returns {unknown[]}
 */
function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  if (typeof value === 'object' && Symbol.iterator in value) {
    return [...(/** @type {Iterable<unknown>} */ (value))];
  }
  // A non-iterable renders nothing. `npm run templates:check` catches it statically.
  return [];
}
