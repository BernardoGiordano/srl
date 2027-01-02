# ADR-0152: One scope holds an application's module state

- Status: accepted
- Date: 2026-12-18
- Affects: `source/lib/core/foundation/scope.js`, `source/lib/core/foundation/reactive.js`, `source/lib/core/foundation/inject.js`, `source/lib/core/foundation/environment.js`, `source/lib/core/foundation/pins.js`, `source/lib/core/localization/i18n.js`, `source/lib/core/appearance/theme.js`, `source/lib/core/navigation/router.js`, `source/lib/core/preferences/persistence.js`, `source/lib/core/remotes/mfe.js`, `source/components/internal/text.js`, `source/lib/test/harness.js`

## Context

ADR-0147 let startup read a request instead of a tab. Nine modules still held their
state in module variables, so a Node process had one of each. They held the injector,
the installed environment and manifest, the message table, the theme, the router's
signals and attachment, the preferences configuration, the page's pins and the
collection's text resolver.

Two requests that overlap at an `await` would read each other's locale, and the second
one's `provide(AUTH_SESSION, …)` would replace the first one's session.

Four alternatives lost.

- **Pass a scope to every call.** `t()`, `inject()` and `locale.value` are called from
  templates and components that know nothing of the request, so every caller would
  change.
- **One process or `vm` context per request.** Each would evaluate every module again,
  and define and compile every component again.
- **Import `node:async_hooks` in the library.** The library runs in a browser, and the
  import would need a second entry point with its own copy of the state.
- **Give each request the process's providers as defaults.** A module a request loads
  lazily would register into that request, and the next request would miss it or
  inherit it, depending on who loaded first.

## Decision

`@core/foundation/scope.js` holds one `ApplicationScope` per application. A module
declares its state with `scoped(build)` and reads it at call time. `build` runs on the
first read in each scope.

- A browser has one scope per tab and installs nothing.
- A server calls `useScopeCarrier(new AsyncLocalStorage())` once, and runs each request
  in `runInScope(body)`. The library names only the three methods it calls, `getStore`,
  `run` and an optional `exit`. `exit` runs what every request shares, such as the read of a
  template, outside the request that asked (ADR-0165).
- A new scope is empty. It inherits nothing from the process or from another scope.
- `runInScope` throws without a carrier, because `body` would run in shared state.
- `scopedSignal(build)` is one exported signal with a value per scope. It extends
  `Signal`, so templates unwrap it, and every read, write and subscription goes to the
  scope's own signal. Every exported signal of the localization, theme and router
  modules is one.
- `scope.js` imports nothing, so Node loads it with `environment.js` and `pins.js`.

State that follows the deploy stays one per process, because every visitor gets the
same answer and building it again per request costs time.

| Stays per process | Why |
|---|---|
| Compiled templates and their sources | A class is defined once per process and attaches its template then. A second scope would find the class and no template |
| Component definitions, element stylesheets, template globals | Registered once, while their module evaluates |
| `Intl` formatters | Keyed by locale and options, so the answer is the same for everyone |
| The release identity, the clock, the Trusted Types policies | One per build, per suite and per realm |

The test harness exports `freshScope()`, which starts a test from empty module state.
It replaces `resetInjector`.

## Consequences

- A request's startup is `runInScope(() => startApplication({ environment, … }))`.
- Code that loses its async context, such as a callback from an emitter made outside
  the request, reads the process's scope. Nothing installs a manifest or a provider
  there, so `manifest()` and `inject()` throw.
- An application's own module-level state is still shared between requests. State
  that follows the visitor belongs in a service, or in `scoped()` or `scopedSignal()`.
  A module-level `computed` that reads a scoped signal keeps one answer for everyone.
- Each request loads its message bundles again. A server that minds can install a
  `fetch` that caches.
- `t()` costs about 3 ns more, measured in Node 22.
- The library renders in Node over a DOM that `cli/server/` provides
  ([ADR-0162](0162-a-thread-renders-pages-over-a-dom-of-its-own.md)).
  `cli/test/application-scope.test.mjs` runs the modules that need none.
- Reopen this when templates must differ per visitor, or when browsers ship
  `AsyncContext`.
