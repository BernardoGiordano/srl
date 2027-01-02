import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { currentPath, queryParams } from '@core/navigation/router.js';
import { resolvedTheme } from '@core/appearance/theme.js';

const place = () => `${currentPath.value}?${queryParams.value.toString()} ${resolvedTheme.value}`;

/** Where the module evaluates, and what it reads there. */
const evaluatedAt = place();
const session = await (await fetch(`/api/session?from=${location.pathname}`)).text();

/** A page whose module reads the API and the page's state as it evaluates. */
export class SessionPage extends SignalElement {
  static properties = { name: { attribute: false } };

  name = '';

  module = `${session} at ${evaluatedAt}`;

  get here() {
    return place();
  }
}

await defineComponent({ tag: 'session-page', element: SessionPage, module: import.meta.url });
