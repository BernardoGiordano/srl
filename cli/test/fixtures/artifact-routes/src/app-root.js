import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { attachRouter, guard } from '@core/navigation/router.js';

import { NamedPage } from './named-page.js';
import { OncePage } from './once-page.js';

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

/** Whether the API admits this visit. */
const admitted = async () => (await (await fetch('/api/admitted')).text()) === 'yes';

/** Never yields. */
const spin = () => {
  for (;;);
};

/** An application whose every page shows one API read, `/` among them. */
export class AppRoot extends SignalElement {
  onMount() {
    void attachRouter(this, [
      { path: 'once', component: OncePage, canActivate: guard(admitted, '/one') },
      { path: 'gone', component: OncePage, status: 410 },
      { path: 'stuck', component: OncePage, resolve: { name: spin } },
      {
        path: 'session',
        load: () => import('./session-page.js').then((m) => m.SessionPage),
        resolve: { name: named('/me') },
      },
      {
        path: 'warm',
        component: NamedPage,
        resolve: {
          name: () => import('./timers.js').then((m) => (location.search === '?wait' ? m.warm : 'cold')),
        },
      },
      ...['', 'one', 'two', 'three'].map((path) => ({
        path,
        component: NamedPage,
        resolve: { name: named(`/${path}`) },
        head: ({ data }) => ({ title: String(data.name) }),
      })),
    ]).catch((cause) => {
      console.error(cause);
    });
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
