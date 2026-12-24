/**
 * An element's `style`, as a view over its attribute. ADR-0162.
 *
 * It keeps each declaration as written. A browser also drops a value it can't parse and
 * rewrites some others, such as `red` to a colour function, and a server has no table to
 * do that from.
 */

/** @typedef {{ value: string, important: boolean }} Declaration */

/**
 * The declarations of a style attribute, in order. A later one replaces an earlier one.
 *
 * @param {string} css
 * @returns {Map<string, Declaration>}
 */
export function parseDeclarations(css) {
  /** @type {Map<string, Declaration>} */
  const declarations = new Map();
  for (const text of splitDeclarations(css.replace(/\/\*[\s\S]*?\*\//gu, ''))) {
    const colon = text.indexOf(':');
    if (colon === -1) continue;
    const written = text.slice(0, colon).trim();
    const property = written.startsWith('--') ? written : written.toLowerCase();
    const important = /!\s*important\s*$/iu.test(text);
    const value = text.slice(colon + 1).replace(/!\s*important\s*$/iu, '').trim();
    if (!/^-{0,2}[a-z_][\w-]*$/iu.test(property) || value === '') continue;
    declarations.delete(property);
    declarations.set(property, { value, important });
  }
  return declarations;
}

/**
 * Split at each `;` outside quotes and parentheses.
 *
 * @param {string} css
 * @returns {string[]}
 */
function splitDeclarations(css) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let at = 0; at < css.length; at += 1) {
    const character = css[at] ?? '';
    if (character === '\\') at += 1;
    else if (quote !== '') quote = character === quote ? '' : quote;
    else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth = Math.max(0, depth - 1);
    else if (character === ';' && depth === 0) {
      parts.push(css.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(css.slice(from));
  return parts;
}

/** @param {ReadonlyMap<string, Declaration>} declarations */
function serialize(declarations) {
  return [...declarations]
    .map(([property, { value, important }]) => `${property}: ${value}${important ? ' !important' : ''};`)
    .join(' ');
}

/**
 * @param {{ read: () => string, write: (css: string) => void }} attribute
 */
function declarationBlock({ read, write }) {
  return {
    get cssText() {
      return serialize(parseDeclarations(read()));
    },
    set cssText(css) {
      write(serialize(parseDeclarations(css)));
    },
    get length() {
      return parseDeclarations(read()).size;
    },
    /** @param {string} property */
    getPropertyValue(property) {
      return parseDeclarations(read()).get(property)?.value ?? '';
    },
    /** @param {string} property @param {string | null} value @param {string} [priority] */
    setProperty(property, value, priority = '') {
      const text = String(value ?? '').trim();
      const declarations = parseDeclarations(read());
      if (text === '') declarations.delete(property);
      else declarations.set(property, { value: text, important: priority === 'important' });
      write(serialize(declarations));
    },
    /** @param {string} property */
    removeProperty(property) {
      const declarations = parseDeclarations(read());
      const removed = declarations.get(property)?.value ?? '';
      if (declarations.delete(property)) write(serialize(declarations));
      return removed;
    },
  };
}

/**
 * A `CSSStyleDeclaration` over one attribute. `style.backgroundImage` reads and writes
 * `background-image`.
 *
 * @param {{ read: () => string, write: (css: string) => void }} attribute
 * @returns {ReturnType<typeof declarationBlock> & Record<string, unknown>}
 */
export function styleOf(attribute) {
  const block = declarationBlock(attribute);
  /** @param {string} name */
  const propertyOf = (name) =>
    name === 'cssFloat' ? 'float' : name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  return /** @type {ReturnType<typeof declarationBlock> & Record<string, unknown>} */ (
    new Proxy(block, {
      get: (target, name, receiver) =>
        typeof name === 'symbol' || name in target
          ? /** @type {unknown} */ (Reflect.get(target, name, receiver))
          : target.getPropertyValue(propertyOf(name)),
      set: (target, name, value) => {
        if (name === 'cssText') target.cssText = String(value);
        else if (typeof name === 'string') target.setProperty(propertyOf(name), /** @type {string | null} */ (value));
        return true;
      },
    })
  );
}
