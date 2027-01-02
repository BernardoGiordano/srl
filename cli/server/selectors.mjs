/**
 * The CSS selectors the server's DOM answers. ADR-0162.
 *
 * It covers types, `*`, ids, classes, attributes, the four combinators, lists, and the
 * pseudo-classes that a page without a pointer or a layout can answer. Any other selector
 * throws, because a quiet mismatch would render another page than the browser does.
 */

import { isModal, isPopoverOpen } from './overlays.mjs';

/** @import { ServerElement } from './dom.mjs' */

/** @typedef {(element: ServerElement, scope: object | null) => boolean} Test */

/**
 * One compound selector and how it relates to the one before it.
 *
 * @typedef {{ combinator: ' ' | '>' | '+' | '~' | null, test: Test }} Compound
 */

/** @type {Map<string, Compound[][]>} */
const compiled = new Map();

/**
 * Whether `element` matches `selector`. `scope` is what `:scope` names.
 *
 * @param {ServerElement} element
 * @param {string} selector
 * @param {object | null} [scope]
 * @returns {boolean}
 */
export function matches(element, selector, scope = null) {
  return requireSelector(selector).some((complex) => matchesComplex(element, complex, complex.length - 1, scope));
}

/** A selector as it is matched, or a `SyntaxError`, which an empty page owes too. @param {string} selector */
export function requireSelector(selector) {
  let list = compiled.get(selector);
  if (list === undefined) {
    list = new SelectorParser(String(selector)).list();
    compiled.set(selector, list);
  }
  return list;
}

/**
 * @param {ServerElement} element
 * @param {readonly Compound[]} complex
 * @param {number} at
 * @param {object | null} scope
 * @returns {boolean}
 */
function matchesComplex(element, complex, at, scope) {
  const compound = complex[at];
  if (compound === undefined || !compound.test(element, scope)) return false;
  switch (compound.combinator) {
    case null:
      return true;
    case '>': {
      const parent = element.parentElement;
      return parent !== null && matchesComplex(parent, complex, at - 1, scope);
    }
    case '+': {
      const before = element.previousElementSibling;
      return before !== null && matchesComplex(before, complex, at - 1, scope);
    }
    case '~':
      for (let before = element.previousElementSibling; before !== null; before = before.previousElementSibling) {
        if (matchesComplex(before, complex, at - 1, scope)) return true;
      }
      return false;
    case ' ':
      for (let above = element.parentElement; above !== null; above = above.parentElement) {
        if (matchesComplex(above, complex, at - 1, scope)) return true;
      }
      return false;
  }
}

const NAME = /(?:\\[\da-f]{1,6}\s?|\\[^\n]|[\w-]|[^\0-\x7f])+/iuy;
const ATTRIBUTE =
  /\[\s*([\w:.-]+)\s*(?:([~|^$*]?=)\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s\]]+))\s*(i)?\s*)?\]/uy;

/** Elements `:disabled` can match. */
const CONTROLS = new Set(['button', 'fieldset', 'input', 'optgroup', 'option', 'select', 'textarea']);

/** Elements `:required` and `:optional` can match. */
const ANSWERED = new Set(['input', 'select', 'textarea']);

/** @param {ServerElement} element */
function isDisabled(element) {
  if (!CONTROLS.has(element.localName)) return false;
  if (element.hasAttribute('disabled')) return true;
  if (element.localName === 'option') return element.parentElement?.localName === 'optgroup' && element.parentElement.hasAttribute('disabled');
  for (let group = element.parentElement; group !== null; group = group.parentElement) {
    if (group.localName !== 'fieldset' || !group.hasAttribute('disabled')) continue;
    // What its first legend holds stays enabled.
    const legend = group.children.find(({ localName }) => localName === 'legend');
    if (legend?.contains(element) !== true) return true;
  }
  return false;
}

/** @param {ServerElement} element @returns {string} */
function languageOf(element) {
  for (let one = /** @type {ServerElement | null} */ (element); one !== null; one = one.parentElement) {
    const lang = one.getAttribute('lang');
    if (lang !== null) return lang.toLowerCase();
  }
  return '';
}

/**
 * Where an element stands among its siblings, from 1.
 *
 * @param {ServerElement} element
 * @param {boolean} fromEnd
 * @param {(sibling: ServerElement) => boolean} counts
 */
function positionOf(element, fromEnd, counts) {
  let position = 1;
  const next = (/** @type {ServerElement} */ one) => (fromEnd ? one.nextElementSibling : one.previousElementSibling);
  for (let one = next(element); one !== null; one = next(one)) if (counts(one)) position += 1;
  return position;
}

/** The element that has the focus. */
const focused = () => /** @type {{ activeElement?: unknown } | undefined} */ (/** @type {unknown} */ (globalThis.document))?.activeElement;

/** What each pseudo-class without an argument asks. @type {Record<string, Test>} */
const PSEUDO = {
  scope: (element, scope) => (scope !== null && 'localName' in scope ? element === scope : element.parentElement === null),
  root: (element) => element.parentElement === null && element.isConnected,
  empty: (element) => element.childNodes.every((node) => node.nodeType === 8),
  disabled: isDisabled,
  enabled: (element) => CONTROLS.has(element.localName) && !isDisabled(element),
  checked: (element) => Reflect.get(element, element.localName === 'option' ? 'selected' : 'checked') === true,
  required: (element) => ANSWERED.has(element.localName) && element.hasAttribute('required'),
  optional: (element) => ANSWERED.has(element.localName) && !element.hasAttribute('required'),
  'any-link': (element) => element.matches('a[href], area[href]'),
  link: (element) => element.matches('a[href], area[href]'),
  defined: (element) => !element.localName.includes('-') || globalThis.customElements.get(element.localName) !== undefined,
  'first-child': (element) => element.previousElementSibling === null,
  'last-child': (element) => element.nextElementSibling === null,
  'only-child': (element) => element.previousElementSibling === null && element.nextElementSibling === null,
  'first-of-type': (element) => positionOf(element, false, sameType(element)) === 1,
  'last-of-type': (element) => positionOf(element, true, sameType(element)) === 1,
  'only-of-type': (element) => positionOf(element, false, sameType(element)) === 1 && positionOf(element, true, sameType(element)) === 1,
  focus: (element) => element === focused() && element.localName !== 'body',
  'focus-visible': (element) => element === focused() && element.localName !== 'body',
  'focus-within': (element) => {
    const active = /** @type {ServerElement | null | undefined} */ (focused());
    return active !== null && active !== undefined && active.localName !== 'body' && element.contains(active);
  },
  modal: isModal,
  'popover-open': isPopoverOpen,
  // No pointer is over a page on a server.
  hover: () => false,
  active: () => false,
  visited: () => false,
};

/** @param {ServerElement} element @returns {(other: ServerElement) => boolean} */
function sameType(element) {
  return (other) => other.localName === element.localName && other.namespaceURI === element.namespaceURI;
}

/** `2n+1`, `odd` or `3`, as its step and its offset. */
const NTH = /\s*(?:(even|odd)|([-+]?\d*)n(?:\s*([-+])\s*(\d+))?|([-+]?\d+))\s*/iuy;

class SelectorParser {
  #source;
  #at = 0;

  /** @param {string} source */
  constructor(source) {
    this.#source = source;
  }

  /** @returns {Compound[][]} the whole source */
  list() {
    const list = this.#list();
    if (this.#at < this.#source.length) this.#refuse();
    return list;
  }

  /** @returns {Compound[][]} */
  #list() {
    const list = [this.#complex()];
    while (this.#take(',')) list.push(this.#complex());
    return list;
  }

  /** @returns {Compound[]} */
  #complex() {
    this.#space();
    /** @type {Compound[]} */
    const complex = [{ combinator: null, test: this.#compound() }];
    for (;;) {
      const spaced = this.#space();
      const next = this.#source[this.#at];
      if (next === undefined || next === ',' || next === ')') return complex;
      if (next === '>' || next === '+' || next === '~') {
        this.#at += 1;
        this.#space();
        complex.push({ combinator: next, test: this.#compound() });
      } else if (spaced) {
        complex.push({ combinator: ' ', test: this.#compound() });
      } else {
        this.#refuse();
      }
    }
  }

  /** @returns {Test} */
  #compound() {
    /** @type {Test[]} */
    const tests = [];
    for (;;) {
      const next = this.#source[this.#at];
      if (next === '*') {
        this.#at += 1;
        tests.push(() => true);
      } else if (next === '#') {
        this.#at += 1;
        const id = this.#name();
        tests.push((element) => element.id === id);
      } else if (next === '.') {
        this.#at += 1;
        const token = this.#name();
        tests.push((element) => element.classList.contains(token));
      } else if (next === '[') {
        tests.push(this.#attribute());
      } else if (next === ':') {
        this.#at += 1;
        tests.push(this.#pseudo());
      } else if (tests.length === 0 && next !== undefined && /[\w\\]|[^\0-\x7f]/u.test(next)) {
        const tag = this.#name().toLowerCase();
        tests.push((element) => element.localName.toLowerCase() === tag);
      } else {
        break;
      }
    }
    if (tests.length === 0) this.#refuse();
    return (element, scope) => tests.every((test) => test(element, scope));
  }

  /** @returns {Test} */
  #attribute() {
    ATTRIBUTE.lastIndex = this.#at;
    const match = ATTRIBUTE.exec(this.#source);
    if (match === null) return this.#refuse();
    this.#at = ATTRIBUTE.lastIndex;
    const [, name = '', operator, double, single, bare, insensitive] = match;
    if (operator === undefined) return (element) => element.hasAttribute(name);
    const written = unescape(double ?? single ?? bare ?? '');
    const wanted = insensitive === undefined ? written : written.toLowerCase();
    return (element) => {
      const raw = element.getAttribute(name);
      if (raw === null) return false;
      const value = insensitive === undefined ? raw : raw.toLowerCase();
      switch (operator) {
        case '=':
          return value === wanted;
        case '~=':
          return value.split(/\s+/u).includes(wanted);
        case '|=':
          return value === wanted || value.startsWith(`${wanted}-`);
        case '^=':
          return wanted !== '' && value.startsWith(wanted);
        case '$=':
          return wanted !== '' && value.endsWith(wanted);
        default:
          return wanted !== '' && value.includes(wanted);
      }
    };
  }

  /** @returns {Test} */
  #pseudo() {
    const name = this.#name();
    if (name === 'not' || name === 'is' || name === 'where') {
      if (!this.#take('(')) this.#refuse();
      const list = this.#list();
      if (!this.#take(')')) this.#refuse();
      /** @type {Test} */
      const any = (element, scope) =>
        list.some((complex) => matchesComplex(element, complex, complex.length - 1, scope));
      return name === 'not' ? (element, scope) => !any(element, scope) : any;
    }
    if (name === 'has') return this.#has();
    if (name === 'lang') return this.#lang();
    const nth = /^nth-(last-)?(child|of-type)$/u.exec(name);
    if (nth !== null) return this.#nth(nth[1] !== undefined, nth[2] === 'of-type');
    return PSEUDO[name] ?? this.#refuse();
  }

  /** @returns {Test} */
  #lang() {
    if (!this.#take('(')) this.#refuse();
    this.#space();
    const wanted = this.#name().toLowerCase();
    if (!this.#take(')')) this.#refuse();
    return (element) => {
      const lang = languageOf(element);
      return lang === wanted || lang.startsWith(`${wanted}-`);
    };
  }

  /** @param {boolean} fromEnd @param {boolean} ofType @returns {Test} */
  #nth(fromEnd, ofType) {
    if (!this.#take('(')) this.#refuse();
    NTH.lastIndex = this.#at;
    const match = NTH.exec(this.#source);
    if (match === null) return this.#refuse();
    this.#at = NTH.lastIndex;
    const [, word, steps, sign, offset, only] = match;
    let [step, start] = [0, Number(only ?? 0)];
    if (word !== undefined) [step, start] = [2, word.toLowerCase() === 'odd' ? 1 : 0];
    else if (steps !== undefined) {
      step = steps === '' || steps === '+' ? 1 : steps === '-' ? -1 : Number(steps);
      start = Number(`${sign ?? ''}${offset ?? 0}`);
    }
    /** @type {Compound[][] | null} */
    let among = null;
    if (!ofType && /^of\s/iu.test(this.#source.slice(this.#at))) {
      this.#at += 2;
      among = this.#list();
    }
    if (!this.#take(')')) this.#refuse();
    const counted = among;
    return (element, scope) => {
      /** @param {ServerElement} one */
      const isCounted = (one) => counted === null || counted.some((complex) => matchesComplex(one, complex, complex.length - 1, scope));
      if (!isCounted(element)) return false;
      const past = positionOf(element, fromEnd, ofType ? sameType(element) : isCounted) - start;
      return step === 0 ? past === 0 : past % step === 0 && past / step >= 0;
    };
  }

  /** Selectors that start from the element, such as `:has(> img)`. @returns {Test} */
  #has() {
    if (!this.#take('(')) this.#refuse();
    /** @type {ServerElement | null} */
    let from = null;
    /** @type {{ beside: boolean, complex: Compound[] }[]} */
    const list = [];
    do {
      this.#space();
      const written = this.#source[this.#at];
      const lead = written === '>' || written === '+' || written === '~' ? written : ' ';
      if (lead !== ' ') this.#at += 1;
      const [first, ...rest] = this.#complex();
      if (first === undefined) return this.#refuse();
      list.push({
        beside: lead === '+' || lead === '~',
        complex: [{ combinator: null, test: (element) => element === from }, { ...first, combinator: lead }, ...rest],
      });
    } while (this.#take(','));
    if (!this.#take(')')) this.#refuse();
    return (element, scope) => {
      const outer = from;
      from = element;
      try {
        return list.some(({ beside, complex }) =>
          [...(beside ? (element.parentElement ?? element) : element).querySelectorAll('*')].some((one) =>
            matchesComplex(one, complex, complex.length - 1, scope),
          ),
        );
      } finally {
        from = outer;
      }
    };
  }

  /** @returns {string} */
  #name() {
    NAME.lastIndex = this.#at;
    const match = NAME.exec(this.#source);
    if (match === null) return this.#refuse();
    this.#at = NAME.lastIndex;
    return unescape(match[0]);
  }

  /** @param {string} character */
  #take(character) {
    this.#space();
    if (this.#source[this.#at] !== character) return false;
    this.#at += 1;
    return true;
  }

  #space() {
    const from = this.#at;
    while (/\s/u.test(this.#source[this.#at] ?? '')) this.#at += 1;
    return this.#at > from;
  }

  /** @returns {never} */
  #refuse() {
    throw new DOMException(`The server's DOM can't answer the selector ${JSON.stringify(this.#source)}.`, 'SyntaxError');
  }
}

/** @param {string} text */
function unescape(text) {
  return text.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/giu, (_match, code, character) =>
    code === undefined ? String(character) : String.fromCodePoint(Number.parseInt(String(code), 16)),
  );
}
