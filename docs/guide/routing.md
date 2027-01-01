# Routing and dynamic mounting

Attach a route table to the element that owns the outlet.

```js
onMount() {
  void attachRouter(this, createRoutes());
}
```

Paths may contain literal segments, `:param`, a `/*` prefix, or `*` as a
catch-all. When only a parameter changes, the router reuses the mounted
component and updates `routeParams`.

Routes follow these rules.

- The host may render its outlet after `onMount()`. The router waits for it and
  reports the missing selector if no outlet appears.
- The first match wins in flattened declaration order. A parent with children
  needs an index child to match its own path.
- `attachRouter()`, `navigate()`, and `navigationSettled` resolve after guards,
  lazy modules, route data, and mounting settle.
- `currentPath` and `queryParams` start from the page's URL, so links marked by
  `currentPath` are right in an application without a router. Only a router
  follows the URL after that.
- `navigationError` holds a failed navigation and clears after a success.
  Link clicks and history changes have no caller to reject. Entry navigation
  can reject `attachRouter()`.
- When the newest navigation settles, the router records a
  `NAVIGATION_MEASURE` (`srl:navigation`) User Timing measure from its start.
  Its `detail` is `{ url, failed, status }`, and `url` is the URL on screen. A
  superseded navigation records none, so the measure also means nothing is in
  flight. The prerender waits for it.
- A failed navigation restores the previous URL and view when the old view is
  still mounted. The router builds entering levels before releasing the old
  chain and unmounts any new level that loses the attempt.
- `stop()` removes listeners and releases the chain from child to parent.
  Attaching a new router stops the previous attachment.
- `AppRouter` and the matcher stay internal. Applications use
  `attachRouter()` and `navigate()`.
- `navigate()` leaves the origin with `location.assign` for an http or https
  URL on another origin, and throws for any other scheme, such as
  `javascript:`. A guard or a route redirect must stay on the origin.

## Route data

A route can fetch what its page renders before the page mounts. Each `resolve`
key names the element property that receives the value.

```js
{
  path: 'warehouses',
  load: () => import('./warehouses-page.js').then((m) => m.WarehousesPage),
  resolve: {
    rows: ({ signal }) => inject(INVENTORY_SERVICE).warehouses(signal).then((r) => r.rows),
  },
}
```

The page declares `rows` as a reactive property and has no loading state.

```js
static properties = { rows: { attribute: false } };
```

- Resolvers run after the guards, in parallel with the module fetch and with
  each other. Nothing is published until every one settles.
- A rejected resolver fails the navigation. The old screen and URL stay, and
  `navigationError` holds the cause.
- A resolver receives `route`, the `params` its own level can see, and a
  `signal` that aborts when a newer navigation starts.
- A retained layout resolves again only when its own params change. If the
  navigation then fails, the layout gets its earlier data back. A query change
  resolves nothing, so data that follows the query stays in a `resource()`.
- `resolve` on a componentless route or a redirect fails when attaching.

## The document head

A route can name the document's title and `<meta>` tags, as an object or as a
function of its level's data.

```js
{
  path: 'blog/:slug',
  load: () => import('./post-page.js').then((m) => m.PostPage),
  resolve: { post: postBySlug },
  head: ({ data }) => ({
    title: `${data.post.title} — My site`,
    meta: [
      { name: 'description', content: data.post.summary },
      { property: 'og:title', content: data.post.title },
    ],
  }),
}
```

- Every level of the matched chain may declare a head. A deeper level wins
  the title and any `<meta>` with the same `name` or `property`.
- A head function runs after the resolvers and before anything is published.
  It receives `route`, `params`, `data`, `pathname` and `query`, and a head
  that throws fails the navigation.
- The router writes the head when the navigation commits. A title or `<meta>`
  that no level names shows what the fallback document says.
- A navigation after the first one that changes the title also announces it
  to screen readers, through a hidden live region.
- A prerendered document carries the head its route wrote, so a crawler
  reads it without running the page.
- A head reads a signal's value once per navigation.
- Build an absolute URL, such as `og:url` or `og:image`, from your public
  origin. The prerender serves the page from a local origin.
- `head` on a redirect fails when attaching.

## The HTTP status

A page [rendered on a server](rendering.md#rendering-on-a-server) answers with the status its
route names.

```js
{ path: '*', component: NotFoundPage, status: 404 }
```

The deepest level that names one wins, and 200 is the default. A URL that no route matches
is a 404. A browser and a static host ignore `status`.

## Child layout routes

A parent route can supply a path prefix, guard, and layout that remains mounted
while its children change.

```js
{
  path: '/settings',
  load: () => import('./settings-layout.js').then((m) => m.SettingsLayout),
  canActivate: requireSession,
  children: [
    { path: '', redirect: '/settings/users' },
    { path: 'users', load: () => import('./settings-users.js').then((m) => m.SettingsUsers) },
    { path: 'roles/:id', load: () => import('./settings-role.js').then((m) => m.SettingsRole) },
  ],
}
```

The layout marks the child outlet in its template.

```html
<h1>{{ t('settings.title') }}</h1>
<x-route-outlet></x-route-outlet>
```

- Changing children keeps the parent instance, its state, and its scroll
  position. Leaving the section unmounts children first.
- `canActivate` runs from parent to child on every navigation, before loading
  the child module.
- `canDeactivate` runs from child to parent for levels that will leave. It
  receives the element it guards. Returning `false` keeps the current view and
  URL.
- Parameters from matched levels merge into one `routeParams` signal. A deeper
  level wins when names repeat.
- A parent without a component can still contribute a prefix and guard.
- The router flattens and validates the tree when attaching. Invalid
  configurations fail before a user visits their paths.

`<x-route-outlet>` uses `display: contents` by default so it does not add a
layout box. Give it a class when the outlet itself should grow or take padding.

## Mounting a view

Routes, remotes, startup, and `<x-outlet>` use the mounting code in
`@core/elements/mount.js`.

```js
import { MountSequence, createElement } from '@srljs/core';

const sequence = new MountSequence();
const attempt = sequence.begin();
const request = {
  where: '<x-outlet>',
  load: () => import('./chart-panel.js').then((m) => m.ChartPanel),
};
const element = await createElement(request);
if (await attempt.place(container, element, request)) { /* it landed */ }
```

A request can name a component class, definition, or tag. `load` may resolve
one on demand, and a later visit reuses the registered definition. The mounting
code validates what a custom `create` function returns. Only the newest attempt
can place its element; older attempts release anything they acquired.
`MountError` names the caller through `where`. Properties in `props` are
assigned as properties, so object values survive.

The remote layer revokes its `HostContext` on departure. That security lifetime
belongs to the remote contract rather than the generic mounting code.
