import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

/** Shows what each probe of a group said. */
export class ProbesPage extends SignalElement {
  static properties = { answers: { attribute: false } };

  /** @type {{ name: string, said: string }[]} */
  answers = [];
}

await defineComponent({ tag: 'probes-page', element: ProbesPage, module: import.meta.url });
