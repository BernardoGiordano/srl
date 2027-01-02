import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

export class TextPage extends SignalElement {
  static properties = { text: { attribute: false } };

  text = 'Nothing is here';
}

await defineComponent({ tag: 'text-page', element: TextPage, module: import.meta.url });
