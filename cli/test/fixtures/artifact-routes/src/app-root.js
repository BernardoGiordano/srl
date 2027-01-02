import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { attachRouter, guard } from '@core/navigation/router.js';

import { alive, watch } from './alive.js';
import { ended, lasting } from './lasting.js';
import { MissingPage } from './missing-page.js';
import { NamedPage } from './named-page.js';
import { OncePage } from './once-page.js';
import { PostPage } from './post-page.js';
import { WrittenPage } from './written-page.js';

/**
 * What `/api<path>` says, as text. The error carries the answer's status.
 *
 * @param {string} path
 * @returns {import('@core/navigation/types.js').RouteResolver}
 */
const named = (path) => async ({ signal }) => {
  const response = await fetch(`/api${path}`, { signal });
  if (!response.ok) {
    throw Object.assign(new Error(`/api${path} answered ${String(response.status)}`), { status: response.status });
  }
  return response.text();
};

/** What `/api/notes/:id` says, or null when it has no such note. @type {import('@core/navigation/types.js').RouteResolver} */
const note = async ({ params, signal }) => {
  const response = await fetch(`/api/notes/${String(params.id)}`, { signal });
  return response.ok ? response.text() : null;
};

/** Reads a path of this origin whose pathname, `//evil.example/api/x`, starts like a host. */
const stray = async () => (await fetch('/.//evil.example/api/x')).text();

/** Leaves for a site that isn't this one, and never comes back. */
const leave = () => {
  location.assign(`https://idp.example/authorize${location.search}`);
  return hang();
};

/** What a history entry on another origin throws, and where the page is afterwards. */
const forge = () => {
  try {
    history.pushState(null, '', '//evil.example/x');
  } catch (error) {
    return `${error.name} at ${location.pathname}`;
  }
  return location.href;
};

/** Whether the API admits this visit. */
const admitted = async () => (await (await fetch('/api/admitted')).text()) === 'yes';

/** Never yields. */
const spin = () => {
  for (;;);
};

/** Yields, and never settles. */
const hang = () => new Promise(() => {});

/**
 * Starts work that outlasts the page, and settles as the query says once it is under way.
 *
 * @param {string} path
 * @param {(lifetime: AbortSignal) => Promise<void>} start
 * @param {AbortSignal} lifetime
 */
const leaving = (path, start, lifetime) => async () => {
  void start(lifetime);
  await fetch('/api/one');
  if (location.search === '?never') return hang();
  if (location.search === '?fail') throw new Error(`/${path} failed`);
  return path;
};

/** An application whose every page shows one API read, `/` among them. */
export class AppRoot extends SignalElement {
  onMount() {
    watch(document.documentElement, this);
    void attachRouter(this, [
      { path: 'once', component: OncePage, canActivate: guard(admitted, '/one') },
      { path: 'login', component: OncePage, canActivate: ({ query }) => query.get('next') ?? true },
      { path: 'top', component: OncePage, canActivate: () => location.hash === '#top' || '/top#top' },
      { path: 'signin', component: OncePage, resolve: { name: leave } },
      { path: 'forged', component: NamedPage, resolve: { name: forge } },
      { path: 'stray', component: NamedPage, resolve: { name: stray } },
      { path: 'gone', component: OncePage, status: 410 },
      { path: 'stuck', component: OncePage, resolve: { name: spin } },
      { path: 'never', component: OncePage, resolve: { name: hang } },
      { path: 'uncaught', component: OncePage, resolve: { name: named('/three') } },
      { path: 'alive', component: NamedPage, resolve: { name: alive } },
      { path: 'ended', component: NamedPage, resolve: { name: ended } },
      ...Object.entries(lasting).map(([path, start]) => ({
        path,
        component: NamedPage,
        resolve: { name: leaving(path, start, this.lifetime) },
      })),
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
      {
        path: 'posts/:id',
        component: PostPage,
        resolve: { name: (context) => named(`/posts/${String(context.params.id)}`)(context) },
      },
      {
        path: 'written/:node/:text',
        component: WrittenPage,
        resolve: {
          node: ({ params }) => params.node,
          text: (context) => named(`/texts/${String(context.params.text)}`)(context),
        },
        head: ({ data }) => ({ title: String(data.text), meta: [{ name: 'description', content: String(data.text) }] }),
      },
      {
        path: 'notes/:id',
        component: NamedPage,
        resolve: { name: note },
        status: ({ data }) => (data.name === null ? 404 : 200),
      },
      ...['', 'one', 'two', 'three', 'beside'].map((path) => ({
        path,
        component: NamedPage,
        resolve: { name: named(`/${path}`) },
        head: ({ data }) => ({ title: String(data.name) }),
      })),
      { path: '*', component: MissingPage, status: 404, head: { title: 'Nothing is here' } },
    ]).catch((cause) => {
      if (location.pathname === '/uncaught') throw cause;
      console.error(cause);
    });
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
