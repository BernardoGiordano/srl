/**
 * Dialogs and popovers, which a page can show without being drawn. ADR-0166.
 *
 * What a browser writes into the document is here, with the events it sends and where the
 * focus goes. The top layer, the backdrop and a click outside belong to a page that is drawn.
 */

import { eventOf } from './events.mjs';

/** @import { ServerElement, ServerHTMLElement } from './dom.mjs' */

/** The dialogs shown over the page. @type {WeakSet<ServerElement>} */
const modals = new WeakSet();

/** The popovers that were shown. @type {WeakSet<ServerElement>} */
const popovers = new WeakSet();

/** @param {ServerElement} element */
export const isModal = (element) => modals.has(element) && element.hasAttribute('open') && element.isConnected;

/** @param {ServerElement} element */
export const isPopoverOpen = (element) => popovers.has(element) && element.hasAttribute('popover') && element.isConnected;

/** The `toggle` event each element still has to send. @type {WeakMap<ServerElement, { timer: NodeJS.Timeout, oldState: string }>} */
const toggles = new WeakMap();

/** @param {boolean} open */
const stateOf = (open) => (open ? 'open' : 'closed');

/**
 * Say that an element is about to open or close. False when a listener refused it.
 *
 * @param {ServerElement} element
 * @param {boolean} opens
 */
function announce(element, opens) {
  return element.dispatchEvent(
    eventOf('ToggleEvent', 'beforetoggle', { oldState: stateOf(!opens), newState: stateOf(opens), cancelable: opens }),
  );
}

/** Say once that it did, whatever it did in between. @param {ServerElement} element @param {boolean} opened */
function report(element, opened) {
  const waiting = toggles.get(element);
  clearTimeout(waiting?.timer);
  const oldState = waiting?.oldState ?? stateOf(!opened);
  const timer = setTimeout(() => {
    toggles.delete(element);
    element.dispatchEvent(eventOf('ToggleEvent', 'toggle', { oldState, newState: stateOf(opened) }));
  }, 0);
  toggles.set(element, { timer, oldState });
}

/** @param {string} message */
const invalidState = (message) => new DOMException(message, 'InvalidStateError');

/**
 * @param {{
 *   HTMLElement: typeof ServerHTMLElement,
 *   HTMLDialogElement: typeof ServerHTMLElement,
 *   focused: () => ServerHTMLElement | null,
 *   focusInside: (element: ServerHTMLElement, orItself: boolean) => void,
 * }} parts `focusInside` gives the focus to what an opened element wants it on.
 */
export function defineOverlays({ HTMLElement, HTMLDialogElement, focused, focusInside }) {
  /** What had the focus before each open dialog. @type {WeakMap<ServerElement, ServerHTMLElement | null>} */
  const before = new WeakMap();

  /** What each dialog was closed with. @type {WeakMap<ServerElement, string>} */
  const answers = new WeakMap();

  /** @param {ServerHTMLElement} dialog @param {boolean} modal */
  const open = (dialog, modal) => {
    if (dialog.hasAttribute('open')) {
      if (isModal(dialog) === modal) return;
      throw invalidState('The dialog is already open in another way.');
    }
    if (modal && !dialog.isConnected) throw invalidState('The dialog is not in the page.');
    if (isPopoverOpen(dialog)) throw invalidState('The dialog is open as a popover.');
    if (!announce(dialog, true) || dialog.hasAttribute('open')) return;
    report(dialog, true);
    dialog.setAttribute('open', '');
    if (modal) modals.add(dialog);
    before.set(dialog, focused());
    focusInside(dialog, true);
  };

  /** @param {ServerHTMLElement} dialog @param {string} [answer] */
  const close = (dialog, answer) => {
    if (!dialog.hasAttribute('open')) return;
    announce(dialog, false);
    report(dialog, false);
    dialog.removeAttribute('open');
    modals.delete(dialog);
    if (answer !== undefined) answers.set(dialog, String(answer));
    before.get(dialog)?.focus();
    before.delete(dialog);
    setTimeout(() => dialog.dispatchEvent(new Event('close')), 0);
  };

  Object.defineProperties(HTMLDialogElement.prototype, {
    returnValue: {
      /** @this {ServerHTMLElement} */
      get() {
        return answers.get(this) ?? '';
      },
      /** @this {ServerHTMLElement} @param {unknown} value */
      set(value) {
        answers.set(this, String(value));
      },
      configurable: true,
    },
  });
  Object.assign(HTMLDialogElement.prototype, {
    /** @this {ServerHTMLElement} */
    show() {
      open(this, false);
    },
    /** @this {ServerHTMLElement} */
    showModal() {
      open(this, true);
    },
    /** @this {ServerHTMLElement} @param {string} [answer] */
    close(answer) {
      close(this, answer);
    },
    /** @this {ServerHTMLElement} @param {string} [answer] */
    requestClose(answer) {
      if (this.hasAttribute('open') && this.dispatchEvent(new Event('cancel', { cancelable: true }))) close(this, answer);
    },
  });

  /** @param {ServerElement} element */
  const requirePopover = (element) => {
    if (!element.hasAttribute('popover')) throw new DOMException('The element is no popover.', 'NotSupportedError');
  };

  /** @param {ServerHTMLElement} element */
  const show = (element) => {
    requirePopover(element);
    if (isPopoverOpen(element)) return;
    if (!element.isConnected) throw invalidState('The popover is not in the page.');
    if (isModal(element)) throw invalidState('The popover is open as a dialog.');
    if (!announce(element, true)) return;
    if (kindOf(element) === 'auto') {
      for (const other of element.getRootNode().querySelectorAll('[popover]')) {
        if (kindOf(other) === 'auto' && isPopoverOpen(other) && !other.contains(element)) hide(other);
      }
    }
    report(element, true);
    popovers.add(element);
    focusInside(element, false);
  };

  /** @param {ServerElement} element */
  const hide = (element) => {
    requirePopover(element);
    if (!isPopoverOpen(element)) return;
    announce(element, false);
    report(element, false);
    popovers.delete(element);
  };

  Object.defineProperty(HTMLElement.prototype, 'popover', {
    /** @this {ServerHTMLElement} */
    get() {
      return kindOf(this);
    },
    /** @this {ServerHTMLElement} @param {unknown} value */
    set(value) {
      if (value === null || value === undefined) this.removeAttribute('popover');
      else this.setAttribute('popover', value);
    },
    configurable: true,
  });
  Object.assign(HTMLElement.prototype, {
    /** @this {ServerHTMLElement} */
    showPopover() {
      show(this);
    },
    /** @this {ServerHTMLElement} */
    hidePopover() {
      hide(this);
    },
    /** @this {ServerHTMLElement} @param {boolean | { force?: boolean }} [options] */
    togglePopover(options) {
      const force = typeof options === 'object' ? options.force : options;
      if (isPopoverOpen(this)) {
        if (force !== true) hide(this);
      } else if (force !== false) show(this);
      else requirePopover(this);
      return isPopoverOpen(this);
    },
  });
}

/** @param {ServerElement} element @returns {'auto' | 'hint' | 'manual' | null} */
function kindOf(element) {
  const written = element.getAttribute('popover')?.toLowerCase();
  if (written === undefined) return null;
  if (written === '' || written === 'auto') return 'auto';
  return written === 'hint' ? 'hint' : 'manual';
}
