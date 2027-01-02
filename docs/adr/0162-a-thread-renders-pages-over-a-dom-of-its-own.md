# ADR-0162: A thread renders pages over a DOM of its own

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/server/dom.mjs`, `cli/server/page.mjs`, `cli/server/worker.mjs`, `cli/server/renderer.mjs`, `source/lib/core/application/runtime.js`, `source/lib/core/navigation/router.js`, `source/lib/core/preferences/persistence.js`

## Context

ADR-0152 put every module's state behind an application scope, and only a browser ever
filled one. A page needed Chrome to render, so santella.dev started one for each refresh
(ADR-0151) on a server with 1 GB of memory. A page could not answer one visitor with their
own language, and an unknown URL answered 200.

Three things kept the library out of Node. `mount.js` read `document` at import, the
template linker used lit's client directives, and the HTML sanitizer parsed with a
`<template>`.

Six alternatives lost.

- **A linker that writes strings instead of lit templates.** It would be a second
  definition of every directive, projection and mount rule, and a component that renders
  with lit's `html`, or builds its own nodes, would come out empty.
- **lit's server renderer.** It writes a component into a shadow root, and the library
  renders into light DOM and projects content itself.
- **An existing DOM library, such as jsdom or happy-dom.** Each binds its element classes
  to one window, so a component defined once per process could not serve two pages. Each is
  also a large dependency for the part of the DOM the library uses.
- **Globals swapped before each page,** which ADR-0147 refused because two pages would race
  at the first `await`. Here the globals never change. They ask which page is running.
- **Render in the server's own process.** The browser's globals would replace the
  server's, and a component that never yields would stop every request.
- **Ask each application for a server entry.** `main.js` already says everything startup
  needs, and a second entry would drift from it.

## Decision

`cli/server/` renders an artifact's pages in worker threads. Each runs the chunks the
browser runs, lit included, over a DOM of its own. A pool decides how many there are and
what happens when one fails ([ADR-0165](0165-a-pool-owns-the-threads-that-render.md)).

- `dom.mjs` holds the tree, custom elements with their reactions, templates, events and
  HTML in and out. parse5 reads the HTML. A selector it doesn't know throws. Nothing is
  laid out, so every box is empty and no observer fires. Form controls are in `controls.mjs`,
  and dialogs and popovers in `overlays.mjs`.
- Chrome is the reference. `cli/test/renderer-parity.test.mjs` renders the whole collection in
  both, and lists each gap with what it costs
  ([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)).
- `page.mjs` gives each request a page. `document`, `location`, `history`, `fetch`,
  `performance` and the timers answer for the page whose work is running, which an
  `AsyncLocalStorage` carries. The library's scope sits on the same page.
- A page reads its own origin only, and so does each redirect it follows. A path under an
  upstream's prefix goes there with the visitor's cookie, authorization and language. A write
  gets a 405 (ADR-0149).
- `startApplication` hands its spec to the thread, under `Symbol.for('srl.server')`, and
  doesn't return there. The thread then runs startup once per page. What follows the call
  in `main.js` never runs on a server.
- `srl prerender --renderer node` and `srl build --renderer node` use the thread in place
  of Chrome. Each route loads the modules anew, as a browser does for each document, and a
  new thread takes over every 20 routes. Chrome stays the default.
- `createRenderer({ artifactRoot, upstreams })` answers a `Request` with a `Response`. Its
  pages share one copy of the modules in each thread. A page that fails answers 500 with the
  fallback, which the browser can still start. One that leaves for another document answers
  200 with it, and the browser leaves (ADR-0166).
- A shared module evaluates outside any page, the entry and every lazy chunk alike. It
  evaluates once and keeps what it read, so it must not read as the visitor whose page
  asked for it first. A resting page answers it, as the table below says. The page that
  asked still notes the chunk for its head.
- An answered page leaves memory. The thread clears its timeout, stops its timers and
  removes its elements, so memory follows the pages being rendered and not the ones
  already answered.
- A page's work ends when it answers, fails or times out. Its timers stop and its reads
  abort, so an upstream sees the connection close. A timer it starts later never fires,
  and a read it starts later rejects without being sent. These errors stay with the page
  that ended. They fail no open page and don't reach the server's log.
- A late read waits a second before it rejects. Code that catches the error and reads
  again at once would otherwise never yield, and every open page would lose the thread. The
  fourth one never settles, so such code stops there.
- A page answers with the status its navigation ended with. A URL that names nothing is a
  404 with the application's not-found page
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)).
- A navigation that ends on another path or query is a 302. Its `Location` is the path,
  query and hash the router ended on, written by `rootRelative` (ADR-0133), so a browser
  resolves it to the origin it asked. It names no origin, because the renderer knows only
  `request.url`, which the host builds. Behind a proxy that ends TLS, that URL can hold
  the wrong scheme or an inner host name.
- A navigation that moves only the hash is no redirect. A browser never sends the hash, so
  it would ask for the same page again without end. The router moves the hash in the
  browser.
- A page rendered for one visitor carries `lang`, `dir` and the theme on `<html>` and says
  `private, no-store`.
- `createCookieStorage()` keeps the saved theme and language in cookies, so the server
  renders with them. Other preferences stay in `localStorage`.
- Chrome prefers a light theme while it prerenders, as Node does. A build no longer
  follows the theme of the machine it runs on.

What code at a module's top level reads depends on who owns the module.

| At the top level | `createRenderer` | Prerendering, as in a browser |
|---|---|---|
| `location`, `document` | `/` on a placeholder origin, and the fallback | The page's |
| `fetch` of an upstream's path | No cookie, authorization or language | The page's, in its render record (ADR-0155) |
| Cookies and storage | Empty | The page's |
| The application scope | The process's, which no page reads | The page's |
| Listeners | Hear no page | Hear the page |
| Timers and reads | Go on until the thread stops | End with the page |
| An error nothing catches | Goes to the server's log | Fails the page |

Shared modules run as the resting page rather than as no page. An error that belongs to no
page fails every open one, and a module's failing timer would then cost each visitor of
the moment their page.

Measured with `srl prerender` on santella.dev's 54 routes on an 8-core Mac. Every document
and render record from Node equals Chrome's, except the random names lit gives its markers.
Memory is the peak footprint of the command and every process it started.

| Renderer | Time | Memory |
|---|---|---|
| Chrome, one route at a time | 4.9 s | 475 MB |
| Node | 2.5 s | 160 MB |

A second page from `createRenderer` takes about 4 ms on the test fixture, plus the time its
reads take.

## Consequences

- This is the second adapter ADR-0152 was built for, and it reopens ADR-0151 as that
  record planned. A server that refreshes documents needs no Chrome.
- A component that measures itself renders as if it had no size. One that needs an API the
  DOM lacks fails its page, and Chrome can still prerender that route.
- An inline style keeps the text the component wrote, where a browser drops a value it
  can't parse and rewrites some others.
- `document.cookie` on a server also holds the `HttpOnly` cookies, because the request does.
- A module-level variable of the application is shared by every visitor `createRenderer`
  serves, as ADR-0152 says. A chunk that an earlier page loaded and a module kept gets no
  hint in a later page's head, and neither does a chunk that a shared module imports as it
  evaluates.
- A read that a page starts and keeps in a module-level variable aborts with that page,
  and every later page that awaits it gets the error. `scoped()` gives each page its own,
  and a read at the module's top level belongs to no page.
- A shared module that needs a visitor to evaluate, such as one that throws when
  `/api/me` answers 401, fails for everyone. Node keeps a module that failed, so the pool
  replaces the thread, and the new one fails the same way.
- Node can't check a takeover (ADR-0161), and it takes no `route` hook.
- A Remote doesn't render on a server. Its route shows what the shell draws around it.
- Two renders of one page still read its data twice, on the server and at takeover.
- Reopen this if a page needs streaming, or if lit renders light DOM on a server.
