import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { inject } from '@core/foundation/inject.js';
import { attachRouter } from '@core/navigation/router.js';

import { API } from './api.js';
import { TextPage } from './text-page.js';

/** @import { PagesContext, RouteDef } from '@core/navigation/types.js' */

/**
 * A page that shows one record, at the path its params fill in.
 *
 * @param {string} path
 * @param {(params: Readonly<Record<string, string>>) => string} record
 * @returns {RouteDef}
 */
const page = (path, record) => ({
  path,
  component: TextPage,
  resolve: { text: ({ params, signal }) => inject(API).read(record(params), signal) },
});

/**
 * What the API holds at a path.
 *
 * @param {(params: Readonly<Record<string, string>>) => string} path
 * @returns {(context: PagesContext) => Promise<any>}
 */
const listed =
  (path) =>
  ({ params, signal }) =>
    inject(API).read(path(params), signal);

/** An application that says which pages it has, in every way a route can. */
export class AppRoot extends SignalElement {
  onMount() {
    attachRouter(this, [
      { ...page('', () => '/texts/home'), pages: listed(() => '/home') },
      { ...page('about', () => '/texts/about'), pages: listed(() => '/about') },
      page('login', () => '/texts/login'),
      { ...page('posts/:slug', ({ slug }) => `/posts/${String(slug)}`), pages: listed(() => '/posts') },
      {
        path: 'docs/:version',
        pages: () => import('./versions.js').then((m) => m.versions),
        children: [
          { ...page('', ({ version }) => `/docs/${String(version)}/index`), pages: true },
          {
            ...page(':page', ({ version, page }) => `/docs/${String(version)}/${String(page)}`),
            pages: listed(({ version }) => `/docs/${String(version)}`),
          },
        ],
      },
      { path: '*', component: TextPage, status: 404 },
    ]).catch(console.error);
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
