# ADR-0147: One page environment

- Status: accepted
- Date: 2026-12-12
- Affects: `source/lib/core/foundation/environment.js`, `source/lib/core/application/runtime.js`, `source/lib/core/appearance/theme.js`, `source/lib/core/localization/i18n.js`, `source/lib/core/navigation/router.js`, `source/lib/core/http/client.js`, `source/lib/core/foundation/pins.js`, `source/lib/core/remotes/mfe.js`, `source/lib/core/preferences/persistence.js`, `tools/checks/verify-deps.mjs`

## Context

Startup needs facts about the page. They are its URL and base, the visitor's languages, the
colour scheme, the preference store, the import map and the element that takes `lang`, `dir`
and the theme. The router, the theme, localization, preferences, the HTTP client, the pins
and the remotes ask for them. A renderer in Node has none of the globals that hold them, and
a module that reads one at import fails before startup runs.

Four alternatives lost.

- Shimmed globals in Node would race between concurrent requests, and a shim hides which
  modules read the page.
- One `configure` call for each module makes startup install seven values, and a missed one
  reads the tab.
- An environment passed to every call would change every caller. `pinFor`, `t()` and
  `new ApiClient()` are called from code that knows nothing of the page.
- A snapshot taken once at startup goes stale. The URL and the colour scheme change later,
  and the router and the theme follow them.

## Decision

`@core/foundation/environment.js` defines one `PageEnvironment` with those facts and a watch
on the colour scheme.

- Two adapters fill it. `browserEnvironment()` reads the live tab on every access.
  `requestEnvironment(request, options)` reads a request's URL, `Accept-Language` and
  `Sec-CH-Prefers-Color-Scheme`. It takes the base, the import map and a store from
  `options`, and has no element.
- `useEnvironment(environment)` installs one, and with no argument restores the browser's.
  `startApplication` installs `spec.environment` before its first step.
- Library modules call `pageEnvironment()` at call time and never at import.
- `currentPath`, `queryParams` and `resolvedTheme` read it on their own first read, once in
  each application scope, so they answer without a router or `configureTheme`. The first
  read of the colour scheme also starts following it.
- A router that starts and a `configureTheme` call read the environment again, and wake no
  reader of a value that is the same.
- An environment with no element gets no `lang`, `dir` or theme attributes. A server writes
  them from `locale`, `direction` and `resolvedTheme`.
- The store field is named `localStorage`, after the global. `npm run verify` refuses that
  name in library modules, so it refuses every reader except `persistence.js` and this
  module (ADR-0015).
- The module imports only `scope.js`, by a relative path, and `pins.js` imports it the same
  way, so Node loads all three. `source/package.json` exports it for a server.
- Interaction stays on the globals. Link clicks, `popstate`, `pushState`, scrolling and
  `location.assign` happen only in a browser.

## Consequences

- A test sets the visitor's languages, URL, colour scheme and store directly.
- `currentPath` holds the whole pathname, base path included, as a router writes it.
- A signal read before another environment is installed keeps the first one's value until a
  router starts, or the theme is configured or first set.
- Without `configureTheme`, `<html>` gets the theme attributes, and `themechange` for a
  change of the system's theme, only once something has read `resolvedTheme` or set a theme.
  The palette follows `prefers-color-scheme` in CSS either way.
- In Node without the renderer, a read of one of these signals throws before an environment
  is installed.
- The installed environment is part of the application scope, so each request on a server
  has its own (ADR-0152).
- A relative `fetch`, such as the default `/app.manifest.json`, needs a browser or the page
  a server renderer gives it
  ([ADR-0162](0162-a-thread-renders-pages-over-a-dom-of-its-own.md)).
- A store that reads a cookie lets a server honour a saved theme or locale, and
  `createCookieStorage()` is one.
- Reopen this when startup needs a fact about the page that neither adapter can give.
