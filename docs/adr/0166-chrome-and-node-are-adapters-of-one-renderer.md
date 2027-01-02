# ADR-0166: Chrome and Node are adapters of one renderer

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/delivery/page-render.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/prerender.mjs`, `cli/server/pool.mjs`, `cli/server/worker.mjs`, `cli/server/page.mjs`, `cli/server/dom.mjs`, `cli/server/renderer.mjs`, `cli/origin/forwarding.mjs`, `cli/test/renderer-parity.test.mjs`

## Context

Two renderers produce a page, headless Chrome (ADR-0148) and Node (ADR-0162). Both follow
the same rules, and each rule that lives on one side, or on both, can drift from the other.

Nine alternatives lost.

- Rules that stay in the module that drives Chrome would make the server load that driver to
  read a constant.
- An interface at the level of a list of routes fits a prerender only. A server renders one
  page for each request, so it would need a second interface.
- An interface that returns a finished document would let each adapter compose documents its
  own way. A server writes `lang` and the theme on `<html>`, and a prerender doesn't.
- A local origin for Node's pages would send every read through two servers, and a page
  would still need the code that follows a redirect.
- A 302 to the site a page leaves for loses what the page saved first, such as the state and
  the verifier of an OAuth sign-in in `sessionStorage`. That stays on the server, so the
  visitor would come back to a sign-in that fails. It would also turn any address the page
  reads from its own URL into a redirect this origin answers.
- A 500 for such a page is wrong, because nothing failed, and a monitor counts it as an
  error.
- Dropping `Set-Cookie` would sign visitors out. An API that renews a session at each use
  has then replaced the one the visitor holds.
- Screenshots compare the wrong thing. The documents are what the two have to agree on.
- The web platform tests cover far more than components use, and say nothing of the
  collection.

## Decision

### The interface

`cli/delivery/page-render.mjs` holds the interface and what both adapters follow. That is
the names of the measure, the marks and the keys, the admission of a render, the composition
of a document, the clock watcher, and the words that say why a page has no document.

| Call | What it does |
|---|---|
| `render({ url, headers }, signal)` | Resolves to a `PageRender` once the navigation ended and the render settled. Rejects when the page gave no answer, and with a `PageLeftError` when it left for another document. |
| `pages({ url, headers })` | Starts the application and resolves to the pages its routes list ([ADR-0167](0167-an-application-lists-its-own-pages.md)). |
| `checkTakeover(route, html)` | Loads a finished document as a first visit and resolves to what its takeover lost (ADR-0161). |
| `close()` | Ends the renderer. |

- `chrome-renderer.mjs` is the Chrome adapter, and `renderPool` in `cli/server/pool.mjs` is
  the Node one. Neither imports the other, and `cli/test/renderer-boundary.test.mjs` fails
  on an import that leads across.
- The prerender opens the adapter a caller names, and `createRenderer` opens Node's. Both
  decide for themselves what a redirect or an error status means.

What an adapter doesn't support is part of the interface.

| | Chrome | Node |
|---|---|---|
| `checkTakeover` | Yes | Left out, because nothing loads a document |
| A `route` hook | Yes | Refused, because a page has no origin to hook into |
| A visitor's cookie or `Authorization` | Refused, because it renders for no visitor | Yes |
| `attributes` of `<html>`, and `cookies` | Empty | Yes |
| Pages at once in a prerender | As many as `concurrency` | One |

### A page's reads

ADR-0149 has one rule, and a page's `fetch` in Node enters it through `forwardRead`.

- A redirect comes back to the page's `fetch`, which follows it as a browser does. Each step
  has to stay on the page's origin. A `Location` on another origin rejects with a
  `TypeError`.
- The page keeps a cookie jar. An answer's `Set-Cookie` is in the page's next read and in
  `document.cookie`, by its path and its `HttpOnly`.
- The response for the visitor carries each `Set-Cookie` line, on a page, a redirect and a
  500 alike, because the API has renewed the session whatever became of the page. A line
  without a `Path` gets the one a browser would have given it. A read by a shared module
  belongs to no visitor, and its cookies are dropped.
- `history.pushState` and `replaceState` throw a `SecurityError` for another origin.

### A page that leaves

A page that calls `location.assign`, sets `location.href` or reloads has left. It has no
document in either renderer, and the error says where it went.

A server answers it with the fallback and a 200. The browser starts the application, which
leaves from there with whatever it saves on the way. No header names the other site, so a
visitor's own value can't choose it there (ADR-0133). The log names the site's origin and
not its path, which can hold what belongs to the visitor.

A guard or a route that redirects to another origin fails its navigation (ADR-0133), and
that is a 500.

### What a page may write

A server sends its markup to a visitor, so the DOM refuses what a browser refuses.

- A name for an element, an attribute, a class or a data property that the DOM standard
  doesn't allow throws. Without that, a name made from a visitor's data would be markup of
  its own.
- A page whose policy says `require-trusted-types-for 'script'`, which every build's does,
  can't assign text to `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `srcdoc`.
  `trustedTypes` is there, and admits the policy names the CSP admits.
- A text that a document would turn into markup, such as one that ends its comment, fails
  the page in both renderers ([ADR-0170](0170-a-render-ships-only-what-its-page-wrote.md)).

### The suite

`cli/test/renderer-parity.test.mjs` renders one fixture in both adapters and compares each
case, the head with its hints, the rest of the document, the status and the render record.

- The fixture holds every element of the collection with every input it has, and a test
  fails when one is missing. It also asks the platform questions, such as what
  `select.value` says or what a read answers.
- `GAPS` in the suite lists where the two differ and what it costs a page. A case that
  differs and isn't listed fails, and so does a listed one that no longer differs. [The
  guide](../guide/rendering.md#without-chrome) says what each gap means for an application.

### The default

Chrome is the default. The suite shows that the collection renders alike, and it says
nothing of an application's own components. Before Node could be the default:

- a build has to check a takeover without Chrome, or say that it didn't
- a page that measures a box, or writes a style a browser would rewrite, has to leave a
  warning, because those documents differ without an error
- more applications have to compare their routes in both

## Consequences

- A new Chrome can close or open a gap, and the suite then fails until the list says so.
- A document with an open dialog doesn't carry the dialog's scroll lock on `<html>`. A style
  written there after startup belongs to a component, which writes it again in the browser.
- A thread that stops under a page loses the cookies its first try was given, because the
  page renders again with the visitor's own.
- Reopen this if an adapter has to stream, because `render` resolves once.
