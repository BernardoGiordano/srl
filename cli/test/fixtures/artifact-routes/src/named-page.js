import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { signal } from '@core/foundation/reactive.js';

export class NamedPage extends SignalElement {
  static properties = { name: { attribute: false } };

  name = '';

  presses = signal(0);

  press() {
    this.presses.value += 1;
  }
}

await defineComponent({ tag: 'named-page', element: NamedPage, module: import.meta.url });
