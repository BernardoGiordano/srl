/**
 * Which names markup may be given, as the DOM standard has them. ADR-0166.
 *
 * A name is written into the page as it is, so one that holds a space or a `>` would be
 * markup of its own. A browser refuses it, and so does the server's DOM. What the parser
 * reads isn't checked here, because it reads only names it can write again.
 */

/** @param {unknown} name */
export function validAttribute(name) {
  const text = String(name);
  if (text === '' || /[\t\n\f\r \0/=>]/u.test(text)) throw invalid(text, 'attribute');
  return text;
}

/** @param {unknown} name */
export function validElement(name) {
  const text = String(name);
  const valid = /^[a-z]/iu.test(text) ? !/[\t\n\f\r \0/>]/u.test(text) : /^[:_\u0080-\u{10ffff}][-\w.:\u0080-\u{10ffff}]*$/u.test(text);
  if (!valid) throw invalid(text, 'element');
  return text;
}

/** A name that may carry a prefix, such as `xlink:href`. @param {unknown} name @param {(name: string) => string} valid */
export function validQualified(name, valid) {
  const text = String(name);
  const [prefix, ...local] = text.split(':');
  if (local.length === 0) return valid(text);
  if (/^$|[\t\n\f\r \0/>]/u.test(String(prefix))) throw invalid(text, 'qualified');
  valid(local.join(':'));
  return text;
}

/** @param {readonly string[]} tokens */
export function validTokens(tokens) {
  for (const token of tokens) {
    if (token === '') throw new DOMException('A token may not be empty.', 'SyntaxError');
    if (/[\t\n\f\r ]/u.test(token)) throw new DOMException(`The token ${JSON.stringify(token)} holds a space.`, 'InvalidCharacterError');
  }
  return tokens;
}

/** The attribute a `dataset` property names. @param {string} property */
export function dataAttribute(property) {
  if (/-[a-z]/u.test(property)) throw new DOMException(`${JSON.stringify(property)} is not a name for a data property.`, 'SyntaxError');
  return validAttribute(`data-${property.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`);
}

/** @param {string} name @param {string} kind */
function invalid(name, kind) {
  return new DOMException(`${JSON.stringify(name)} is not a valid ${kind} name.`, 'InvalidCharacterError');
}

/** `CSS.escape`, as the CSSOM standard gives it. @param {unknown} value */
export function escapeIdentifier(value) {
  const text = String(value);
  return [...text]
    .map((character, at) => {
      if (character === '\0') return '\ufffd';
      const afterDash = at === 1 && text.startsWith('-');
      if (/\p{Cc}/u.test(character) || (/\d/u.test(character) && (at === 0 || afterDash))) {
        return `\\${/** @type {number} */ (character.codePointAt(0)).toString(16)} `;
      }
      if (text === '-' || !/[-\w\u0080-\u{10ffff}]/u.test(character)) return `\\${character}`;
      return character;
    })
    .join('');
}
