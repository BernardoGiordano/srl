/**
 * The CSS selectors the server's DOM answers. ADR-0162.
 *
 * It covers what library and component code asks for: types, `*`, ids, classes,
 * attributes, the four combinators, lists, `:not()`, `:is()`, `:scope`, `:disabled`,
 * `:checked`, `:first-child` and `:last-child`. Any other selector throws, because a
 * quiet mismatch would render another page than the browser does.
 */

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
  let list = compiled.get(selector);
  if (list === undefined) {
    list = new SelectorParser(selector).list();
    compiled.set(selector, list);
  }
  return list.some((complex) => matchesComplex(element, complex, complex.length - 1, scope));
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

const NAME = /(?:\\.|[\w-]|[^\0-\x7f])+/uy;
const ATTRIBUTE =
  /\[\s*([\w:.-]+)\s*(?:([~|^$*]?=)\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s\]]+))\s*(i)?\s*)?\]/uy;

/** Elements `:disabled` can match. */
const CONTROLS = new Set(['button', 'fieldset', 'input', 'optgroup', 'option', 'select', 'textarea']);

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
    switch (name) {
      case 'scope':
        return (element, scope) => element === scope;
      case 'disabled':
        return (element) => CONTROLS.has(element.localName) && element.hasAttribute('disabled');
      case 'enabled':
        return (element) => CONTROLS.has(element.localName) && !element.hasAttribute('disabled');
      case 'checked':
        return (element) => /** @type {{ checked?: unknown }} */ (/** @type {unknown} */ (element)).checked === true;
      case 'first-child':
        return (element) => element.previousElementSibling === null;
      case 'last-child':
        return (element) => element.nextElementSibling === null;
      // Nothing is hovered, focused or open on a server.
      case 'hover':
      case 'focus':
      case 'focus-within':
      case 'focus-visible':
      case 'active':
      case 'popover-open':
      case 'modal':
        return () => false;
      default:
        return this.#refuse();
    }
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
    throw new SyntaxError(`The server's DOM can't answer the selector ${JSON.stringify(this.#source)}.`);
  }
}

/** @param {string} text */
function unescape(text) {
  return text.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/giu, (_match, code, character) =>
    code === undefined ? String(character) : String.fromCodePoint(Number.parseInt(String(code), 16)),
  );
}
