import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { currentPath } from '@core/navigation/router.js';

/** What a URL that names nothing shows. */
export class MissingPage extends SignalElement {
  get path() {
    return currentPath.value;
  }
}

await defineComponent({ tag: 'missing-page', element: MissingPage, module: import.meta.url });
