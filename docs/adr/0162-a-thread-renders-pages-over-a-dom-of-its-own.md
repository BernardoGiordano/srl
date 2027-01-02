# ADR-0162: A thread renders pages over a DOM of its own

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/server/dom.mjs`, `cli/server/page.mjs`, `cli/server/worker.mjs`, `cli/server/renderer.mjs`, `source/lib/core/application/runtime.js`, `source/lib/core/navigation/router.js`, `source/lib/core/preferences/persistence.js`

## Context

ADR-0152 puts every module's state behind an application scope, so one process can hold a
page for each request. Chrome is too heavy to start for a refresh on a small server
(ADR-0151). A prerendered document also can't answer one visitor in their own language, or
answer 404 for an unknown URL.

Six alternatives lost.

- A linker that writes strings in place of lit templates would be a second definition of
  every directive, projection and mount rule. A component that renders with lit's `html`, or
  builds its own nodes, would come out empty.
- lit's server renderer writes a component into a shadow root, and the library renders into
  light DOM and projects content itself.
- An existing DOM library, such as jsdom or happy-dom, binds its element classes to one
  window. A component defined once per process could not serve two pages. Each is also a
  large dependency for the part of the DOM the library uses.
- Globals swapped before each page would race at the first `await`, as ADR-0147 says. Here
  the globals never change, and they ask which page is running.
- Rendering in the server's own process would replace the server's globals with a browser's,
  and a component that never yields would stop every request.
- A server entry in each application would drift from `main.js`, which already says
  everything startup needs.

## Decision

`cli/server/` renders an artifact's pages in worker threads. Each runs the chunks the
browser runs, lit included, over a DOM of its own. A pool decides how many threads there are
and what happens when one fails ([ADR-0165](0165-a-pool-owns-the-threads-that-render.md)).

### The DOM and the page

- `dom.mjs` holds the tree, custom elements with their reactions, templates, events and HTML
  in and out. parse5 reads the HTML. A selector it doesn't know throws. Nothing is laid out,
  so every box is empty and no observer fires.
- Chrome is the reference. `cli/test/renderer-parity.test.mjs` compares the two and lists
  each gap ([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)).
- `page.mjs` gives each request a page. `document`, `location`, `history`, `fetch`,
  `performance` and the timers answer for the page whose work is running, which an
  `AsyncLocalStorage` carries. The library's scope sits on the same page.
- A page reads its own origin only, and so does each redirect it follows. A path under an
  upstream's prefix goes there with the visitor's cookie, authorization and language. A
  write gets a 405 (ADR-0149).
- `startApplication` hands its spec to the thread, under `Symbol.for('srl.server')`, and
  doesn't return there. The thread then runs startup once for each page. What follows the
  call in `main.js` never runs on a server.

### Prerendering and serving

- `--renderer node` on `srl prerender` and `srl build` uses the thread in place of Chrome.
  Each route loads the modules anew, as a browser does for each document, and a new thread
  takes over every 20 routes. Chrome is the default.
- `createRenderer({ artifactRoot, upstreams })` answers a `Request` with a `Response`. Its
  pages share one copy of the modules in each thread.
- A shared module evaluates outside any page, the entry and every lazy chunk alike. It
  evaluates once and keeps what it read, so it must not read as the visitor whose page asked
  for it first. A resting page answers it, with the fallback as its document and no
  visitor's headers. [The guide](../guide/rendering.md#state-that-visitors-share) says what
  code at a module's top level reads there. The page that asked still notes the chunk for
  its head.
- An error that belongs to no page fails every open one. A shared module's failing timer
  would then cost each visitor of the moment their page, so its errors go to the server's
  log.
- A page's work ends when it answers, fails or times out. Its timers stop, its reads abort
  and its elements go, so memory follows the pages being rendered. Errors it causes later
  stay with it, fail no open page and don't reach the log.

### The answer

- A page answers with the status its navigation ended with
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)). One that fails answers 500 with the
  fallback, which the browser can still start. One that leaves for another document answers
  200 with it, and the browser leaves (ADR-0166).
- A navigation that ends on another path or query is a 302. Its `Location` is the path,
  query and hash the router ended on, written by `rootRelative` (ADR-0133). It names no
  origin, because the renderer knows only `request.url`. Behind a proxy that ends TLS, that
  URL can hold the wrong scheme or an inner host name.
- A navigation that moves only the hash is no redirect. A browser never sends the hash, so
  it would ask for the same page again without end. The router moves the hash in the
  browser.
- A page rendered for one visitor carries `lang`, `dir` and the theme on `<html>` and says
  `private, no-store`.
- `createCookieStorage()` keeps the saved theme and language in cookies, so the server
  renders with them. Other preferences stay in `localStorage`.
- Chrome prefers a light theme while it prerenders, as Node does, so a build doesn't follow
  the theme of the machine it runs on.

## Consequences

- `document.cookie` on a server also holds the `HttpOnly` cookies, because the request does.
- A module-level variable of the application is shared by every visitor `createRenderer`
  serves, and so is a read a page starts and keeps in one (ADR-0152).
- A chunk that an earlier page loaded and a module kept gets no hint in a later page's head,
  and neither does a chunk that a shared module imports as it evaluates.
- [The guide](../guide/rendering.md#known-limits) lists what a page can't do on a server.
- Reopen this if a page needs streaming, or if lit renders light DOM on a server.
