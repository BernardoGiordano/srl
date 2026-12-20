# ADR-0153: A prerendered document has its own head

- Status: accepted
- Date: 2026-12-19
- Affects: `cli/delivery/document-head.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/build.mjs`, `cli/delivery/refresh-documents.mjs`

## Context

A prerendered document copied the fallback's head (ADR-0148). The fallback answers any
URL, so its hints stop at the root module (ADR-0080). A document for `/projects` knows
its route, and its head didn't. The browser found the page's chunks, templates, locale
bundle and data one round trip at a time.

The copied head also linked the stylesheet. The body already held the page, and nothing
painted until a second file arrived.

Measured on santella.dev's `/projects`, at 150 ms, 1.6 Mbit/s and a 4x CPU slowdown.
Times are in milliseconds. The last row also gives the site a fallback font with its
webfont's metrics, without which the largest paint waits for the webfont.

| Head | First paint | Largest paint | Takeover |
|---|---|---|---|
| The fallback's | 680 | 1,440 | 1,697 |
| Route hints at default priority | 1,036 | 1,588 | 1,670 |
| The same, with the stylesheet inlined | 416 | 1,548 | 1,628 |
| This decision, and the font | 276 | 296 | 1,498 |

Hints alone made the first paint worse, because they share the connection the stylesheet
waits on.

Six alternatives lost.

- **Map each route to its chunks in the application.** A `RouteDef` holds an opaque
  `load` closure, and the toolchain declares no routes (ADR-0038).
- **Take the route chunk's static closure from the report.** It names no API read, no
  locale bundle and no chunk a component imports later.
- **Preload the webfont.** It delayed the first paint to 824 ms, because the font
  competes with the document.
- **Inline only the rules the render uses.** The rest would load later and reorder the
  cascade, and every later navigation needs it.
- **Inline the stylesheet into the fallback too.** An empty root paints nothing before
  the application starts, so the fallback would only grow.
- **Hint every API read.** A preload sends the cookie and no header the page adds.
  Chrome still gives its answer to a request that carries `Authorization`, so a
  signed-in visitor would see the signed-out data.

## Decision

`cli/delivery/document-head.mjs` writes the head of every document. It is pure, with a
report and a list of reads in and HTML out.

- `withEntryHints` writes the fallback's head, which is ADR-0080's list, unchanged.
- `withRouteHead` turns the finished fallback into one route's head. The build's stage
  and `srl prerender` both call it.
- The prerender records each script and `fetch` the page was answered before it settled.
  Those reads are the route's files, so no route declares them.
- A script is hinted when it is one of the build's chunks. A fetched file is hinted when
  the import map pins it.
- An API read is hinted when its `Vary` names `Cookie` and nothing beyond `Origin` and
  `Accept-Encoding`. The server thereby says that a preload gets the same answer as the
  page. Any other read starts when the page asks for it.
- `/build.json` is never hinted, because no page waits for it.
- Each stylesheet the build emitted moves into a `<style>` where its link was. The
  prerender checks its bytes against the pin, because the browser no longer does. A
  stylesheet on another origin stays a link.
- Every hint in a route's head is `fetchpriority="low"`.
- A `modulepreload` repeats the chunk's pin. A `fetch` preload carries no `integrity`,
  because Chrome ignores it there and logs a warning per tag. The page's own `fetch()`
  still checks the bytes.
- The route's hints are sorted by URL, so two renders of one route write the same head.
- `DocumentStage` receives `{ root, fallback, entry, chunks, security }`, which a shell
  report also satisfies.

This replaces ADR-0148's rule that a document is the fallback's bytes around its own
root. ADR-0080's reason for leaving route chunks out still holds for the fallback, and
ADR-0144's single import map holds for every document.

## Consequences

- The render paints from the document alone.
- Each document carries the whole stylesheet. santella.dev's `/projects` grew from 11.7
  to 20.5 KB compressed, and a visit downloads that again unless the host answers 304.
- The worker precaches every document (ADR-0144), so each one now costs its install the
  stylesheet again.
- A visitor who speaks another language than the document downloads its locale bundle
  and then their own.
- An API that doesn't send `Vary: Cookie` gets no hint, and nothing reports it.
- A server that says `Vary: Cookie` and also reads another request header breaks the
  rule above, as it would break any cache.
- A read whose URL changes on each load, such as one with a timestamp, is hinted and
  never used.
- Reopen this when a stylesheet is so large that inlining it delays the first paint, or
  when the router can start a route's files itself.
