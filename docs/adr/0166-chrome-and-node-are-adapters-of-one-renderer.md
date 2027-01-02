# ADR-0166: Chrome and Node are adapters of one renderer

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/delivery/page-render.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/prerender.mjs`, `cli/server/pool.mjs`, `cli/server/worker.mjs`, `cli/server/page.mjs`, `cli/server/dom.mjs`, `cli/server/renderer.mjs`, `cli/origin/forwarding.mjs`, `cli/test/renderer-parity.test.mjs`

## Context

Two renderers produce a page, headless Chrome (ADR-0148) and Node (ADR-0162). The rules
both must follow lived in the module that drives Chrome, and Node imported them from there.
That module imported Node back. Four names of the page protocol were written on both sides.

Node also had a forwarding rule of its own in the page's `fetch`, and it had drifted from
the one Chrome's origin uses (ADR-0149). It followed an upstream's redirect to any site,
dropped its `Set-Cookie`, and answered a dead upstream in other words.

CI compared the two on one fixture application. In an audit of 13 cases from the
collection, an open `ui-dialog` failed in Node and an open `ui-combobox` differed.

Nine alternatives lost.

- **Leave the rules in `prerender.mjs` and import them from both sides.** The server would
  load the Chrome driver to read a constant, and each side would stay free to import more
  of the other.
- **An interface at the level of a list of routes,** as the prerender had. A server renders
  one page for each request, so it would need a second interface.
- **An interface that returns a finished document.** A server writes `lang` and the theme on
  `<html>` and a prerender doesn't, so each adapter would compose documents its own way.
- **A local origin for Node's pages,** so that their reads cross a socket as Chrome's do.
  Every read would pass through two servers, and a page would still need the code that
  follows a redirect.
- **A 302 to the site a page leaves for.** The page often saves something first, such as the
  state and the verifier of an OAuth sign-in in `sessionStorage`. That stays on the server,
  so the visitor would come back to a sign-in that fails. It would also turn any address the
  page reads from its own URL into a redirect this origin answers.
- **A 500 for such a page, as before.** Nothing failed, and a monitor counts it as an error.
- **Drop `Set-Cookie` and say so.** An API that renews a session at each use has then
  replaced the one the visitor holds, and signs them out.
- **Compare screenshots.** The documents are what the two have to agree on.
- **Import the web platform tests.** They cover far more than components use, and say nothing
  of the collection.

## Decision

### The interface

`cli/delivery/page-render.mjs` holds the interface and what both adapters follow. That is the
names of the measure, the marks and the keys, the admission of a render, the composition of a
document, the clock watcher, and the words that say why a page has no document.

| Call | What it does |
|---|---|
| `render({ url, headers }, signal)` | Resolves to a `PageRender` once the navigation ended and the render settled. Rejects when the page gave no answer, and with a `PageLeftError` when it left for another document. |
| `pages({ url, headers })` | Starts the application and resolves to the pages its routes list ([ADR-0167](0167-an-application-lists-its-own-pages.md)). |
| `checkTakeover(route, html)` | Loads a finished document as a first visit and resolves to what its takeover lost (ADR-0161). |
| `close()` | Ends the renderer. |

- A `PageRender` is where the navigation ended, its status and reason, the root, the head,
  the reads and the render record. It also has what the page logged and the reads no upstream
  answered, so a build can say why.
- `cli/delivery/chrome-renderer.mjs` is the Chrome adapter. `renderPool` in
  `cli/server/pool.mjs` is the Node one.
- `renderDocuments` in `prerender.mjs` opens the adapter a caller names, for a build and for a
  refresh. `createRenderer` opens Node's. Both decide for themselves what a redirect or an
  error status means.

What an adapter doesn't support is part of the interface.

| | Chrome | Node |
|---|---|---|
| `checkTakeover` | Yes | Left out, because nothing loads a document |
| A `route` hook | Yes | Refused, because a page has no origin to hook into |
| A visitor's cookie or `Authorization` | Refused, because it renders for no visitor | Yes |
| `attributes` of `<html>`, and `cookies` | Empty | Yes |
| Pages at once in a prerender | As many as `concurrency` | One |

Neither adapter imports the other. `cli/test/renderer-boundary.test.mjs` follows every import
of the toolchain and fails on one that leads across, or on a loop.

### A page's reads

ADR-0149 has one rule, and a page's `fetch` enters it through `forwardRead`.

- A redirect comes back to the page's `fetch`, which follows it as a browser does. Each step
  has to stay on the page's origin. A `Location` on another origin rejects with a `TypeError`.
- The page keeps a cookie jar. An answer's `Set-Cookie` is in the page's next read and in
  `document.cookie`, by its path and its `HttpOnly`.
- The response for the visitor carries each `Set-Cookie` line, on a page, a redirect and a 500
  alike, because the API has renewed the session whatever became of the page. A line without a
  `Path` gets the one a browser would have given it. A read by a shared module belongs to no
  visitor, and its cookies are dropped.
- `history.pushState` and `replaceState` throw a `SecurityError` for another origin.

### A page that leaves

A page that calls `location.assign`, sets `location.href` or reloads has left. It has no
document in either renderer, and the error says where it went.

A server answers it with the fallback and a 200. The browser starts the application, which
leaves from there with whatever it saves on the way. No header names the other site, so a
visitor's own value can't choose it there (ADR-0133). The log names the site's origin and not
its path, which can hold what belongs to the visitor.

A guard or a route that redirects to another origin still fails its navigation (ADR-0133), and
that is a 500.

### What a page may write

A server sends its markup to a visitor, so the DOM refuses what a browser refuses.

- A name for an element, an attribute, a class or a data property that the DOM standard
  doesn't allow throws. Without that, a name made from a visitor's data was markup of its own.
- A page whose policy says `require-trusted-types-for 'script'`, which every build's does,
  can't assign text to `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `srcdoc`.
  `trustedTypes` is there, and admits the policy names the CSP admits.
- A text that a document would turn into markup, such as one that ends its comment, fails the
  page in both renderers ([ADR-0170](0170-a-render-ships-only-what-its-page-wrote.md)).

### The suite

`cli/test/renderer-parity.test.mjs` renders one fixture in both adapters.

- 12 pages hold the 59 states of the collection's elements. A test fails when an element, or
  an input of one, is in none of them.
- 7 pages ask the platform 187 questions, such as what `select.value` says or what a read
  answers. A question that throws shows the error's name, so one gap hides no other.
- Each case is compared, then the head with its hints, the rest of the document, the status
  and the render record. 7 more pages have no document, and both must say why in one way.
- `GAPS` in the suite lists where the two differ and what it costs a page. A case that differs
  and isn't listed fails, and so does a listed one that no longer differs.

It takes about 5 s, 2 of them for the build.

What the suite found and the DOM now has:

- `showModal`, `show`, `close` and `requestClose`, popovers, and the events both send
- the value, the options and the index of a select, the default and the sanitized value of each
  input type, radio groups, labels, `form.elements`, `form.reset()` and `FormData`
- the focus and its events, and a click that checks a box
- `CSS.escape`, the structural pseudo-classes, `:has()` and `:lang()`
- the ARIA properties, the parts of a link, and a class for every element of HTML

What still differs:

| Gap | What it costs a page |
|---|---|
| Nothing is laid out. | An open combobox, filter or column chooser is placed as if its anchor were empty. A browser shows a popover only once the page is live, and it is placed again then. A component that draws by its own size draws for an empty box. |
| An inline style keeps the text a component wrote. | A value a browser can't parse stays, and `red` isn't rewritten. |
| A list of nodes doesn't follow later changes. | A component that keeps `childNodes` and counts it later gets the old count. |
| A field has no `checkValidity` or `validity`. | The page fails. |
| A read resolves once its whole answer is there. | A page that waits for an endless answer never settles. |
| 47 names only a page on a screen has, such as `XMLHttpRequest` or `getSelection`. | A page that uses one fails, and the error names it. |

The first three are quiet. The others fail the page and name what is missing.

No image loads in Node, so `ui-avatar` shows a picture that is missing. Chrome may or may not
have seen the error by the time it captures the page, so the suite has no case for it.

### Node as the default

Chrome stays the default (ADR-0162). The suite shows that the collection renders alike, and it
says nothing of an application's own components. Before Node could be the default:

- a build has to check a takeover without Chrome, or say that it didn't
- a page that measures a box, or writes a style a browser would rewrite, has to leave a
  warning, because those documents differ without an error
- more applications have to compare their routes than the one ADR-0162 measured

## Consequences

- A third renderer, such as another browser, is one more adapter and one more column in the
  suite.
- A new element, or a new input of one, needs a state in the fixture.
- A new Chrome can close or open a gap, and the suite then fails until the list says so.
- A component that assigned text to `innerHTML` rendered on a server and failed in the
  browser. It now fails in both.
- A document with an open dialog doesn't carry the dialog's scroll lock on `<html>`. A style
  written there after startup belongs to a component, which writes it again in the browser.
- A cookie whose `Path` a page isn't under, such as `/api`, never reaches a server render,
  because the browser doesn't send it with the page's request.
- A thread that stops under a page loses the cookies its first try was given. The page renders
  again with the visitor's own.
- Pages of the collection render 2% to 11% slower in Node than before, and the slowest are the
  ones with open panels.
- Reopen this if an adapter has to stream, because `render` resolves once.
