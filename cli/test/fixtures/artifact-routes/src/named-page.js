import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

export class NamedPage extends SignalElement {
  static properties = { name: { attribute: false } };

  name = '';
}

await defineComponent({ tag: 'named-page', element: NamedPage, module: import.meta.url });
