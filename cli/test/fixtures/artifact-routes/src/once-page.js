import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

/** The page of a route whose guard asks the API. */
export class OncePage extends SignalElement {}

await defineComponent({ tag: 'once-page', element: OncePage, module: import.meta.url });
