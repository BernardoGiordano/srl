/**
 * Trusted Types, for the one policy every document of a build carries. ADR-0128, ADR-0166.
 *
 * In a browser, `element.innerHTML = text` throws on a built page, because the page's policy
 * says `require-trusted-types-for 'script'`. Without the same rule here, a component that
 * forgets to sanitize would write a visitor's markup into the page the server sends.
 */

/** What made each trusted value. */
const values = new WeakMap();

class Trusted {
  toString() {
    return String(values.get(this));
  }

  toJSON() {
    return this.toString();
  }
}

export class TrustedHTML extends Trusted {}
export class TrustedScript extends Trusted {}
export class TrustedScriptURL extends Trusted {}

/** @template {Trusted} T @param {new () => T} kind @param {string} text */
function trusted(kind, text) {
  const value = new kind();
  values.set(value, text);
  return value;
}

/** Each method of a policy and what it makes. */
const METHODS = { createHTML: TrustedHTML, createScript: TrustedScript, createScriptURL: TrustedScriptURL };

/** @typedef {Partial<Record<keyof typeof METHODS, (text: string, ...rest: unknown[]) => string | null | undefined>>} Rules */

/** @typedef {{ readonly name: string } & Readonly<Record<keyof typeof METHODS, (text: unknown, ...rest: unknown[]) => Trusted>>} Policy */

/** @param {string} csp @param {string} name @returns {string[] | null} a directive's values, or null */
function directive(csp, name) {
  const found = csp.split(';').map((text) => text.trim().split(/\s+/u)).find(([one]) => one === name);
  return found === undefined ? null : found.slice(1);
}

/**
 * `trustedTypes`, and what reads a value that becomes markup, under a page's policy.
 *
 * @param {string} csp
 * @param {() => Set<string>} namesOfPage The policies the running page has made
 */
export function trustedTypesUnder(csp, namesOfPage) {
  const required = directive(csp, 'require-trusted-types-for')?.includes("'script'") === true;
  const admitted = directive(csp, 'trusted-types');

  const factory = {
    /** @param {string} name @param {Rules} [rules] @returns {Policy} */
    createPolicy: (name, rules = {}) => {
      const names = namesOfPage();
      const refused = admitted !== null && !admitted.includes(name) && !admitted.includes('*');
      if (refused || (names.has(name) && admitted?.includes("'allow-duplicates'") !== true)) {
        throw new TypeError(`The page's policy admits no ${refused ? '' : 'second '}Trusted Types policy named "${name}".`);
      }
      names.add(name);
      return /** @type {Policy} */ (Object.freeze({
        name,
        ...Object.fromEntries(
          Object.entries(METHODS).map(([method, kind]) => [
            method,
            (/** @type {unknown} */ text, /** @type {unknown[]} */ ...rest) => {
              const rule = rules[/** @type {keyof typeof METHODS} */ (method)];
              if (rule === undefined) throw new TypeError(`The policy "${name}" has no ${method}.`);
              return trusted(kind, `${rule(String(text), ...rest) ?? ''}`);
            },
          ]),
        ),
      }));
    },
    isHTML: (/** @type {unknown} */ value) => value instanceof TrustedHTML,
    isScript: (/** @type {unknown} */ value) => value instanceof TrustedScript,
    isScriptURL: (/** @type {unknown} */ value) => value instanceof TrustedScriptURL,
    emptyHTML: trusted(TrustedHTML, ''),
    emptyScript: trusted(TrustedScript, ''),
    defaultPolicy: null,
    getAttributeType: () => null,
    getPropertyType: () => null,
  };

  return {
    factory,
    /** @param {unknown} value @param {string} sink @returns {string} */
    markup: (value, sink) => {
      if (required && !(value instanceof TrustedHTML)) {
        throw new TypeError(`The page's policy refuses text as markup, so ${sink} needs a TrustedHTML.`);
      }
      return String(value);
    },
  };
}
