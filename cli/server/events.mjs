/**
 * The event classes Node lacks, with the fields a handler reads. ADR-0162.
 */

const POINTER = {
  detail: 0, view: null, screenX: 0, screenY: 0, clientX: 0, clientY: 0, button: 0, buttons: 0,
  ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, relatedTarget: null,
};

/** Each class and what its fields hold unless an event says otherwise. @type {Record<string, Record<string, unknown>>} */
const FIELDS = {
  UIEvent: { detail: 0, view: null },
  MouseEvent: POINTER,
  PointerEvent: { ...POINTER, pointerId: 0, pointerType: '', isPrimary: false, width: 1, height: 1, pressure: 0 },
  WheelEvent: { ...POINTER, deltaX: 0, deltaY: 0, deltaZ: 0, deltaMode: 0 },
  KeyboardEvent: {
    detail: 0, view: null, key: '', code: '', location: 0, repeat: false, isComposing: false,
    ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
  },
  FocusEvent: { detail: 0, view: null, relatedTarget: null },
  InputEvent: { detail: 0, view: null, data: null, inputType: '', isComposing: false },
  SubmitEvent: { submitter: null },
  PopStateEvent: { state: null },
  HashChangeEvent: { oldURL: '', newURL: '' },
  ErrorEvent: { message: '', filename: '', lineno: 0, colno: 0, error: null },
  ToggleEvent: { oldState: '', newState: '' },
};

/** @typedef {new (type: string, init?: Record<string, unknown>) => Event} EventClass */

/** @type {Record<string, EventClass>} */
export const eventClasses = Object.fromEntries(
  Object.entries(FIELDS).map(([name, fields]) => [
    name,
    /** @type {EventClass} */ (
      {
        [name]: class extends Event {
          /** @param {string} type @param {Record<string, unknown>} [init] */
          constructor(type, init = {}) {
            super(type, init);
            for (const [field, initial] of Object.entries(fields)) {
              Object.defineProperty(this, field, { value: init[field] ?? initial, configurable: true, enumerable: true });
            }
          }
        },
      }[name]
    ),
  ]),
);

/**
 * @param {string} name
 * @param {string} type
 * @param {Record<string, unknown>} [init]
 * @returns {Event}
 */
export function eventOf(name, type, init) {
  const made = /** @type {EventClass} */ (eventClasses[name]);
  return new made(type, init);
}
