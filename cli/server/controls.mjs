/**
 * What a form control holds and no attribute says. ADR-0166.
 *
 * A component reads `select.value` or `input.checked` as it renders, so these follow the
 * HTML standard. Checking what a visitor typed doesn't, because nobody types on a server.
 */

/** @import { ServerElement, ServerHTMLElement } from './dom.mjs' */

/**
 * An element with the properties this module gives it.
 *
 * @typedef {ServerHTMLElement & {
 *   value: string, checked: boolean, selected: boolean, form: Control | null,
 *   selectedOptions: readonly Control[], elements: readonly Control[],
 * }} Control
 */

/** @param {string | null} text */
const collapsed = (text) => (text ?? '').replace(/[\t\n\f\r ]+/gu, ' ').trim();

const INPUT_TYPES = new Set([
  'hidden', 'text', 'search', 'tel', 'url', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local',
  'number', 'range', 'color', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button',
]);

/** The types whose value is their attribute. */
const WRITTEN = new Set(['hidden', 'submit', 'image', 'reset', 'button', 'checkbox', 'radio']);

/** The elements `form.elements` lists. */
const LISTED = 'button, fieldset, input, object, output, select, textarea';

/** What a label can name. */
const LABELABLE = 'button, input:not([type="hidden" i]), meter, output, progress, select, textarea';

/** What a date or time may be written as. @type {Record<string, RegExp>} */
const FORMATS = {
  date: /^\d{4,}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u,
  month: /^\d{4,}-(?:0[1-9]|1[0-2])$/u,
  week: /^\d{4,}-W(?:0[1-9]|[1-4]\d|5[0-3])$/u,
  time: /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/u,
  'datetime-local': /^\d{4,}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/u,
};

const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?$/iu;

/** @param {ServerElement} input */
const typeOf = (input) => {
  const written = (input.getAttribute('type') ?? '').toLowerCase();
  return INPUT_TYPES.has(written) ? written : 'text';
};

/** A value as an input of its type keeps it. @param {Control} input @param {string} value */
function sanitized(input, value) {
  const type = typeOf(input);
  const line = value.replace(/[\r\n]/gu, '');
  if (type === 'url' || type === 'email') return line.trim();
  if (type === 'number') return NUMBER.test(value) ? value : '';
  if (type === 'range') {
    const [least, most] = [Number(input.getAttribute('min') ?? 0), Number(input.getAttribute('max') ?? 100)];
    const wanted = NUMBER.test(value) ? Number(value) : least + Math.max(0, most - least) / 2;
    return String(Math.max(least, Math.min(wanted, Math.max(least, most))));
  }
  if (type === 'color') return /^#[\da-f]{6}$/iu.test(value) ? value.toLowerCase() : '#000000';
  const format = FORMATS[type];
  return format === undefined ? line : format.test(value) ? value : '';
}

/** @param {object} prototype @param {Record<string, { get: (element: Control) => unknown, set?: (element: Control, value: never) => void }>} properties */
function define(prototype, properties) {
  for (const [name, { get, set }] of Object.entries(properties)) {
    Object.defineProperty(prototype, name, {
      get() {
        return get(/** @type {Control} */ (this));
      },
      ...(set === undefined
        ? {}
        : {
            /** @param {unknown} value */
            set(value) {
              set(/** @type {Control} */ (this), /** @type {never} */ (value));
            },
          }),
      configurable: true,
    });
  }
}

/** `null` empties a value, and anything else is its text. @param {string | null} value */
const textOf = (value) => (value === null ? '' : String(value));

/** A list with the methods an `HTMLCollection` has. @template {Control} T @param {readonly T[]} elements */
function collection(elements) {
  return Object.assign([...elements], {
    item: (/** @type {number} */ index) => elements[index] ?? null,
    namedItem: (/** @type {string} */ name) => elements.find((one) => one.id === name || one.getAttribute('name') === name) ?? null,
  });
}

/** @param {Record<string, typeof ServerHTMLElement>} classes The built-in classes by name */
export function defineControls(classes) {
  /** What a script gave each control. @type {WeakMap<object, string>} */
  const values = new WeakMap();
  /** @type {WeakMap<object, boolean>} */
  const checks = new WeakMap();
  /** @type {WeakMap<object, boolean>} */
  const choices = new WeakMap();
  /** The selects a script left without a choice. @type {WeakSet<object>} */
  const unchosen = new WeakSet();

  /** @param {string} name */
  const prototypeOf = (name) => /** @type {object} */ (classes[name]?.prototype);

  /* ── Select and option ─────────────────────────────────────────────── */

  /** @param {Control} select @returns {Control[]} */
  const optionsOf = (select) => /** @type {Control[]} */ (select.querySelectorAll('option'));

  /** @param {Control} option */
  const isChosen = (option) => choices.get(option) ?? option.hasAttribute('selected');

  /** The options a select shows as selected. @param {Control} select @returns {Control[]} */
  const chosenIn = (select) => {
    const options = optionsOf(select);
    const chosen = options.filter(isChosen);
    if (select.hasAttribute('multiple')) return chosen;
    if (chosen.length > 0) return chosen.slice(-1);
    if (unchosen.has(select) || Number(select.getAttribute('size') ?? 0) > 1) return [];
    return options.filter((option) => !option.matches(':disabled')).slice(0, 1);
  };

  /** @param {Control} select @param {Control | undefined} option */
  const choose = (select, option) => {
    for (const one of optionsOf(select)) choices.set(one, one === option);
    if (option === undefined) unchosen.add(select);
    else unchosen.delete(select);
  };

  define(prototypeOf('HTMLSelectElement'), {
    options: { get: (select) => collection(optionsOf(select)) },
    selectedOptions: { get: (select) => collection(chosenIn(select)) },
    length: { get: (select) => optionsOf(select).length },
    type: { get: (select) => (select.hasAttribute('multiple') ? 'select-multiple' : 'select-one') },
    value: {
      get: (select) => chosenIn(select)[0]?.value ?? '',
      set: (select, value) => {
        choose(select, optionsOf(select).find((option) => option.value === textOf(value)));
      },
    },
    selectedIndex: {
      get: (select) => {
        const [first] = chosenIn(select);
        return first === undefined ? -1 : optionsOf(select).indexOf(first);
      },
      set: (select, index) => {
        choose(select, optionsOf(select)[Number(index)]);
      },
    },
  });

  /** @param {Control} option */
  const selectOf = (option) => /** @type {Control | null} */ (option.closest('select'));

  define(prototypeOf('HTMLOptionElement'), {
    text: {
      get: (option) => collapsed(option.textContent),
      set: (option, text) => {
        option.textContent = text;
      },
    },
    value: {
      get: (option) => option.getAttribute('value') ?? collapsed(option.textContent),
      set: (option, value) => {
        option.setAttribute('value', value);
      },
    },
    label: {
      get: (option) => option.getAttribute('label') || collapsed(option.textContent),
      set: (option, value) => {
        option.setAttribute('label', value);
      },
    },
    index: {
      get: (option) => {
        const select = selectOf(option);
        return select === null ? 0 : optionsOf(select).indexOf(option);
      },
    },
    defaultSelected: {
      get: (option) => option.hasAttribute('selected'),
      set: (option, on) => {
        option.toggleAttribute('selected', Boolean(on));
      },
    },
    selected: {
      get: (option) => {
        const select = selectOf(option);
        return select === null ? isChosen(option) : chosenIn(select).includes(option);
      },
      set: (option, on) => {
        const select = selectOf(option);
        if (select !== null && on && !select.hasAttribute('multiple')) choose(select, option);
        else choices.set(option, Boolean(on));
      },
    },
  });

  /* ── Input and textarea ────────────────────────────────────────────── */

  /** The other radio buttons of a group. @param {Control} radio @returns {Control[]} */
  const groupOf = (radio) => {
    const name = radio.getAttribute('name') ?? '';
    if (name === '' || typeOf(radio) !== 'radio') return [];
    const form = formOf(radio);
    return /** @type {Control[]} */ (radio.getRootNode().querySelectorAll('input')).filter(
      (one) => one !== radio && typeOf(one) === 'radio' && one.getAttribute('name') === name && formOf(one) === form,
    );
  };

  /** @param {Control} input */
  const isMarked = (input) => checks.get(input) ?? input.hasAttribute('checked');

  define(prototypeOf('HTMLInputElement'), {
    type: {
      get: typeOf,
      set: (input, type) => {
        input.setAttribute('type', type);
      },
    },
    value: {
      get: (input) => {
        const type = typeOf(input);
        if (type === 'file') return '';
        const written = input.getAttribute('value');
        if (WRITTEN.has(type)) return written ?? (type === 'checkbox' || type === 'radio' ? 'on' : '');
        return sanitized(input, values.get(input) ?? written ?? '');
      },
      set: (input, value) => {
        if (WRITTEN.has(typeOf(input))) input.setAttribute('value', textOf(value));
        else values.set(input, textOf(value));
      },
    },
    checked: {
      // Of several that the markup marks, the last one holds.
      get: (input) =>
        isMarked(input) && !groupOf(input).some((other) => isMarked(other) && input.compareDocumentPosition(other) === 4),
      set: (input, on) => {
        if (on) for (const other of groupOf(input)) checks.set(other, false);
        checks.set(input, Boolean(on));
      },
    },
    files: { get: (input) => (typeOf(input) === 'file' ? [] : null) },
  });

  define(prototypeOf('HTMLTextAreaElement'), {
    type: { get: () => 'textarea' },
    defaultValue: {
      get: (area) => area.textContent ?? '',
      set: (area, text) => {
        area.textContent = text;
      },
    },
    value: {
      get: (area) => (values.get(area) ?? area.textContent ?? '').replace(/\r\n?/gu, '\n'),
      set: (area, value) => {
        values.set(area, textOf(value));
      },
    },
    textLength: { get: (area) => area.value.length },
  });

  // A selection of text shows nowhere.
  for (const name of ['HTMLInputElement', 'HTMLTextAreaElement']) {
    Object.assign(prototypeOf(name), { select() {}, setSelectionRange() {} });
  }

  /* ── Form and label ────────────────────────────────────────────────── */

  /** @param {Control} control @returns {Control | null} */
  const formOf = (control) => {
    const named = control.getAttribute('form');
    const form = named === null ? control.closest('form') : control.getRootNode().getElementById(named);
    return form?.localName === 'form' ? /** @type {Control} */ (form) : null;
  };

  /** @param {Control} form @returns {Control[]} */
  const listedIn = (form) =>
    /** @type {Control[]} */ (form.getRootNode().querySelectorAll(LISTED)).filter(
      (one) => formOf(one) === form && !(one.localName === 'input' && typeOf(one) === 'image'),
    );

  /** @param {Control} label @returns {Control | null} */
  const controlOf = (label) => {
    const named = label.getAttribute('for');
    const found = named === null ? label.querySelector(LABELABLE) : label.getRootNode().getElementById(named);
    return found !== null && found.matches(LABELABLE) ? /** @type {Control} */ (found) : null;
  };

  define(prototypeOf('HTMLFormElement'), {
    elements: {
      get: (form) => {
        const listed = collection(listedIn(form));
        for (const one of listed) {
          const name = one.getAttribute('name') ?? one.id;
          if (name !== '' && !(name in listed)) Object.defineProperty(listed, name, { value: one, configurable: true });
        }
        return listed;
      },
    },
    length: { get: (form) => listedIn(form).length },
    method: {
      get: (form) => {
        const method = (form.getAttribute('method') ?? '').toLowerCase();
        return method === 'post' || method === 'dialog' ? method : 'get';
      },
      set: (form, method) => {
        form.setAttribute('method', method);
      },
    },
  });
  Object.assign(prototypeOf('HTMLFormElement'), {
    /** @this {Control} */
    reset() {
      if (!this.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }))) return;
      for (const control of listedIn(this)) {
        for (const one of [control, ...control.querySelectorAll('option')]) {
          for (const kept of [values, checks, choices]) kept.delete(one);
          unchosen.delete(one);
        }
      }
    },
  });

  for (const name of ['HTMLButtonElement', 'HTMLFieldSetElement', 'HTMLInputElement', 'HTMLOutputElement', 'HTMLSelectElement', 'HTMLTextAreaElement']) {
    define(prototypeOf(name), { form: { get: formOf } });
  }
  for (const name of ['HTMLButtonElement', 'HTMLInputElement', 'HTMLMeterElement', 'HTMLOutputElement', 'HTMLProgressElement', 'HTMLSelectElement', 'HTMLTextAreaElement']) {
    define(prototypeOf(name), {
      labels: {
        get: (control) => control.getRootNode().querySelectorAll('label').filter((label) => controlOf(/** @type {Control} */ (label)) === control),
      },
    });
  }
  define(prototypeOf('HTMLLabelElement'), { control: { get: controlOf }, form: { get: (label) => controlOf(label)?.form ?? null } });
}

/**
 * What a form would send, as `new FormData(form)` reads it.
 *
 * @param {ServerElement} form
 * @returns {Array<[string, string]>}
 */
export function formEntries(form) {
  /** @type {Array<[string, string]>} */
  const entries = [];
  for (const control of /** @type {Control[]} */ (/** @type {Control} */ (form).elements)) {
    const name = control.getAttribute('name') ?? '';
    const type = control.localName === 'input' ? typeOf(control) : control.localName;
    if (name === '' || control.matches(':disabled') || ['button', 'submit', 'reset', 'file', 'fieldset', 'object', 'output'].includes(type)) continue;
    if (type === 'select') {
      for (const option of control.selectedOptions) if (!option.matches(':disabled')) entries.push([name, option.value]);
    } else if ((type !== 'checkbox' && type !== 'radio') || control.checked === true) entries.push([name, String(control.value)]);
  }
  return entries;
}

/**
 * What a click does to a control before anybody hears of it. The result says how to undo
 * that and which events follow, or is null for an element a click leaves alone.
 *
 * @param {ServerElement} element
 * @returns {{ undo: () => void, changed: boolean } | null}
 */
export function pressed(element) {
  if (element.localName !== 'input') return null;
  const input = /** @type {Control} */ (element);
  const type = typeOf(input);
  if (type !== 'checkbox' && type !== 'radio') return null;
  const before = input.checked === true;
  const others = type === 'radio' ? /** @type {Control[]} */ (input.getRootNode().querySelectorAll('input:checked')) : [];
  input.checked = type === 'radio' || !before;
  return {
    undo: () => {
      input.checked = before;
      for (const other of others) other.checked = true;
    },
    changed: input.checked !== before,
  };
}
