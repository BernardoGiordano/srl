/**
 * The JSON adapter of a list of findings. ADR-0072.
 *
 * It reads findings that are already made, so it needs no project, and a command line can be
 * refused in this shape before anything else loads. ADR-0168.
 */

/** @import { Counts, Diagnostic } from './types.js' */

/** @param {readonly Diagnostic[]} diagnostics @returns {Counts} */
export function counts(diagnostics) {
  const found = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of diagnostics) found[diagnostic.severity] += 1;
  return found;
}

/** @param {readonly Diagnostic[]} diagnostics @returns {boolean} */
export function hasErrors(diagnostics) {
  return diagnostics.some((diagnostic) => diagnostic.severity === 'error');
}

/**
 * The whole run as one document.
 *
 * `ok` and `counts` are stated rather than left to be derived, so a consumer that
 * only wants the verdict does not have to know that `error` is the severity that
 * fails.
 *
 * @param {readonly Diagnostic[]} diagnostics
 * @returns {string}
 */
export function formatJson(diagnostics) {
  return `${JSON.stringify(
    { ok: !hasErrors(diagnostics), counts: counts(diagnostics), diagnostics },
    null,
    2,
  )}\n`;
}
