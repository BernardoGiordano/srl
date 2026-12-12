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
- Library modules call `pageEnvironment()` at call time, never at import. The theme
  reads the colour scheme when it is first configured or set. The router seeds
  `currentPath` and `queryParams` from the URL when it starts, so both are empty
  until then.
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
- Code that reads `currentPath` before any router starts gets `''`, not the address
  bar. Nothing in the library or the example does.
- Importing `theme.js` or `router.js` no longer reads the page.
- Module state is still one per process. That covers the injector, the installed
  manifest and environment, the message table, the template cache and the router's
  signals. A renderer that serves concurrent requests needs a scope for each.
- A relative `fetch`, such as the default `/app.manifest.json`, still needs a
  browser.
- A store that reads a cookie would let a server honour a saved theme or locale.
  `requestEnvironment` takes one as `localStorage`.
- Reopen this when a renderer adds per-request scopes, because the installed
  environment is one of the values a scope would hold.
