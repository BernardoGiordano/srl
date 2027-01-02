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
  `NAVIGATION_MEASURE` (`srl:navigation`) User Timing measure from its start,
  which says [how it ended](#how-a-navigation-ended). A superseded navigation
  records none, so the measure also means nothing is in flight.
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
  `navigationError` holds the cause. An error with a `status` of 404 or 410 shows
  [the not-found page](#a-url-that-names-nothing) instead.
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

## A URL that names nothing

A URL names nothing when no route matches it, when its record doesn't exist, or when its
parameter can't be decoded. All three show the `*` route, and the address bar keeps the URL.

```js
[
  {
    path: 'posts/:slug',
    load: () => import('./post-page.js').then((m) => m.PostPage),
    resolve: { post: ({ params, signal }) => inject(API_CLIENT).get(`/posts/${params.slug}`, undefined, signal) },
  },
  { path: '*', component: NotFoundPage, status: 404 },
]
```

A resolver says that its record doesn't exist by rejecting with an error whose `status` is
404 or 410. `ApiError` carries the status the API answered, so the resolver above needs
nothing more. Elsewhere, put a `status` on the error you throw.

- The view is the same for a first visit, a link and the back button. `navigationError` stays
  null, because the visitor has a page.
- A section can have a `*` route of its own among its children. It answers for a missing
  record inside the section. When the section's own record is missing, a `*` route outside
  it answers.
- Only a route whose path is exactly `*` is a not-found page. A prefix such as `/shop/*` isn't.
- Without a `*` route the outlet stays empty, and the shell around it still shows.
- Catch the error of a read the page can do without, such as a list of related posts. A 404
  from it would otherwise replace the whole page.
- Every other error fails the navigation, a 403 and a 500 included.
- A `*` route gets the path it matched as `routeParams.value.rest`. A URL that can't be
  decoded, such as `/posts/%E0%A4%A`, leaves it as the URL has it.

A page can also draw its own "not found" view. Let the resolver return null, and let
`status` follow the data.

```js
{
  path: 'notes/:id',
  component: NotePage,
  resolve: { note: noteOrNull },
  status: ({ data }) => (data.note === null ? 404 : 200),
}
```

[ADR-0163](../adr/0163-a-navigation-says-how-it-ended.md) records the rules.

## The pages a route has

A page can be rendered ahead only when somebody knows its URL. `pages` says which pages a
route has, so `srl build --pages` can render them all
([Pages on a list](rendering.md#pages-on-a-list)).

```js
[
  { path: '', component: HomePage, pages: true },
  {
    path: 'blog/:slug',
    load: () => import('./post-page.js').then((m) => m.PostPage),
    resolve: { post: postBySlug },
    pages: async ({ signal }) => {
      const posts = await inject(API_CLIENT).get('/posts', undefined, signal);
      return posts.map(({ slug }) => ({ slug }));
    },
  },
  { path: 'login', component: LoginPage },
]
```

| `pages` | What it says |
|---|---|
| `true` | The route has one page. Its path has no params, or its parents give them. |
| An array, such as `[{ slug: 'hello' }, { slug: 'world' }]` | One page for each entry, which holds the params by name. |
| `false` | The route has no page now. |
| A function | One of the above, or a promise of it. |
| Nothing, as for `/login` above | The route is on no list. |

- A function receives `route`, the `params` its parents gave, and a `signal` to pass to
  `fetch`. It runs in the application once `ready` has settled, so it may call `inject`.
- It reads your API as a prerendered page does, which is with GET, without a session, and only
  under a prefix that `--proxy` names. It must list what anybody may see.
- An empty array fails the list. An API that is broken can answer with one, and a refresh would
  then remove every page. Return `false` when the route really has none.
- What a wildcard captures is `rest`, as in `{ path: 'docs/*', pages: [{ rest: 'guide/intro' }] }`.
- Neither guards nor resolvers run for the list. Each page still has to meet
  [what a route needs](rendering.md#what-a-route-needs) when it is rendered.

A parent gives the params of its own path, and each child is then asked once for each of them.
A parent is no page by itself.

```js
{
  path: 'docs/:version',
  pages: [{ version: '1' }, { version: '2' }],
  children: [
    { path: '', component: DocsHome, pages: true },
    { path: ':page', component: DocsPage, pages: ({ params, signal }) => pagesOf(params.version, signal) },
  ],
}
```

The function ships to the browser with the rest of the route, and the browser never calls it.
Anybody can read it there, so it must hold no secret, such as the address of an endpoint you
count on nobody finding. A long one can stay out of the first load in a module of its own, as
`pages: (context) => import('./page-lists.js').then((m) => m.posts(context))`.

[ADR-0167](../adr/0167-an-application-lists-its-own-pages.md) records the rules.

## The HTTP status

A page [rendered on a server](rendering.md#rendering-on-a-server) answers with the status its
route names, as a number or as a function of what
[`head`](#the-document-head) receives.

- The deepest level that names one wins, and 200 is the default. A function that returns
  undefined names none.
- A record that doesn't exist answers with the status of its error, whatever the `*` route
  names.
- A function runs after the resolvers and before anything is published. One that throws, or
  returns something other than a whole number, fails the navigation.
- A prerendered document always answers 200, so
  [a route that answers 400 or above has none](rendering.md#what-a-route-needs).
- A browser and a static host ignore `status`.

## How a navigation ended

The `detail` of the `srl:navigation` measure is a `NavigationOutcome`. A build, a server and
your own beacon read the same one.

| Field | What it says |
|---|---|
| `url` | The URL on screen. A failed navigation names the screen that stayed. |
| `failed` | Whether the navigation failed, as `navigationError` says. |
| `status` | What a server answers that screen with. It is 500 when a failure left no screen. |
| `reason` | Why it failed, or why the URL names nothing. Null otherwise. |

`reason` is the error's own message, for a developer. `srl build` prints it and a server logs
it, and no response carries it. It can hold private data, so don't send it from a visitor's
browser to a third party.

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
