/**
 * The DOM a page renders into on a server. ADR-0162.
 *
 * It holds the part of the DOM standard the library, lit and ordinary component code
 * use: a node tree, attributes, custom elements with their reactions, templates, events,
 * tree walkers and HTML in and out. parse5 reads HTML and this file writes it, both as a
 * browser does, so a page serializes to the same markup.
 *
 * Nothing is drawn. Every box is empty, no image loads, and no style applies.
 *
 * The module holds no document. `cli/server/page.mjs` gives each page a `ServerDocument`
 * node of its own, and one registry of custom elements serves them all, because a class
 * is defined once per process.
 */

import { parse, parseFragment } from 'parse5';

import { RAW_ELEMENTS, VOID_ELEMENTS } from '../delivery/read-back.mjs';
import { defineControls, pressed } from './controls.mjs';
import { eventOf } from './events.mjs';
import { dataAttribute, validAttribute, validQualified, validTokens } from './names.mjs';
import { defineOverlays } from './overlays.mjs';
import { matches, requireSelector } from './selectors.mjs';
import { styleOf } from './style.mjs';

export const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const DOCUMENT_NODE = 9;
const DOCUMENT_FRAGMENT_NODE = 11;

/* ── Events ────────────────────────────────────────────────────────────── */

/** @typedef {((event: Event) => unknown) | { handleEvent(event: Event): unknown }} Listener */
/** @typedef {{ type: string, listener: Listener, capture: boolean, once: boolean, passive: boolean }} Registration */
/** @typedef {{ capture?: boolean, once?: boolean, passive?: boolean, signal?: AbortSignal }} ListenerOptions */

/**
 * What reports an error a page's own callback threw, as `reportError` does in a browser.
 * The page module sets it.
 *
 * @type {{ report: (error: unknown) => void }}
 */
export const errors = {
  report: (error) => {
    throw error;
  },
};

/**
 * What reads a value a page writes as markup. A page whose policy requires Trusted Types
 * refuses text. The page module sets it.
 *
 * @type {{ read: (value: unknown, sink: string) => string }}
 */
export const markup = { read: (value) => String(value) };

export class ServerEventTarget {
  /** @type {Registration[]} */
  #registrations = [];

  /**
   * @param {string} type
   * @param {Listener | null} listener
   * @param {boolean | ListenerOptions} [options]
   */
  addEventListener(type, listener, options = {}) {
    if (listener === null) return;
    const { capture = false, once = false, passive = false, signal } =
      typeof options === 'boolean' ? { capture: options } : options;
    if (signal?.aborted === true) return;
    if (this.#registrations.some((one) => one.type === type && one.listener === listener && one.capture === capture)) {
      return;
    }
    this.#registrations.push({ type, listener, capture, once, passive });
    signal?.addEventListener('abort', () => {
      this.removeEventListener(type, listener, { capture });
    });
  }

  /**
   * @param {string} type
   * @param {Listener | null} listener
   * @param {boolean | ListenerOptions} [options]
   */
  removeEventListener(type, listener, options = {}) {
    const capture = typeof options === 'boolean' ? options : (options.capture ?? false);
    this.#registrations = this.#registrations.filter(
      (one) => one.type !== type || one.listener !== listener || one.capture !== capture,
    );
  }

  /**
   * Dispatch along `path`, which starts at this target and leads out of the tree.
   *
   * @param {Event} event
   * @returns {boolean}
   */
  dispatchEvent(event) {
    const path = [...this.eventPath()];
    /** @type {EventTarget | null} */
    let current = null;
    Object.defineProperties(event, {
      target: { value: this, configurable: true },
      currentTarget: { get: () => current, configurable: true },
      composedPath: { value: () => path, configurable: true },
    });
    let stopped = false;
    const stop = event.stopPropagation.bind(event);
    Object.defineProperty(event, 'stopPropagation', {
      value: () => {
        stopped = true;
        stop();
      },
      configurable: true,
    });
    let ended = false;
    const end = event.stopImmediatePropagation.bind(event);
    Object.defineProperty(event, 'stopImmediatePropagation', {
      value: () => {
        ended = true;
        end();
      },
      configurable: true,
    });

    /** @param {ServerEventTarget} target @param {boolean} capture */
    const run = (target, capture) => {
      current = /** @type {EventTarget} */ (/** @type {unknown} */ (target));
      for (const one of [...target.#registrations]) {
        if (ended) return;
        if (one.type !== event.type || one.capture !== capture) continue;
        if (one.once) target.removeEventListener(one.type, one.listener, { capture });
        try {
          if (typeof one.listener === 'function') one.listener.call(target, event);
          else one.listener.handleEvent(event);
        } catch (error) {
          errors.report(error);
        }
      }
    };
    for (const target of [...path].reverse()) if (!stopped && !ended) run(target, true);
    for (const target of event.bubbles ? path : path.slice(0, 1)) if (!stopped && !ended) run(target, false);
    current = null;
    return !event.defaultPrevented;
  }

  /** Where an event dispatched here goes, innermost first. @returns {Iterable<ServerEventTarget>} */
  eventPath() {
    return [this];
  }
}

/* ── Custom element reactions ──────────────────────────────────────────── */

/** @typedef {{ name: string, constructor: ElementClass, observed: ReadonlySet<string> }} Definition */
/** @typedef {new () => ServerElement} ElementClass */
/** @typedef {'upgrade' | 'connectedCallback' | 'disconnectedCallback' | 'attributeChangedCallback'} ReactionName */
/** @typedef {{ name: ReactionName, args: readonly unknown[] }} Reaction */

/**
 * Elements whose reactions wait for the operation that caused them to finish. Nested
 * operations have a queue each.
 *
 * @type {ServerElement[][]}
 */
const queues = [];

/** @type {WeakMap<ServerElement, Reaction[]>} */
const reactions = new WeakMap();

/** @type {WeakMap<ServerElement, Definition>} */
const definitions = new WeakMap();

/** The element each running upgrade constructs over. @type {(ServerElement | null)[]} */
const upgrading = [];

/**
 * Run a DOM operation, then the reactions it caused, in the order the standard gives.
 *
 * @template T
 * @param {() => T} operation
 * @returns {T}
 */
function withReactions(operation) {
  /** @type {ServerElement[]} */
  const queue = [];
  queues.push(queue);
  try {
    return operation();
  } finally {
    queues.pop();
    for (const element of queue) flush(element);
  }
}

/** @param {ServerElement} element @param {ReactionName} name @param {readonly unknown[]} [args] */
function enqueue(element, name, args = []) {
  let waiting = reactions.get(element);
  if (waiting === undefined) {
    waiting = [];
    reactions.set(element, waiting);
  }
  waiting.push({ name, args });
  const queue = queues.at(-1);
  if (queue === undefined) flush(element);
  else queue.push(element);
}

/** @param {ServerElement} element */
function flush(element) {
  const waiting = reactions.get(element);
  for (let reaction = waiting?.shift(); reaction !== undefined; reaction = waiting?.shift()) {
    try {
      if (reaction.name === 'upgrade') {
        upgrade(element);
        continue;
      }
      const callback = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (element))[reaction.name];
      if (typeof callback === 'function') callback.apply(element, reaction.args);
    } catch (error) {
      errors.report(error);
    }
  }
}

/** @param {ServerElement} element */
function upgrade(element) {
  if (definitions.has(element)) return;
  const definition = registry.definitionFor(element.localName);
  if (definition === undefined) return;
  definitions.set(element, definition);
  Object.setPrototypeOf(element, /** @type {object} */ (definition.constructor.prototype));
  upgrading.push(element);
  try {
    new definition.constructor();
  } finally {
    upgrading.pop();
  }
  for (const { name, value } of element.attributes) {
    if (definition.observed.has(name)) enqueue(element, 'attributeChangedCallback', [name, null, value, null]);
  }
  if (element.isConnected) enqueue(element, 'connectedCallback');
}

/** The registry of a process. Every page's elements share it. */
export class ServerElementRegistry {
  /** @type {Map<string, Definition>} */
  #byName = new Map();

  /** @type {Map<Function, Definition>} */
  #byClass = new Map();

  /** @type {Map<string, { promise: Promise<ElementClass>, resolve: (element: ElementClass) => void }>} */
  #waiting = new Map();

  /**
   * Upgrades what is already in a page. The page module sets it, because an upgrade runs
   * in the scope of the page that holds the element.
   *
   * @type {(name: string, upgradeIn: (root: ServerNode) => void) => void}
   */
  upgradePages = () => {};

  /**
   * @param {string} name
   * @param {ElementClass} constructor
   */
  define(name, constructor) {
    if (this.#byName.has(name)) throw new Error(`<${name}> is already defined.`);
    if (this.#byClass.has(constructor)) throw new Error(`The class of <${name}> already defines another element.`);
    // Lit prepares a class when it reads its observed attributes.
    const observed = /** @type {{ observedAttributes?: Iterable<string> }} */ (/** @type {unknown} */ (constructor))
      .observedAttributes;
    const definition = { name, constructor, observed: new Set(observed ?? []) };
    this.#byName.set(name, definition);
    this.#byClass.set(constructor, definition);
    this.upgradePages(name, (root) => {
      withReactions(() => {
        for (const element of descendants(root)) {
          if (element.localName === name) enqueue(element, 'upgrade');
        }
      });
    });
    this.#waiting.get(name)?.resolve(constructor);
    this.#waiting.delete(name);
  }

  /** @param {string} name */
  get(name) {
    return this.#byName.get(name)?.constructor;
  }

  /** @param {Function} constructor */
  getName(constructor) {
    return this.#byClass.get(constructor)?.name ?? null;
  }

  /** @param {string} name @returns {Promise<ElementClass>} */
  whenDefined(name) {
    const defined = this.get(name);
    if (defined !== undefined) return Promise.resolve(defined);
    let waiting = this.#waiting.get(name);
    if (waiting === undefined) {
      /** @type {(element: ElementClass) => void} */
      let resolve = () => {};
      /** @type {Promise<ElementClass>} */
      const promise = new Promise((done) => {
        resolve = done;
      });
      waiting = { promise, resolve };
      this.#waiting.set(name, waiting);
    }
    return waiting.promise;
  }

  /** @param {ServerNode} root */
  upgrade(root) {
    withReactions(() => {
      const elements = root instanceof ServerElement ? [root, ...descendants(root)] : descendants(root);
      for (const element of elements) if (!definitions.has(element)) enqueue(element, 'upgrade');
    });
  }

  /** Forget every definition, for a page whose modules load anew. */
  reset() {
    this.#byName.clear();
    this.#byClass.clear();
    this.#waiting.clear();
  }

  /** @param {string} name @returns {Definition | undefined} */
  definitionFor(name) {
    return this.#byName.get(name);
  }

  /** @param {Function} constructor @returns {Definition | undefined} */
  definitionOf(constructor) {
    return this.#byClass.get(constructor);
  }
}

export const registry = new ServerElementRegistry();

/* ── Nodes ─────────────────────────────────────────────────────────────── */

export class ServerNode extends ServerEventTarget {
  static ELEMENT_NODE = ELEMENT_NODE;
  static TEXT_NODE = TEXT_NODE;
  static COMMENT_NODE = COMMENT_NODE;
  static DOCUMENT_NODE = DOCUMENT_NODE;
  static DOCUMENT_FRAGMENT_NODE = DOCUMENT_FRAGMENT_NODE;

  /** @type {ServerNode | null} */
  #parent = null;
  /** @type {ServerNode | null} */
  #first = null;
  /** @type {ServerNode | null} */
  #last = null;
  /** @type {ServerNode | null} */
  #previous = null;
  /** @type {ServerNode | null} */
  #next = null;

  /** Iterators that stand somewhere under this root. @type {Set<ServerNodeIterator> | undefined} */
  iterators;

  /** @returns {number} */
  get nodeType() {
    return 0;
  }

  get parentNode() {
    return this.#parent;
  }

  get parentElement() {
    return this.#parent instanceof ServerElement ? this.#parent : null;
  }

  get firstChild() {
    return this.#first;
  }

  get lastChild() {
    return this.#last;
  }

  get previousSibling() {
    return this.#previous;
  }

  get nextSibling() {
    return this.#next;
  }

  /** The children now. Unlike a browser's list, it doesn't follow later changes. */
  get childNodes() {
    /** @type {ServerNode[]} */
    const nodes = [];
    for (let node = this.#first; node !== null; node = node.#next) nodes.push(node);
    return listOf(nodes);
  }

  get ownerDocument() {
    return /** @type {unknown} */ (this.nodeType === DOCUMENT_NODE ? null : globalThis.document);
  }

  get isConnected() {
    return rootOf(this).nodeType === DOCUMENT_NODE;
  }

  /** The root of the tree, which is `document` for a node in a page. */
  getRootNode() {
    const root = rootOf(this);
    if (root.nodeType !== DOCUMENT_NODE) return root;
    return /** @type {ServerNode | undefined} */ (/** @type {unknown} */ (globalThis.document)) ?? root;
  }

  hasChildNodes() {
    return this.#first !== null;
  }

  /** @returns {string | null} */
  get nodeValue() {
    return null;
  }

  /** @returns {string | null} */
  get textContent() {
    return textOf(this);
  }

  /** @param {string | null} value */
  set textContent(value) {
    const text = value === null || value === undefined ? '' : String(value);
    this.replaceChildren(...(text === '' ? [] : [new ServerText(text)]));
  }

  /** @param {ServerNode | null} other */
  contains(other) {
    for (let node = other; node !== null; node = node.#parent) if (node === this) return true;
    return false;
  }

  /** @param {ServerNode} other */
  isSameNode(other) {
    return this === other;
  }

  /** @param {ServerNode} other */
  compareDocumentPosition(other) {
    if (other === this) return 0;
    if (this.contains(other)) return 20;
    if (other.contains(this)) return 10;
    for (const node of walk(rootOf(this))) {
      if (node === this) return 4;
      if (node === other) return 2;
    }
    return 1;
  }

  /**
   * @template {ServerNode} T
   * @param {T} node
   * @returns {T}
   */
  appendChild(node) {
    return this.insertBefore(node, null);
  }

  /**
   * @template {ServerNode} T
   * @param {T} node
   * @param {ServerNode | null} before
   * @returns {T}
   */
  insertBefore(node, before) {
    if (before !== null && before.#parent !== this) {
      throw new DOMException('The reference node is not a child of this node.', 'NotFoundError');
    }
    if (node.contains(this)) throw new DOMException('A node cannot hold itself.', 'HierarchyRequestError');
    withReactions(() => {
      const reference = before === node ? node.#next : before;
      for (const one of node instanceof ServerFragment ? node.childNodes : [node]) this.#insert(one, reference);
    });
    return node;
  }

  /** @param {ServerNode} node @param {ServerNode | null} before */
  #insert(node, before) {
    if (node.#parent !== null) node.#parent.#detach(node);
    const previous = before === null ? this.#last : before.#previous;
    node.#parent = this;
    node.#previous = previous;
    node.#next = before;
    if (previous === null) this.#first = node;
    else previous.#next = node;
    if (before === null) this.#last = node;
    else before.#previous = node;

    if (reading || !this.isConnected) return;
    for (const element of elementsFrom(node)) {
      if (definitions.has(element)) enqueue(element, 'connectedCallback');
      else if (registry.definitionFor(element.localName) !== undefined) enqueue(element, 'upgrade');
    }
  }

  /** @param {ServerNode} node */
  #detach(node) {
    const connected = this.isConnected;
    for (const iterator of rootOf(node).iterators ?? []) iterator.leave(node);
    if (node.#previous === null) this.#first = node.#next;
    else node.#previous.#next = node.#next;
    if (node.#next === null) this.#last = node.#previous;
    else node.#next.#previous = node.#previous;
    node.#parent = null;
    node.#previous = null;
    node.#next = null;
    if (!connected) return;
    for (const element of elementsFrom(node)) {
      if (definitions.has(element)) enqueue(element, 'disconnectedCallback');
    }
  }

  /**
   * @template {ServerNode} T
   * @param {T} node
   * @returns {T}
   */
  removeChild(node) {
    if (/** @type {ServerNode} */ (node).#parent !== this) {
      throw new DOMException('The node to remove is not a child of this node.', 'NotFoundError');
    }
    withReactions(() => {
      this.#detach(node);
    });
    return node;
  }

  /**
   * @template {ServerNode} T
   * @param {ServerNode} node
   * @param {T} child
   * @returns {T}
   */
  replaceChild(node, child) {
    withReactions(() => {
      this.insertBefore(node, child);
      this.removeChild(child);
    });
    return child;
  }

  /** @param {...(ServerNode | string)} nodes */
  append(...nodes) {
    withReactions(() => {
      for (const node of asNodes(nodes)) this.insertBefore(node, null);
    });
  }

  /** @param {...(ServerNode | string)} nodes */
  prepend(...nodes) {
    withReactions(() => {
      const first = this.#first;
      for (const node of asNodes(nodes)) this.insertBefore(node, first);
    });
  }

  /** @param {...(ServerNode | string)} nodes */
  replaceChildren(...nodes) {
    withReactions(() => {
      for (const child of this.childNodes) this.#detach(child);
      this.append(...nodes);
    });
  }

  remove() {
    this.#parent?.removeChild(this);
  }

  /** @param {...(ServerNode | string)} nodes */
  before(...nodes) {
    const parent = this.#parent;
    if (parent === null) return;
    withReactions(() => {
      for (const node of asNodes(nodes)) parent.insertBefore(node, this);
    });
  }

  /** @param {...(ServerNode | string)} nodes */
  after(...nodes) {
    const parent = this.#parent;
    if (parent === null) return;
    withReactions(() => {
      const next = this.#next;
      for (const node of asNodes(nodes)) parent.insertBefore(node, next);
    });
  }

  /** @param {...(ServerNode | string)} nodes */
  replaceWith(...nodes) {
    const parent = this.#parent;
    if (parent === null) return;
    withReactions(() => {
      // Built first, because this node may be among them.
      const added = asNodes(nodes);
      let next = this.#next;
      while (next !== null && added.includes(next)) next = next.#next;
      parent.removeChild(this);
      for (const node of added) parent.insertBefore(node, next);
    });
  }

  normalize() {
    for (const node of [...walk(this)]) {
      if (!(node instanceof ServerText) || node.parentNode === null) continue;
      const next = node.nextSibling;
      if (node.data === '') node.remove();
      else if (next instanceof ServerText) {
        next.data = node.data + next.data;
        node.remove();
      }
    }
  }

  /** @param {ServerNode | null} other @returns {boolean} */
  isEqualNode(other) {
    if (other === null || this.nodeType !== other.nodeType || this.nodeValue !== other.nodeValue) return false;
    if (this instanceof ServerElement && other instanceof ServerElement) {
      if (this.localName !== other.localName || this.namespaceURI !== other.namespaceURI) return false;
      const names = this.getAttributeNames();
      if (names.length !== other.getAttributeNames().length) return false;
      if (names.some((name) => this.getAttributeNS(null, name) !== other.getAttributeNS(null, name))) return false;
    }
    const [mine, theirs] = [this.childNodes, other.childNodes];
    return mine.length === theirs.length && mine.every((node, at) => node.isEqualNode(theirs[at] ?? null));
  }

  /** @param {boolean} [deep] @returns {ServerNode} */
  cloneNode(deep = false) {
    return copy(this, deep, true);
  }

  /** @override @returns {Generator<ServerEventTarget>} */
  *eventPath() {
    yield this;
    for (let node = this.#parent; node !== null; node = node.#parent) {
      yield node;
      if (node instanceof ServerDocumentNode) yield* node.beyond;
    }
  }

  /* ParentNode, for elements, fragments and documents. */

  get children() {
    return listOf(this.childNodes.filter((node) => node instanceof ServerElement));
  }

  get childElementCount() {
    return this.children.length;
  }

  get firstElementChild() {
    let node = this.#first;
    while (node !== null && !(node instanceof ServerElement)) node = node.#next;
    return node;
  }

  get lastElementChild() {
    let node = this.#last;
    while (node !== null && !(node instanceof ServerElement)) node = node.#previous;
    return node;
  }

  get nextElementSibling() {
    let node = this.#next;
    while (node !== null && !(node instanceof ServerElement)) node = node.#next;
    return node;
  }

  get previousElementSibling() {
    let node = this.#previous;
    while (node !== null && !(node instanceof ServerElement)) node = node.#previous;
    return node;
  }

  /** @param {string} selector @returns {ServerElement | null} */
  querySelector(selector) {
    requireSelector(selector);
    for (const element of descendants(this)) if (matches(element, selector, this)) return element;
    return null;
  }

  /** @param {string} selector @returns {ServerElement[]} */
  querySelectorAll(selector) {
    requireSelector(selector);
    return listOf([...descendants(this)].filter((element) => matches(element, selector, this)));
  }

  /** @param {string} id */
  getElementById(id) {
    for (const element of descendants(this)) if (element.id === id) return element;
    return null;
  }

  /** @param {string} name */
  getElementsByTagName(name) {
    return listOf([...descendants(this)].filter((element) => name === '*' || element.localName === name.toLowerCase()));
  }

  /** @param {string} names */
  getElementsByClassName(names) {
    const wanted = names.split(/\s+/u).filter(Boolean);
    return listOf([...descendants(this)].filter((element) => wanted.every((name) => element.classList.contains(name))));
  }
}

/** A list with the method a browser's lists have. @template T @param {T[]} nodes @returns {T[] & { item: (index: number) => T | null }} */
function listOf(nodes) {
  return Object.defineProperty(/** @type {T[] & { item: (index: number) => T | null }} */ (nodes), 'item', {
    value: (/** @type {number} */ index) => nodes[index] ?? null,
  });
}

/** The top of the tree `node` is in. @param {ServerNode} node */
export function rootOf(node) {
  let root = node;
  for (let parent = root.parentNode; parent !== null; parent = root.parentNode) root = parent;
  return root;
}

/** @param {readonly (ServerNode | string)[]} nodes @returns {ServerNode[]} */
function asNodes(nodes) {
  return nodes.flatMap((node) => {
    if (node instanceof ServerFragment) return node.childNodes;
    return [node instanceof ServerNode ? node : new ServerText(String(node))];
  });
}

/** Every node under `root`, in document order. @param {ServerNode} root @returns {Generator<ServerNode>} */
function* walk(root) {
  for (let node = root.firstChild; node !== null; node = node.nextSibling) {
    yield node;
    yield* walk(node);
  }
}

/** Every element under `root`, in document order. @param {ServerNode} root @returns {Generator<ServerElement>} */
function* descendants(root) {
  for (const node of walk(root)) if (node instanceof ServerElement) yield node;
}

/** `node` and every element under it. @param {ServerNode} node @returns {ServerElement[]} */
function elementsFrom(node) {
  return [...(node instanceof ServerElement ? [node] : []), ...descendants(node)];
}

/** @param {ServerNode} node @returns {string} */
function textOf(node) {
  let text = '';
  for (const one of walk(node)) if (one instanceof ServerText) text += one.data;
  return text;
}

class ServerCharacterData extends ServerNode {
  #data;

  /** @param {unknown} [data] */
  constructor(data = '') {
    super();
    this.#data = String(data);
  }

  get data() {
    return this.#data;
  }

  set data(data) {
    this.#data = data;
  }

  get length() {
    return this.data.length;
  }

  /** @override @returns {string | null} */
  get nodeValue() {
    return this.data;
  }

  /** @param {string | null} value */
  set nodeValue(value) {
    this.data = value === null ? '' : String(value);
  }

  /** @override @returns {string | null} */
  get textContent() {
    return this.data;
  }

  /** @override @param {string | null} value */
  set textContent(value) {
    this.nodeValue = value;
  }
}

export class ServerText extends ServerCharacterData {
  /** @override */
  get nodeType() {
    return TEXT_NODE;
  }

  get nodeName() {
    return '#text';
  }

  /** @param {number} offset */
  splitText(offset) {
    const text = /** @type {ServerCharacterData} */ (this).data;
    const rest = new ServerText(text.slice(offset));
    /** @type {ServerCharacterData} */ (this).data = text.slice(0, offset);
    this.after(rest);
    return rest;
  }
}

export class ServerComment extends ServerCharacterData {
  /** @override */
  get nodeType() {
    return COMMENT_NODE;
  }

  get nodeName() {
    return '#comment';
  }
}

export class ServerFragment extends ServerNode {
  /** @override */
  get nodeType() {
    return DOCUMENT_FRAGMENT_NODE;
  }

  get nodeName() {
    return '#document-fragment';
  }
}

/** The root node of one page's tree. */
export class ServerDocumentNode extends ServerNode {
  /** Where an event goes after the tree. @type {readonly ServerEventTarget[]} */
  beyond = [];

  /** @override */
  get nodeType() {
    return DOCUMENT_NODE;
  }

  get nodeName() {
    return '#document';
  }
}

/* ── Elements ──────────────────────────────────────────────────────────── */

/** Write an attribute whose name the parser read or another element holds. @type {(element: ServerElement, name: string, value: string) => void} */
let writeAttribute;

export class ServerElement extends ServerNode {
  #localName;
  #namespace;

  /** @type {Map<string, string>} */
  #attributes = new Map();

  /** @type {ReturnType<typeof styleOf> | undefined} */
  #style;

  static {
    writeAttribute = (element, name, value) => {
      element.#write(name, value);
    };
  }

  /**
   * @param {string} localName
   * @param {string} [namespace]
   */
  constructor(localName, namespace = HTML) {
    super();
    this.#localName = localName;
    this.#namespace = namespace;
  }

  /** @override */
  get nodeType() {
    return ELEMENT_NODE;
  }

  get localName() {
    return this.#localName;
  }

  get namespaceURI() {
    return this.#namespace;
  }

  get tagName() {
    return this.#namespace === HTML ? this.#localName.toUpperCase() : this.#localName;
  }

  get nodeName() {
    return this.tagName;
  }

  get prefix() {
    return null;
  }

  /* Attributes */

  /** @param {string} name */
  #key(name) {
    return this.#namespace === HTML ? String(name).toLowerCase() : String(name);
  }

  get attributes() {
    return Array.from(this.#attributes, ([name, value]) => ({ name, localName: name, value }));
  }

  hasAttributes() {
    return this.#attributes.size > 0;
  }

  getAttributeNames() {
    return [...this.#attributes.keys()];
  }

  /** @param {string} name */
  hasAttribute(name) {
    return this.#attributes.has(this.#key(name));
  }

  /** @param {string} name @returns {string | null} */
  getAttribute(name) {
    return this.#attributes.get(this.#key(name)) ?? null;
  }

  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) {
    this.#write(this.#key(validAttribute(name)), value);
  }

  /** @param {string} key @param {unknown} value */
  #write(key, value) {
    const before = this.#attributes.get(key) ?? null;
    const text = String(value);
    withReactions(() => {
      this.#attributes.set(key, text);
      this.#attributeChanged(key, before, text);
    });
  }

  /** @param {string} name */
  removeAttribute(name) {
    this.#remove(this.#key(name));
  }

  /** @param {string} key */
  #remove(key) {
    const before = this.#attributes.get(key);
    if (before === undefined) return;
    withReactions(() => {
      this.#attributes.delete(key);
      this.#attributeChanged(key, before, null);
    });
  }

  /** @param {string} name @param {string | null} before @param {string | null} after */
  #attributeChanged(name, before, after) {
    if (definitions.get(this)?.observed.has(name) === true) {
      enqueue(this, 'attributeChangedCallback', [name, before, after, null]);
    }
  }

  /** @param {string} name @param {boolean} [force] */
  toggleAttribute(name, force) {
    validAttribute(name);
    const on = force ?? !this.hasAttribute(name);
    if (!on) this.removeAttribute(name);
    else if (!this.hasAttribute(name)) this.setAttribute(name, '');
    return on;
  }

  /** @param {string | null} _namespace @param {string} name @param {unknown} value */
  setAttributeNS(_namespace, name, value) {
    this.#write(validQualified(name, validAttribute), value);
  }

  /** The written name of an attribute, whatever its prefix is. @param {string} localName */
  #named(localName) {
    return [...this.#attributes.keys()].find((key) => key === localName || key.endsWith(`:${localName}`));
  }

  /** @param {string | null} _namespace @param {string} name */
  getAttributeNS(_namespace, name) {
    return this.#attributes.get(this.#named(name) ?? '') ?? null;
  }

  /** @param {string | null} _namespace @param {string} name */
  hasAttributeNS(_namespace, name) {
    return this.#named(name) !== undefined;
  }

  /** @param {string | null} _namespace @param {string} name */
  removeAttributeNS(_namespace, name) {
    this.#remove(this.#named(name) ?? '');
  }

  get id() {
    return this.getAttribute('id') ?? '';
  }

  set id(value) {
    this.setAttribute('id', value);
  }

  get className() {
    return this.getAttribute('class') ?? '';
  }

  set className(value) {
    this.setAttribute('class', value);
  }

  get slot() {
    return this.getAttribute('slot') ?? '';
  }

  set slot(value) {
    this.setAttribute('slot', value);
  }

  get classList() {
    return new TokenList(this, 'class');
  }

  /** @returns {ReturnType<typeof styleOf>} */
  get style() {
    this.#style ??= styleOf({
      read: () => this.getAttribute('style') ?? '',
      write: (css) => {
        this.setAttribute('style', css);
      },
    });
    return this.#style;
  }

  set style(css) {
    this.setAttribute('style', css);
  }

  /** @returns {Record<string, string | undefined>} */
  get dataset() {
    /** @param {string | symbol} name */
    const written = (name) => `data-${String(name).replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`;
    return new Proxy(/** @type {Record<string, string | undefined>} */ ({}), {
      get: (_target, name) => (typeof name === 'symbol' ? undefined : (this.getAttribute(written(name)) ?? undefined)),
      has: (_target, name) => this.hasAttribute(written(name)),
      set: (_target, name, value) => {
        this.setAttribute(dataAttribute(String(name)), value);
        return true;
      },
      deleteProperty: (_target, name) => {
        this.removeAttribute(written(name));
        return true;
      },
    });
  }

  /* Selectors */

  /** @param {string} selector */
  matches(selector) {
    return matches(this, selector, this);
  }

  /** @param {string} selector @returns {ServerElement | null} */
  closest(selector) {
    if (matches(this, selector, this)) return this;
    for (let element = this.parentElement; element !== null; element = element.parentElement) {
      if (matches(element, selector, this)) return element;
    }
    return null;
  }

  /* HTML */

  /** @returns {string} */
  get innerHTML() {
    return serializeChildren(this);
  }

  /** @param {string} html */
  set innerHTML(html) {
    this.replaceChildren(fragmentOf(markup.read(html, 'innerHTML'), this));
  }

  /** @returns {string} */
  get outerHTML() {
    return serializeNode(this);
  }

  /** @param {string} html */
  set outerHTML(html) {
    this.replaceWith(fragmentOf(markup.read(html, 'outerHTML'), this.parentElement ?? this));
  }

  /** @param {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} position @param {ServerNode} node */
  #insertAt(position, node) {
    if (position === 'beforebegin') this.before(node);
    else if (position === 'afterbegin') this.prepend(node);
    else if (position === 'beforeend') this.append(node);
    else this.after(node);
  }

  /** @param {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} position @param {unknown} html */
  insertAdjacentHTML(position, html) {
    this.#insertAt(position, fragmentOf(markup.read(html, 'insertAdjacentHTML'), this));
  }

  /** @param {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} position @param {ServerElement} element */
  insertAdjacentElement(position, element) {
    this.#insertAt(position, element);
    return element;
  }

  /** @param {'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend'} position @param {string} text */
  insertAdjacentText(position, text) {
    this.#insertAt(position, new ServerText(text));
  }

  /* Boxes, which are all empty */

  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  getClientRects() {
    return [];
  }

  getAnimations() {
    return [];
  }

  scrollIntoView() {}
  scrollTo() {}
  scrollBy() {}
  scrollTop = 0;
  scrollLeft = 0;

  attachShadow() {
    throw new Error(`<${this.localName}> attaches a shadow root, which the server's DOM doesn't hold.`);
  }

  get shadowRoot() {
    return null;
  }
}

// The standard puts these on `Element`, and the sanitizer takes them from there.
for (const name of ['remove', 'replaceWith', 'before', 'after', 'append', 'prepend', 'replaceChildren', 'children']) {
  Object.defineProperty(ServerElement.prototype, name, {
    ...Object.getOwnPropertyDescriptor(ServerNode.prototype, name),
  });
}

for (const name of ['clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight']) {
  Object.defineProperty(ServerElement.prototype, name, { get: () => 0, configurable: true });
}

/** The tokens of one attribute. */
class TokenList {
  #element;
  #attribute;

  /** @param {ServerElement} element @param {string} attribute */
  constructor(element, attribute) {
    this.#element = element;
    this.#attribute = attribute;
  }

  #tokens() {
    return [...new Set((this.#element.getAttribute(this.#attribute) ?? '').split(/\s+/u).filter(Boolean))];
  }

  /** @param {readonly string[]} tokens */
  #write(tokens) {
    if (tokens.length === 0 && !this.#element.hasAttribute(this.#attribute)) return;
    this.#element.setAttribute(this.#attribute, tokens.join(' '));
  }

  get length() {
    return this.#tokens().length;
  }

  get value() {
    return this.#element.getAttribute(this.#attribute) ?? '';
  }

  /** @param {string} token */
  contains(token) {
    return this.#tokens().includes(token);
  }

  /** @param {...string} tokens */
  add(...tokens) {
    this.#write([...new Set([...this.#tokens(), ...validTokens(tokens)])]);
  }

  /** @param {...string} tokens */
  remove(...tokens) {
    validTokens(tokens);
    this.#write(this.#tokens().filter((token) => !tokens.includes(token)));
  }

  /** @param {string} token @param {boolean} [force] */
  toggle(token, force) {
    const on = force ?? !this.contains(token);
    if (on) this.add(token);
    else this.remove(token);
    return on;
  }

  /** @param {string} token @param {string} next */
  replace(token, next) {
    validTokens([token, next]);
    if (!this.contains(token)) return false;
    this.#write(this.#tokens().map((one) => (one === token ? next : one)));
    return true;
  }

  toString() {
    return this.value;
  }

  [Symbol.iterator]() {
    return this.#tokens()[Symbol.iterator]();
  }
}

export class ServerHTMLElement extends ServerElement {
  /**
   * A custom element is constructed by its class, and an upgrade constructs over the
   * element that is already in the page.
   *
   * @param {string} [localName] given only for an element no class defines
   */
  constructor(localName) {
    const over = upgrading.at(-1);
    if (over !== undefined && over !== null && registry.definitionOf(new.target) === definitions.get(over)) {
      upgrading[upgrading.length - 1] = null;
      return /** @type {ServerHTMLElement} */ (over);
    }
    const definition = registry.definitionOf(new.target);
    const name = definition?.name ?? localName;
    if (name === undefined) throw new TypeError(`${new.target.name} is not a defined element, so it can't be constructed.`);
    super(name);
    if (definition !== undefined) definitions.set(this, definition);
  }

  focus() {
    if (this.isConnected && isFocusable(this)) moveFocus(this);
  }

  blur() {
    if (focused() === this) moveFocus(null);
  }

  click() {
    if (this.matches(':disabled')) return;
    const press = pressed(this);
    const passed = this.dispatchEvent(eventOf('PointerEvent', 'click', { bubbles: true, cancelable: true, composed: true, detail: 1 }));
    if (!passed) press?.undo();
    else if (press?.changed === true && this.isConnected) {
      this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  get innerText() {
    return this.textContent ?? '';
  }

  set innerText(text) {
    this.textContent = text;
  }

  get contentEditable() {
    const written = this.getAttribute('contenteditable')?.toLowerCase();
    if (written === '' || written === 'true') return 'true';
    return written === 'false' || written === 'plaintext-only' ? written : 'inherit';
  }

  set contentEditable(value) {
    if (value === 'inherit') this.removeAttribute('contenteditable');
    else this.setAttribute('contenteditable', value);
  }

  get isContentEditable() {
    const nearest = /** @type {ServerHTMLElement | null} */ (this.closest('[contenteditable]'));
    return nearest !== null && nearest.contentEditable !== 'false';
  }

  get offsetParent() {
    return null;
  }
}

// A script reads these names, and no class of the standard starts with "Server".
Object.defineProperty(ServerHTMLElement, 'name', { value: 'HTMLElement' });

/** What takes the focus without a `tabindex`. */
const FOCUSABLE = 'a[href], area[href], button, input:not([type="hidden" i]), select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable]';

/** What a page that isn't drawn can know to be out of sight. */
const OUT_OF_SIGHT = '[hidden], [inert], dialog:not([open]), details:not([open]) > :not(summary)';

/** @param {ServerElement} element */
function isFocusable(element) {
  if (element.matches(':disabled') || element.closest(OUT_OF_SIGHT) !== null) return false;
  const panel = element.closest('[popover]');
  if (panel !== null && !panel.matches(':popover-open')) return false;
  return element.hasAttribute('tabindex') || element.matches(FOCUSABLE);
}

/** The running page's document, which holds what has the focus. */
const page = () => /** @type {{ activeElement: unknown, body: unknown } | undefined} */ (/** @type {unknown} */ (globalThis.document));

/** @returns {ServerHTMLElement | null} */
function focused() {
  const active = page()?.activeElement;
  return active instanceof ServerHTMLElement && active !== page()?.body ? active : null;
}

/** @param {ServerHTMLElement | null} next */
function moveFocus(next) {
  const document = page();
  const previous = focused();
  if (document === undefined || previous === next) return;
  document.activeElement = next;
  /** @param {ServerHTMLElement | null} element @param {string} type @param {ServerHTMLElement | null} relatedTarget */
  const tell = (element, type, relatedTarget) => {
    element?.dispatchEvent(eventOf('FocusEvent', type, { bubbles: type.startsWith('focus') && type !== 'focus', composed: true, relatedTarget }));
  };
  tell(previous, 'blur', next);
  tell(previous, 'focusout', next);
  if (focused() !== next) return;
  tell(next, 'focus', previous);
  tell(next, 'focusin', previous);
}

/** Give the focus to what an opened element holds for it. @param {ServerHTMLElement} element @param {boolean} orItself */
function focusInside(element, orItself) {
  const inside = [element, .../** @type {ServerHTMLElement[]} */ (element.querySelectorAll('*'))].filter(isFocusable);
  const wanted = inside.find((one) => one.hasAttribute('autofocus'));
  if (wanted !== undefined) wanted.focus();
  else if (orItself) moveFocus(inside[0] ?? element);
}

for (const name of ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft']) {
  Object.defineProperty(ServerHTMLElement.prototype, name, { get: () => 0, configurable: true });
}

export class ServerSVGElement extends ServerElement {
  /** @param {string} localName */
  constructor(localName) {
    super(localName, SVG);
  }
}

/** A `<template>`, whose children live in `content` and stay inert. */
export class ServerTemplateElement extends ServerHTMLElement {
  content = new ServerFragment();

  constructor() {
    super('template');
  }

  /** @override */
  get innerHTML() {
    return serializeChildren(this.content);
  }

  /** @override @param {string} html */
  set innerHTML(html) {
    this.content.replaceChildren(fragmentOf(markup.read(html, 'innerHTML'), this));
  }
}

/**
 * The properties that reflect an attribute, by the elements that have them. A name maps
 * to its attribute when the two differ.
 *
 * @typedef {{ text?: readonly string[], flag?: readonly string[], number?: readonly string[], url?: readonly string[] }} Reflected
 */

/** @type {Record<string, string>} */
const ATTRIBUTE_OF = { htmlFor: 'for', defaultValue: 'value', defaultChecked: 'checked', httpEquiv: 'http-equiv' };

/** @type {Reflected} */
const EVERY = {
  text: ['title', 'lang', 'dir', 'nonce', 'accessKey', 'enterKeyHint', 'inputMode', 'autocapitalize'],
  flag: ['hidden', 'inert', 'autofocus'],
};

/** @type {Record<string, Reflected>} */
const REFLECTED = {
  a: { text: ['target', 'rel', 'download', 'type', 'hreflang'], url: ['href'] },
  area: { text: ['target', 'rel', 'alt'], url: ['href'] },
  audio: { url: ['src'], flag: ['controls', 'loop', 'autoplay'], text: ['preload'] },
  button: { text: ['type', 'name', 'value'], flag: ['disabled'] },
  col: { number: ['span'] },
  details: { flag: ['open'], text: ['name'] },
  dialog: { flag: ['open'] },
  fieldset: { text: ['name'], flag: ['disabled'] },
  form: { text: ['action', 'method', 'enctype', 'name', 'target'], flag: ['noValidate'] },
  iframe: { url: ['src'], text: ['name', 'allow', 'loading', 'srcdoc', 'referrerPolicy'] },
  img: {
    url: ['src'],
    text: ['alt', 'srcset', 'sizes', 'loading', 'decoding', 'crossOrigin', 'referrerPolicy', 'fetchPriority'],
    number: ['width', 'height'],
    flag: ['isMap'],
  },
  input: {
    text: ['type', 'name', 'placeholder', 'min', 'max', 'step', 'pattern', 'autocomplete', 'accept', 'defaultValue'],
    flag: ['disabled', 'required', 'readOnly', 'multiple', 'defaultChecked'],
    number: ['maxLength', 'minLength', 'size'],
  },
  label: { text: ['htmlFor'] },
  li: { number: ['value'] },
  link: { url: ['href'], text: ['rel', 'as', 'type', 'media', 'integrity', 'crossOrigin', 'fetchPriority'] },
  meta: { text: ['name', 'content', 'httpEquiv'] },
  meter: { number: ['value', 'min', 'max', 'low', 'high', 'optimum'] },
  ol: { flag: ['reversed'], number: ['start'] },
  optgroup: { text: ['label'], flag: ['disabled'] },
  option: { text: ['value', 'label'], flag: ['disabled'] },
  output: { text: ['name'] },
  progress: { number: ['value', 'max'] },
  script: { url: ['src'], text: ['type', 'integrity', 'crossOrigin'], flag: ['noModule', 'defer'] },
  select: { text: ['name', 'autocomplete'], flag: ['disabled', 'required', 'multiple'], number: ['size'] },
  source: { url: ['src'], text: ['srcset', 'sizes', 'type', 'media'] },
  style: { text: ['media', 'type'] },
  td: { number: ['colSpan', 'rowSpan'], text: ['headers'] },
  textarea: {
    text: ['name', 'placeholder', 'autocomplete', 'wrap'],
    flag: ['disabled', 'required', 'readOnly'],
    number: ['rows', 'cols', 'maxLength', 'minLength'],
  },
  th: { number: ['colSpan', 'rowSpan'], text: ['headers', 'scope'] },
  time: { text: ['dateTime'] },
  video: { url: ['src', 'poster'], flag: ['controls', 'loop', 'autoplay', 'playsInline'], text: ['preload'] },
};

/** @param {object} prototype @param {Reflected} reflected */
function reflect(prototype, { text = [], flag = [], number = [], url = [] }) {
  /**
   * @param {string} name
   * @param {(element: ServerElement, attribute: string) => unknown} get
   * @param {(element: ServerElement, attribute: string, value: unknown) => void} set
   */
  const define = (name, get, set) => {
    const attribute = ATTRIBUTE_OF[name] ?? name.toLowerCase();
    Object.defineProperty(prototype, name, {
      get() {
        return get(/** @type {ServerElement} */ (this), attribute);
      },
      set(value) {
        set(/** @type {ServerElement} */ (this), attribute, value);
      },
      configurable: true,
      enumerable: true,
    });
  };
  /** @param {ServerElement} element @param {string} attribute @param {unknown} value */
  const write = (element, attribute, value) => {
    element.setAttribute(attribute, value);
  };
  for (const name of text) define(name, (element, attribute) => element.getAttribute(attribute) ?? '', write);
  for (const name of number) define(name, (element, attribute) => Number(element.getAttribute(attribute) ?? 0), write);
  for (const name of flag) {
    define(
      name,
      (element, attribute) => element.hasAttribute(attribute),
      (element, attribute, value) => {
        element.toggleAttribute(attribute, Boolean(value));
      },
    );
  }
  for (const name of url) {
    define(
      name,
      (element, attribute) => {
        const written = element.getAttribute(attribute);
        if (written === null) return '';
        try {
          return new URL(written, globalThis.document.baseURI).href;
        } catch {
          return written;
        }
      },
      write,
    );
  }
}

reflect(ServerHTMLElement.prototype, EVERY);

/** What the keyboard reaches without a `tabindex`. */
const REACHED = 'a[href], area[href], button, input, select, textarea, summary, iframe, [contenteditable]';

Object.defineProperties(ServerHTMLElement.prototype, {
  tabIndex: {
    /** @this {ServerHTMLElement} */
    get() {
      const written = Number.parseInt(this.getAttribute('tabindex') ?? '', 10);
      return Number.isNaN(written) ? (this.matches(REACHED) ? 0 : -1) : written;
    },
    /** @this {ServerHTMLElement} @param {unknown} value */
    set(value) {
      this.setAttribute('tabindex', value);
    },
    configurable: true,
  },
  draggable: {
    /** @this {ServerHTMLElement} */
    get() {
      const written = this.getAttribute('draggable')?.toLowerCase();
      return written === 'true' || (written !== 'false' && this.matches('img, a[href]'));
    },
    /** @this {ServerHTMLElement} @param {unknown} value */
    set(value) {
      this.setAttribute('draggable', Boolean(value));
    },
    configurable: true,
  },
});

/** The properties that reflect `role` and the `aria-` attributes. Each is null without its attribute. */
const ARIA =
  'Atomic AutoComplete BrailleLabel BrailleRoleDescription Busy Checked ColCount ColIndex ColIndexText ColSpan Current Description Disabled Expanded HasPopup Hidden Invalid KeyShortcuts Label Level Live Modal MultiLine MultiSelectable Orientation Placeholder PosInSet Pressed ReadOnly Relevant Required RoleDescription RowCount RowIndex RowIndexText RowSpan Selected SetSize Sort ValueMax ValueMin ValueNow ValueText';

for (const [name, attribute] of [
  ['role', 'role'],
  ...ARIA.split(' ').map((state) => [`aria${state}`, `aria-${state.toLowerCase()}`]),
]) {
  Object.defineProperty(ServerElement.prototype, String(name), {
    /** @this {ServerElement} */
    get() {
      return this.getAttribute(String(attribute));
    },
    /** @this {ServerElement} @param {unknown} value */
    set(value) {
      if (value === null || value === undefined) this.removeAttribute(String(attribute));
      else this.setAttribute(String(attribute), value);
    },
    configurable: true,
  });
}

/** The class of each built-in element, by the name a script knows it by. @type {Record<string, string>} */
const BUILT_IN = {
  HTMLAnchorElement: 'a',
  HTMLAreaElement: 'area',
  HTMLBRElement: 'br',
  HTMLBaseElement: 'base',
  HTMLBodyElement: 'body',
  HTMLButtonElement: 'button',
  HTMLCanvasElement: 'canvas',
  HTMLDListElement: 'dl',
  HTMLDataElement: 'data',
  HTMLDataListElement: 'datalist',
  HTMLDetailsElement: 'details',
  HTMLDialogElement: 'dialog',
  HTMLDivElement: 'div',
  HTMLEmbedElement: 'embed',
  HTMLFieldSetElement: 'fieldset',
  HTMLFormElement: 'form',
  HTMLHRElement: 'hr',
  HTMLHeadElement: 'head',
  HTMLHeadingElement: 'h1 h2 h3 h4 h5 h6',
  HTMLHtmlElement: 'html',
  HTMLIFrameElement: 'iframe',
  HTMLImageElement: 'img',
  HTMLInputElement: 'input',
  HTMLLIElement: 'li',
  HTMLLabelElement: 'label',
  HTMLLegendElement: 'legend',
  HTMLLinkElement: 'link',
  HTMLMapElement: 'map',
  HTMLMenuElement: 'menu',
  HTMLMetaElement: 'meta',
  HTMLMeterElement: 'meter',
  HTMLModElement: 'ins del',
  HTMLOListElement: 'ol',
  HTMLObjectElement: 'object',
  HTMLOptGroupElement: 'optgroup',
  HTMLOptionElement: 'option',
  HTMLOutputElement: 'output',
  HTMLParagraphElement: 'p',
  HTMLPictureElement: 'picture',
  HTMLPreElement: 'pre',
  HTMLProgressElement: 'progress',
  HTMLQuoteElement: 'blockquote q',
  HTMLScriptElement: 'script',
  HTMLSelectElement: 'select',
  HTMLSlotElement: 'slot',
  HTMLSourceElement: 'source',
  HTMLSpanElement: 'span',
  HTMLStyleElement: 'style',
  HTMLTableCaptionElement: 'caption',
  HTMLTableCellElement: 'td th',
  HTMLTableColElement: 'col colgroup',
  HTMLTableElement: 'table',
  HTMLTableRowElement: 'tr',
  HTMLTableSectionElement: 'thead tbody tfoot',
  HTMLTextAreaElement: 'textarea',
  HTMLTimeElement: 'time',
  HTMLTitleElement: 'title',
  HTMLTrackElement: 'track',
  HTMLUListElement: 'ul',
};

/** The elements of the standard without a class of their own. */
const PLAIN = new Set(
  (
    'abbr address article aside b bdi bdo cite code dd dfn dt em figcaption figure footer header hgroup i kbd main mark ' +
    'nav noscript rp rt ruby s samp search section small strong sub summary sup u var wbr ' +
    'acronym basefont big center nobr noembed noframes plaintext rb rtc strike tt'
  ).split(' '),
);

/** @type {Map<string, typeof ServerHTMLElement>} */
const classes = new Map([['template', /** @type {typeof ServerHTMLElement} */ (/** @type {unknown} */ (ServerTemplateElement))]]);

/** @param {string} name @param {typeof ServerHTMLElement} [parent] */
const classNamed = (name, parent = ServerHTMLElement) => /** @type {typeof ServerHTMLElement} */ ({ [name]: class extends parent {} }[name]);

/** The built-in classes by the name a script knows them by. @type {Record<string, typeof ServerHTMLElement>} */
export const elementClasses = {
  HTMLTemplateElement: /** @type {typeof ServerHTMLElement} */ (classes.get('template')),
  HTMLUnknownElement: classNamed('HTMLUnknownElement'),
  HTMLMediaElement: classNamed('HTMLMediaElement'),
};

/** @param {string} name @param {readonly string[]} tags @param {typeof ServerHTMLElement} [parent] */
function defineBuiltIn(name, tags, parent) {
  const element = classNamed(name, parent);
  elementClasses[name] = element;
  for (const tag of tags) {
    classes.set(tag, element);
    const reflected = REFLECTED[tag];
    if (reflected !== undefined) reflect(element.prototype, reflected);
  }
}
for (const [name, tags] of Object.entries(BUILT_IN)) defineBuiltIn(name, tags.split(' '));
defineBuiltIn('HTMLAudioElement', ['audio'], elementClasses.HTMLMediaElement);
defineBuiltIn('HTMLVideoElement', ['video'], elementClasses.HTMLMediaElement);

/* The parts of a link's address, which its `href` holds. */
for (const name of ['HTMLAnchorElement', 'HTMLAreaElement']) {
  const { prototype } = /** @type {typeof ServerHTMLElement} */ (elementClasses[name]);
  for (const part of /** @type {const} */ (['hash', 'host', 'hostname', 'pathname', 'port', 'protocol', 'search', 'username', 'password'])) {
    Object.defineProperty(prototype, part, {
      /** @this {{ href: string }} */
      get() {
        return URL.canParse(this.href) ? new URL(this.href)[part] : part === 'protocol' ? ':' : '';
      },
      /** @this {{ href: string }} @param {unknown} value */
      set(value) {
        if (!URL.canParse(this.href)) return;
        const url = new URL(this.href);
        url[part] = String(value);
        this.href = url.href;
      },
      configurable: true,
    });
  }
  Object.defineProperties(prototype, {
    origin: {
      /** @this {{ href: string }} */
      get() {
        return URL.canParse(this.href) ? new URL(this.href).origin : '';
      },
      configurable: true,
    },
    toString: {
      /** @this {{ href: string }} */
      value() {
        return this.href;
      },
      configurable: true,
    },
  });
}
Object.defineProperty(elementClasses.HTMLAnchorElement?.prototype, 'text', {
  /** @this {ServerElement} */
  get() {
    return this.textContent;
  },
  /** @this {ServerElement} @param {string} text */
  set(text) {
    this.textContent = text;
  },
  configurable: true,
});
Object.defineProperty(elementClasses.HTMLButtonElement?.prototype, 'type', {
  /** @this {ServerElement} */
  get() {
    const written = this.getAttribute('type')?.toLowerCase();
    return written === 'reset' || written === 'button' ? written : 'submit';
  },
  /** @this {ServerElement} @param {unknown} value */
  set(value) {
    this.setAttribute('type', value);
  },
  configurable: true,
});
Object.defineProperty(elementClasses.HTMLIFrameElement?.prototype, 'srcdoc', {
  /** @this {ServerElement} */
  get() {
    return this.getAttribute('srcdoc') ?? '';
  },
  /** @this {ServerElement} @param {unknown} value */
  set(value) {
    this.setAttribute('srcdoc', markup.read(value, 'srcdoc'));
  },
  configurable: true,
});

defineControls(elementClasses);
defineOverlays({
  HTMLElement: ServerHTMLElement,
  HTMLDialogElement: /** @type {typeof ServerHTMLElement} */ (elementClasses.HTMLDialogElement),
  focused,
  focusInside,
});

/* ── Creating and copying ──────────────────────────────────────────────── */

/**
 * @param {string} localName
 * @param {string} [namespace]
 * @param {boolean} [live] whether a defined class constructs it now. A template's content
 *   stays inert.
 * @returns {ServerElement}
 */
export function createElement(localName, namespace = HTML, live = true) {
  if (namespace === SVG) return new ServerSVGElement(localName);
  if (namespace !== HTML) return new ServerElement(localName, namespace);
  const definition = live ? registry.definitionFor(localName) : undefined;
  if (definition !== undefined) {
    // The stack belongs to upgrades, and this element is new.
    upgrading.push(null);
    try {
      return new definition.constructor();
    } finally {
      upgrading.pop();
    }
  }
  const plain = PLAIN.has(localName) || localName.includes('-');
  const known = classes.get(localName) ?? (plain ? ServerHTMLElement : /** @type {typeof ServerHTMLElement} */ (elementClasses.HTMLUnknownElement));
  return new known(localName);
}

/**
 * @param {ServerNode} node
 * @param {boolean} deep
 * @param {boolean} live
 * @returns {ServerNode}
 */
export function copy(node, deep, live) {
  /** @type {ServerNode} */
  let made;
  if (node instanceof ServerText) made = new ServerText(node.data);
  else if (node instanceof ServerComment) made = new ServerComment(node.data);
  else if (node instanceof ServerElement) {
    const element = createElement(node.localName, node.namespaceURI, live);
    for (const { name, value } of node.attributes) writeAttribute(element, name, value);
    if (element instanceof ServerTemplateElement && node instanceof ServerTemplateElement && deep) {
      for (const child of node.content.childNodes) element.content.appendChild(copy(child, true, false));
    }
    made = element;
  } else made = new ServerFragment();
  if (deep) for (const child of node.childNodes) made.appendChild(copy(child, true, live));
  return made;
}

/* ── Walking ───────────────────────────────────────────────────────────── */

/** @param {ServerNode} node @param {number} show */
function shown(node, show) {
  return (show & (1 << (node.nodeType - 1))) !== 0;
}

/** What a browser's `TreeWalker` does without a filter function. */
export class ServerTreeWalker {
  root;
  whatToShow;

  /** @type {ServerNode} */
  currentNode;

  /** @param {ServerNode} root @param {number} [whatToShow] */
  constructor(root, whatToShow = 0xffffffff) {
    this.root = root;
    this.currentNode = root;
    this.whatToShow = whatToShow >>> 0;
  }

  /** @returns {ServerNode | null} */
  nextNode() {
    for (let node = following(this.currentNode, this.root); node !== null; node = following(node, this.root)) {
      if (!shown(node, this.whatToShow)) continue;
      this.currentNode = node;
      return node;
    }
    return null;
  }
}

/** The node after `node` in document order, within `root`. @param {ServerNode} node @param {ServerNode} root */
function following(node, root) {
  if (node.firstChild !== null) return node.firstChild;
  for (let at = /** @type {ServerNode | null} */ (node); at !== null && at !== root; at = at.parentNode) {
    if (at.nextSibling !== null) return at.nextSibling;
  }
  return null;
}

/** The node before `node` in document order. @param {ServerNode} node */
function preceding(node) {
  let before = node.previousSibling;
  if (before === null) return node.parentNode;
  while (before.lastChild !== null) before = before.lastChild;
  return before;
}

/** A `NodeIterator`, which stays valid when the node it stands on leaves the tree. */
export class ServerNodeIterator {
  root;
  whatToShow;

  /** @type {ServerNode} */
  #reference;
  #beforeReference = true;

  /** @param {ServerNode} root @param {number} [whatToShow] */
  constructor(root, whatToShow = 0xffffffff) {
    this.root = root;
    this.#reference = root;
    this.whatToShow = whatToShow >>> 0;
    const top = rootOf(root);
    top.iterators ??= new Set();
    top.iterators.add(this);
  }

  /** @returns {ServerNode | null} */
  nextNode() {
    let node = /** @type {ServerNode | null} */ (this.#reference);
    for (;;) {
      if (this.#beforeReference) this.#beforeReference = false;
      else node = following(this.#reference, this.root);
      if (node === null) {
        this.detach();
        return null;
      }
      this.#reference = node;
      if (shown(node, this.whatToShow)) return node;
    }
  }

  /** `node` is about to leave the tree. @param {ServerNode} node */
  leave(node) {
    if (node === this.root || !node.contains(this.#reference)) return;
    this.#reference = preceding(node) ?? this.root;
    this.#beforeReference = false;
  }

  detach() {
    rootOf(this.root).iterators?.delete(this);
  }
}

/* ── HTML in and out ───────────────────────────────────────────────────── */

/**
 * @typedef {{
 *   nodeName: string,
 *   tagName?: string,
 *   namespaceURI?: string,
 *   attrs?: Array<{ name: string, value: string, prefix?: string }>,
 *   childNodes?: Parsed[],
 *   content?: Parsed,
 *   value?: string,
 *   data?: string,
 * }} Parsed
 */

/**
 * @param {Parsed} parsed
 * @returns {ServerNode | null} null for a doctype
 */
function nodeFrom(parsed) {
  if (parsed.nodeName === '#text') return new ServerText(parsed.value);
  if (parsed.nodeName === '#comment') return new ServerComment(parsed.data);
  if (parsed.tagName === undefined) return null;
  const element = createElement(parsed.tagName, parsed.namespaceURI, false);
  for (const { name, value, prefix } of parsed.attrs ?? []) {
    writeAttribute(element, prefix === undefined || prefix === '' ? name : `${prefix}:${name}`, value);
  }
  if (element instanceof ServerTemplateElement) fill(element.content, parsed.content);
  else fill(element, parsed);
  return element;
}

/** @param {ServerNode} parent @param {Parsed | undefined} parsed */
function fill(parent, parsed) {
  for (const child of parsed?.childNodes ?? []) {
    const node = nodeFrom(child);
    if (node !== null) parent.appendChild(node);
  }
}

/**
 * HTML as the children of `context`. Its elements are inert until they enter a page. A
 * template belongs to a document without scripts, so a `<noscript>` in it holds elements.
 *
 * @param {string} html
 * @param {ServerElement} context
 * @returns {ServerFragment}
 */
export function fragmentOf(html, context) {
  const fragment = new ServerFragment();
  const parsed =
    context.localName === 'template'
      ? parseFragment(html, { scriptingEnabled: false })
      : parseFragment(
          /** @type {never} */ ({
            nodeName: context.localName,
            tagName: context.localName,
            attrs: [],
            namespaceURI: context.namespaceURI,
            childNodes: [],
          }),
          html,
        );
  fill(fragment, /** @type {Parsed} */ (/** @type {unknown} */ (parsed)));
  return fragment;
}

/** Whether a document is being read, so its elements wait for the page to start. */
let reading = false;

/**
 * A document's tree. No element upgrades until the page asks the registry, because its
 * application hasn't started.
 *
 * @param {string} html
 * @returns {ServerDocumentNode}
 */
export function documentOf(html) {
  const root = new ServerDocumentNode();
  reading = true;
  try {
    fill(root, /** @type {Parsed} */ (/** @type {unknown} */ (parse(html))));
  } finally {
    reading = false;
  }
  return root;
}

const VOID = new Set(VOID_ELEMENTS);
const RAW = new Set(RAW_ELEMENTS);

/** @param {string} text */
function escapeText(text) {
  return text.replace(/&/gu, '&amp;').replace(/\u00a0/gu, '&nbsp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

/** @param {ServerNode} node @returns {string} */
function serializeChildren(node) {
  let html = '';
  for (let child = node.firstChild; child !== null; child = child.nextSibling) html += serializeNode(child);
  return html;
}

/** @param {ServerNode} node @returns {string} */
export function serializeNode(node) {
  if (node instanceof ServerText) {
    const parent = node.parentElement;
    return parent !== null && parent.namespaceURI === HTML && RAW.has(parent.localName) ? node.data : escapeText(node.data);
  }
  if (node instanceof ServerComment) return `<!--${node.data}-->`;
  if (!(node instanceof ServerElement)) return serializeChildren(node);
  let open = `<${node.localName}`;
  for (const { name, value } of node.attributes) open += ` ${name}="${escapeText(value).replace(/"/gu, '&quot;')}"`;
  if (node.namespaceURI === HTML && VOID.has(node.localName)) return `${open}>`;
  const inside = serializeChildren(node instanceof ServerTemplateElement ? node.content : node);
  return `${open}>${inside}</${node.localName}>`;
}

/** Whether a namespace is one the DOM knows. @param {string | null} namespace */
export function namespaceOf(namespace) {
  if (namespace === null || namespace === HTML || namespace === SVG || namespace === MATHML) return namespace ?? '';
  throw new Error(`The server's DOM doesn't know the namespace ${namespace}.`);
}
