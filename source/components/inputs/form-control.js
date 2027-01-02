/**
 * What `ui-field` needs from the thing it wraps. ADR-0028.
 *
 * A native `<input>`, `<textarea>` or `<select>` already satisfies it. This contract is for a
 * custom element such as `ui-combobox`, whose value is not a string and whose focusable node
 * is generated inside it. An element implements it by having the members, and
 * `isFormControl` is the whole runtime check.
 *
 *   formValue          get and set. The value in whatever shape the form wants,
 *                      such as a code, a list of codes or a boolean. The setter must
 *                      tolerate being called before the element has its options and
 *                      apply the value when it does.
 *   formEvent          the event name that means "the user changed it". Bubbling
 *                      is not required, since `ui-field` listens on the element.
 *   focusControl()     put focus where typing goes. `focus()` on a custom element
 *                      with no tabindex does nothing.
 *   setInvalid(state)  reflect invalidity onto whatever the accessibility tree sees.
 *   setDescribedBy(id) point the focusable node at the error text, or clear it
 *                      with the empty string.
 *   setLabelledBy(id)  point it at the visible label, because a `<label for>` cannot
 *                      reach a node the element generates.
 *   setDisabled(state) refuse or accept editing, for every control the element renders.
 *
 * The last five are methods, because the element forwards them to a node it renders.
 */

/**
 * @typedef {object} FormControl
 * @property {unknown} formValue
 * @property {string} formEvent
 * @property {() => void} focusControl
 * @property {(invalid: boolean) => void} setInvalid
 * @property {(id: string) => void} setDescribedBy
 * @property {(id: string) => void} setLabelledBy
 * @property {(disabled: boolean) => void} setDisabled
 */

/**
 * Does this element speak the contract?
 *
 * Every member is checked rather than one of them, because a partial
 * implementation is the failure this is meant to catch. An element with
 * `formValue` and no `focusControl` would bind correctly and then swallow the
 * focus a refused submit tried to give it, which nobody notices until someone
 * uses the keyboard.
 *
 * @param {Element} element
 * @returns {element is Element & FormControl}
 */
export function isFormControl(element) {
  const candidate = /** @type {Partial<FormControl>} */ (/** @type {unknown} */ (element));
  return (
    'formValue' in element &&
    typeof candidate.formEvent === 'string' &&
    typeof candidate.focusControl === 'function' &&
    typeof candidate.setInvalid === 'function' &&
    typeof candidate.setDescribedBy === 'function' &&
    typeof candidate.setLabelledBy === 'function' &&
    typeof candidate.setDisabled === 'function'
  );
}

/**
 * The native controls `ui-field` handles without any of the above.
 *
 * `<select>` is included and `<input type="checkbox">` is not, because a
 * checkbox's value is `checked` rather than `value`, and pretending otherwise
 * silently binds the string `"on"` to every field. A form with one is the trigger
 * to widen this, with a real screen to design the boolean adapter against.
 *
 * @param {Element} element
 * @returns {element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement}
 */
export function isNativeControl(element) {
  return (
    (element instanceof HTMLInputElement && element.type !== 'checkbox' && element.type !== 'radio') ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}
