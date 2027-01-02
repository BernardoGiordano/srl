# ADR-0088: The service worker is generated from the artifact report

- Status: accepted
- Date: 2026-09-02
- Affects: `cli/delivery/service-worker.mjs`, `cli/delivery/build.mjs`, `cli/delivery/artifact-report.mjs`, `source/lib/core/application/worker.js`, `source/lib/core/application/runtime.js`, `source/lib/core/navigation/attachment.js`, `cli/testing/web-test-runner.mjs`

## Context

The artifact report records each file's cache class and hash. A worker that follows it lets
a second load reuse hash-named files and an offline tab open the application.

Seven alternatives lost.

- A bundler plugin that lists the output directory would work the same facts out a second
  time, and the two would drift.
- A precache of every document would grow by a page for each post, opened or not, because
  each document holds the stylesheet (ADR-0153). Filling it later, while the page is idle,
  moves the same bytes.
- A precache of chosen documents needs to know which route a visitor opens, and no build
  fact says that.
- A worker that kept navigations and nothing else would keep no page of a first visit,
  because a router navigation makes no document request.
- Applications that each chose when to register would all write the same rule.
- Registering on `load` alone is too early. `load` doesn't wait for a module's top-level
  `await`, so it can fire before the root is defined.
- A timer or an idle callback doesn't know when the page's own work ends.

## Decision

`serviceWorkerSource(facts)` is a pure function from report facts to JavaScript, and the
build emits its output as `sw.js`.

### What the worker stores

- The precache holds the fallback document, the stylesheet, the entry closure and the
  `entry` template group (ADR-0081). A first load of the fallback fetches that set anyway.
  `entryClosure` in `artifact-report.mjs` is its one definition. No route document is in it.
- Every precached file except the fallback is fetched against its import-map pin, and the
  build refuses one without a pin (ADR-0129).
- The install also keeps the documents of the windows open when it runs, the page that
  registered it among them. One that fails to arrive doesn't fail the install.
- Cache names follow `srl:<app>:<digest>`, and the digest covers each precached URL with its
  pin. Activation deletes only caches under this application's prefix, because other
  applications and remotes may share the origin.

### What the worker answers

- `/assets/` is cache-first. A response is stored only when its request carried integrity,
  so the cache holds verified bytes only.
- A navigation goes to the network first, through navigation preload. The worker keeps the
  answer under the URL's path, ignoring a trailing slash and the query. The answer has to be
  complete, same-origin, not redirected, `text/html` and without `no-store`. Offline, a
  navigation gets the page kept for its path, or the fallback.
- `app.manifest.json`, `build.json` and `i18n/*.json` are network-first with a cache
  fallback.
- Everything else goes straight to the network, the API and every remote included.
- The worker doesn't call `skipWaiting`, because a tab that runs old modules must not be
  served by a new worker.
- `srl build --worker retire` emits a retiring worker as `sw.js`. It skips waiting, deletes
  this application's caches, unregisters and answers nothing, so it retires every installed
  worker at the next navigation.

### When it is registered

- Registration is the application's own call, `registerServiceWorker()`. It goes through the
  `srl-worker` Trusted Types policy, which the build's CSP names.
- The call waits for the page's `load`, then for a `startApplication` still running, then
  for the first navigation of an attached router. `after` replaces the whole wait, and an
  application that attaches its router after its first render has to pass it.
- It looks for a router one task after startup ends, because a shell attaches its router
  from `onMount` and renders are microtasks.
- When a hook or the root module awaits the call, it waits for `load` alone. Startup waits
  for the hook, so a wait for startup would never end. The returned promise reports each
  `then`, which is how `await`, `return` and `Promise.all` begin to wait.
- `attachRouter` records itself in `core/navigation/attachment.js`, so registering a worker
  doesn't import the router.

## Consequences

- The cache turns over only when the precached bytes change, even under an unchanged URL.
- On an engine that ignores import-map pins, module requests carry no integrity, so their
  responses aren't cached.
- Every artifact carries a `sw.js`, whether or not anything registers it. The example
  doesn't, because a worker would change the request counts the benchmark gates.
- A deployment that serves a remote's files under `/assets/` would break the cache-first
  rule.
- A page reached only by a router navigation has no offline copy.
- An update's activation deletes the kept pages, because their heads name the old chunks.
- The cache grows by one entry for each path a visitor loads, and nothing caps it.
- A hook that awaits the call holds startup until the page has loaded. Whatever else awaits
  it while a hook runs, such as a shell's `onMount`, registers on `load` too, because a
  browser can't tell which code makes a call after an `await`. A promise taken before
  `startApplication`, wrapped in another and awaited in a hook still blocks startup.
- A route guard or resolver that awaits the call blocks the first navigation, because only
  startup's own waits are tracked.
- A preloaded navigation carries `Service-Worker-Navigation-Preload: true`. A server that
  answers differently for it has to say so in `Vary`.
- Reopen this if offline reading of pages a visitor never opened matters, or if the kept
  pages need a cap.
