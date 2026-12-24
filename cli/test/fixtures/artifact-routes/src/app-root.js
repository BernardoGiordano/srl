import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { attachRouter } from '@core/navigation/router.js';

import { NamedPage } from './named-page.js';

/**
 * What `/api<path>` says, as text.
 *
 * @param {string} path
 * @returns {import('@core/navigation/types.js').RouteResolver}
 */
const named = (path) => async ({ signal }) => {
  const response = await fetch(`/api${path}`, { signal });
  if (!response.ok) throw new Error(`/api${path} answered ${String(response.status)}`);
  return response.text();
};

/** An application whose every page shows one API read, `/` among them. */
export class AppRoot extends SignalElement {
  onMount() {
    void attachRouter(
      this,
      ['', 'one', 'two', 'three'].map((path) => ({
        path,
        component: NamedPage,
        resolve: { name: named(`/${path}`) },
        head: ({ data }) => ({ title: String(data.name) }),
      })),
    ).catch((cause) => {
      console.error(cause);
    });
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
