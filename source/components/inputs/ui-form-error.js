import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

import { standardText } from '../internal/text.js';
import { nextElementId } from '../internal/dom.js';

/** @import { FormNode } from '@core/forms/types.js' */

/**
 * The message for a rule about a set of values. ADR-0102.
 *
 *     <ui-form-error name="period" [.node]="form.fields.period"
 *                    error-class="…"></ui-form-error>
 *
 * A group has no control, so this is `ui-field` without the control wiring.
 *
 * The code comes from `node.visibleError`, which is a `FormGroup`'s or a `FormArray`'s own
 * code after a submit or once every member has been visited. Its sentence comes from
 * `ui.field.*`, as in `ui-field`. A `FormField` works here too.
 *
 * `name` is the path of the node this displays, which `focusInvalidField` matches on. That is
 * the empty string for the form itself, `period` for a nested group, `contacts` for an
 * array. The element takes focus programmatically, so a refused submit has somewhere to send
 * the user.
 */
export class UiFormError extends SignalElement {
  static properties = {
    node: { attribute: false },
    messages: { attribute: false },
    name: { type: String },
    errorClass: { type: String, attribute: 'error-class' },
  };

  /**
   * The node whose error this shows. Usually a `FormGroup` or a `FormArray`.
   *
   * @type {FormNode | null}
   */
  node = null;

  /**
   * Error codes this application's server or its own validators can produce, to
   * sentences. Consulted before standard text, exactly as on `ui-field`.
   *
   * @type {Readonly<Record<string, string>>}
   */
  messages = {};

  /** This node's path, as `invalidPath` reports it. Empty for the form itself. */
  name = '';

  errorClass = '';

  #errorId = nextElementId('ui-form-error');

  get errorId() {
    return this.#errorId;
  }

  /** The sentence for the current code, or the empty string when there is none. */
  get errorText() {
    const code = this.node?.visibleError.value ?? '';
    if (code === '') return '';
    return this.messages[code] ?? standardText('field', code);
  }

  onMount() {
    // Focusable by script rather than by tab. The message is not a stop on the
    // way through the form, but a refused submit has to be able to land on it.
    if (!this.hasAttribute('tabindex')) this.tabIndex = -1;
  }

  /** Put focus here. The same call `ui-field` answers, so one loop finds either. */
  focusControl() {
    this.focus();
  }
}

await defineComponent({ tag: 'ui-form-error', element: UiFormError, module: import.meta.url });
