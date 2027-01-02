# ADR-0147: One page environment

- Status: accepted
- Date: 2026-12-12
- Affects: `source/lib/core/foundation/environment.js`, `source/lib/core/application/runtime.js`, `source/lib/core/appearance/theme.js`, `source/lib/core/localization/i18n.js`, `source/lib/core/navigation/router.js`, `source/lib/core/http/client.js`, `source/lib/core/foundation/pins.js`, `source/lib/core/remotes/mfe.js`, `source/lib/core/preferences/persistence.js`, `tools/checks/verify-deps.mjs`

## Context

Startup read the page from the live tab in seven modules.

- `theme.js` called `matchMedia` and took `<html>` as its target at import.
- `router.js` read `location` at import to seed `currentPath` and `queryParams`.
- `i18n.js` read `location.search` and `navigator.languages`, and wrote `lang` and
  `dir` on `<html>`.
- `persistence.js` read `localStorage`.
- `client.js` resolved the API base against `location.origin`.
- `pins.js` read the import map `<script>` and resolved keys against
  `document.baseURI`.
- `mfe.js` resolved the manifest and remote locations against `document.baseURI`.

A renderer in Node has none of these globals, and the import-time reads fail before
startup runs. A test that needed a visitor's languages had to accept whatever the
runner reported.

Four alternatives lost.

- **Shim the globals in Node.** A `location` and a `navigator` per request would race
  between concurrent requests, and a shim hides which modules read the page.
- **One `configure` call per module.** `configurePreferences({ storage })` (ADR-0015)
  has that shape. Seven of them make startup install seven values, and a missed one
  reads the tab.
- **Pass the environment to every call.** `pinFor`, `t()` and `new ApiClient()` are
  called from code that knows nothing of the page, so every caller would change.
- **Snapshot the page once at startup.** The URL and the colour scheme change after
  startup, and the router and the theme follow them.

## Decision

`@core/foundation/environment.js` defines one `PageEnvironment`. It holds the URL,
the base, the visitor's languages, the preference store, the colour scheme with a
watch on it, the import map text, and the element that takes `lang`, `dir` and the
theme.

- Two adapters fill it. `browserEnvironment()` reads the live tab on every access.
  `requestEnvironment(request, options)` reads a request's URL, `Accept-Language`
  and `Sec-CH-Prefers-Color-Scheme`. It takes the base, the import map and a store
  from `options`, and has no element.
- `useEnvironment(environment)` installs one, and with no argument restores the
  browser's. `startApplication` installs `spec.environment` before its first step.
- Library modules call `pageEnvironment()` at call time, never at import.
- `currentPath`, `queryParams` and `resolvedTheme` read it on their own first read, once
  per application scope, so they answer without a router or `configureTheme`. The
  first read of the colour scheme also starts following it.
- A router that starts and a `configureTheme` call read the environment again, and
  wake no reader of a value that is the same.
- An environment with no element gets no `lang`, `dir` or theme attributes. A server
  writes them from `locale`, `direction` and `resolvedTheme`.
- The store field is named `localStorage`, after the global. `npm run verify`
  already refuses that name in library modules, so it refuses every reader except
  `persistence.js` and the environment module. ADR-0015.
- The module imports nothing, and `pins.js` imports it by a relative path, so Node
  loads both. `source/package.json` exports it for a server.

Interaction stays on the globals. Link clicks, `popstate`, `pushState`, scrolling
and `location.assign` happen only in a browser.

## Consequences

- Tests set the visitor's languages, URL, colour scheme and store directly. Two
  i18n tests that took the runner's `navigator.languages` now name the languages.
- Importing `theme.js` or `router.js` no longer reads the page.
- An application without a router marks its active links, and one without
  `configureTheme` follows the system theme. `currentPath` holds the whole pathname,
  base path included, as a router writes it.
- A signal read before another environment is installed keeps the first one's value
  until a router starts, or the theme is configured or first set.
- Without `configureTheme`, `<html>` gets the theme attributes and `themechange` of a
  system change only once something has read `resolvedTheme` or set a theme. The
  palette follows `prefers-color-scheme` in CSS either way.
- In Node without the renderer, reading one of these signals before an environment is
  installed throws, as every other reader does.
- The installed environment is part of the application scope, so each request on a
  server has its own (ADR-0152).
- A relative `fetch`, such as the default `/app.manifest.json`, needs a browser or the
  page a server renderer gives it
  ([ADR-0162](0162-a-thread-renders-pages-over-a-dom-of-its-own.md)).
- A store that reads a cookie lets a server honour a saved theme or locale, and
  `createCookieStorage()` is one.
- Reopen this when startup needs a fact about the page that neither adapter can give.
