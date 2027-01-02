# ADR-0154: The worker keeps the pages a visitor opens

- Status: accepted
- Date: 2026-12-20
- Affects: `cli/delivery/service-worker.mjs`, `source/lib/core/application/worker.js`, `source/lib/core/application/runtime.js`, `source/lib/core/navigation/attachment.js`, `cli/testing/web-test-runner.mjs`

## Context

The worker precached every document the build emitted (ADR-0144). Since ADR-0153 each
prerendered document inlines the stylesheet, so each one is about 20 KB compressed. A new
visitor's install downloaded every page, opened or not, and the install grew by one page
for each post.

Measured on santella.dev's build with six prerendered routes, gzip:

| Install | Documents | Other files | Total |
|---|---|---|---|
| Every document | 7 · 122.0 KB | 18 · 65.9 KB | 187.9 KB |
| The fallback only | 1 · 4.6 KB | 18 · 65.9 KB | 70.5 KB |

Registration also ran too early. The site called `registerServiceWorker()` once
`startApplication` resolved, which is before the first navigation has its data. On slow
4G the browser asked for `sw.js` 56 ms before takeover on `/projects` and 86 ms before
it on a post.

Six alternatives lost.

- **Precache a chosen subset of documents.** No build fact says which route a visitor
  opens, for the reason ADR-0080 gives about route chunks.
- **Precache every document after activation, when the page is idle.** The bytes are
  the same, and they still grow with the site.
- **Leave the timing to each application.** Every application would write the same
  rule. The site's comment claimed a timing its call didn't deliver.
- **Register on `load` alone.** `load` doesn't wait for a module's top-level `await`,
  so it can fire before the root is defined.
- **Register after a timer or an idle callback.** Neither knows when the page's own
  work ends.
- **Keep navigations and nothing else.** A router navigation changes the URL without a
  document request, so the worker sees only the landing page and reloads. A first visit
  would keep no page.

## Decision

- The precache holds the fallback, the stylesheet, the entry closure and the entry
  template group. Route documents are not in it.
- A navigation goes to the network first. The worker keeps the answer under the URL's
  path, ignoring a trailing slash and the query.
- It keeps only a complete same-origin answer that isn't redirected, is `text/html`, and
  doesn't say `no-store`.
- Offline, a navigation gets the page kept for its path, or the fallback.
- The install also keeps the documents of the windows open when it runs, which include
  the page that registered it. A page that fails to arrive doesn't fail the install.
- Activation turns on navigation preload, and a navigation takes `preloadResponse`
  before it fetches.
- `registerServiceWorker()` waits for the page's `load` event, then for a
  `startApplication` still running. When a router is attached by then, it also waits for
  the router's first navigation to settle. `after` replaces the whole wait.
- A shell attaches its router from `onMount`, and renders are microtasks. The call
  therefore looks for a router one task after startup ends, when every shell of the
  first render has mounted.
- When a hook or the root module awaits the call, registration waits for `load` alone.
  Waiting for startup would never end, because startup waits for the hook.
- The call returns a promise that reports each `then`, which is how `await`, a `return`
  and `Promise.all` begin to wait. Startup counts as waiting when that happens while a
  hook or the root module runs, or at any time for a call made in one. A hook that
  ignores the promise leaves the whole wait in place.
- `attachRouter` records the attachment in `core/navigation/attachment.js`, and the call
  reads it there, so registering a worker doesn't import the router.
- The test runner admits the `srl-worker` Trusted Types policy, so a test can call
  `registerServiceWorker()`.

This replaces ADR-0144's rule that the worker precaches every document and ADR-0088's
rule that registration timing is the application's.

## Consequences

- santella.dev's install falls from 187.9 to 70.5 KB compressed and stays there as posts
  are added.
- Takeover didn't change. Slow 4G, median of five first visits, in milliseconds:

  | Page | Before | After |
  |---|---|---|
  | `/projects` | 1,386 | 1,383 |
  | A post | 1,642 | 1,632 |

- A page never loaded as a document gets the fallback offline, and its API reads fail. A
  page reached by a router navigation counts as never loaded.
- The install requests the landing page again. A host that sends an ETag answers 304.
- An update's activation deletes the kept pages with the old cache, because their heads
  name the old chunks.
- The cache grows by one entry for each path a visitor loads. Nothing caps it.
- An application without a router registers once the page has loaded and startup has
  ended.
- An application that attaches its router after its first render, such as behind a lazy
  import, registers before that router's first navigation unless it passes `after`.
- A hook that awaits the call holds startup until the page has loaded.
- A browser can't tell which code makes a call after an `await`. Anything that awaits
  the call while a hook or the root module runs, such as a shell's `onMount`, registers
  on `load` too.
- A promise taken before `startApplication`, wrapped in another and awaited in a hook
  still blocks startup, because the wrapping began before any hook ran.
- A route guard or resolver that awaits the call blocks the first navigation, because
  only startup's own waits are tracked.
- A failed startup registers nothing. The promise `startApplication` returns is the
  caller's own, so an unhandled failure still reaches the console and the development
  server.
- A preloaded navigation carries `Service-Worker-Navigation-Preload: true`. A server that
  answers differently for it must say so in `Vary`.
- Reopen this if offline reading of pages a visitor never loaded matters, or if the kept
  pages need a cap.
