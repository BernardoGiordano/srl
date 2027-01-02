# ADR-0153: A prerendered document has its own head

- Status: accepted
- Date: 2026-12-19
- Affects: `cli/delivery/document-head.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/page-render.mjs`, `cli/delivery/build.mjs`, `cli/delivery/refresh-documents.mjs`

## Context

The fallback answers any URL, so its hints stop at the root module (ADR-0080). A prerendered
document knows its route. Under the fallback's head, the browser would find the page's
chunks, templates, locale bundle and data one round trip at a time. Nothing would paint
until the linked stylesheet arrived, though the body already holds the page.

Hints alone make that worse, because they share the connection the stylesheet waits on.
Measured at 150 ms, 1.6 Mbit/s and a 4x CPU slowdown, they moved the first paint from 680 to
1,036 ms. With the stylesheet in the document as well, it came at 416 ms.

Six alternatives lost.

- The application can't map each route to its chunks. A `RouteDef` holds an opaque `load`
  closure, and the toolchain declares no routes (ADR-0038).
- The route chunk's static closure, which the report knows, names no API read, no locale
  bundle and no chunk a component imports later.
- A preload of the webfont delays the first paint, because the font competes with the
  document.
- Inlining only the rules the render uses would load the rest later and reorder the cascade,
  and every later navigation needs that rest.
- Inlining the stylesheet into the fallback would only make it larger. An empty root paints
  nothing before the application starts.
- A hint for every API read would show a signed-in visitor the signed-out data. A preload
  sends the cookie and no header the page adds, and Chrome still gives its answer to a
  request that carries `Authorization`.

## Decision

`cli/delivery/document-head.mjs` writes the head of every document. It is pure, with a
report and a list of reads in and HTML out.

- `withEntryHints` writes the fallback's head, which is ADR-0080's list.
- `withRouteHead` turns the finished fallback into one route's head. The build's stage,
  `srl prerender` and the server renderer all reach it through `composeDocument`.
- The renderer records each script and `fetch` the page was answered before it settled.
  Those reads are the route's files, so no route declares them.
- A script is hinted when it is one of the build's chunks. A fetched file is hinted when the
  import map pins it.
- An API read is hinted only when its `Vary` names `Cookie` and nothing beyond `Origin` and
  `Accept-Encoding`. The server thereby says that a preload gets the same answer as the
  page. Any other read starts when the page asks for it.
- `/build.json` is never hinted, because no page waits for it.
- Each stylesheet the build emitted moves into a `<style>` where its link was. The prerender
  checks its bytes against the pin, because the browser no longer does. A stylesheet on
  another origin stays a link.
- Every hint in a route's head is `fetchpriority="low"`. The files serve the takeover, and
  would otherwise compete with the document and its images.
- A `modulepreload` repeats the chunk's pin. A `fetch` preload carries no `integrity`,
  because Chrome ignores it there and logs a warning for each tag. The page's own `fetch()`
  still checks the bytes.
- The route's hints are sorted by URL, so two renders of one route write the same head.

The router writes the route's title and `<meta>` tags (ADR-0157). A rendered document also
runs the rules for a carried page ahead of the entry (ADR-0169).

## Consequences

- The render paints from the document alone.
- Each document carries the whole stylesheet, and a visit downloads it again unless the host
  answers 304. A page the service worker keeps carries it once more (ADR-0088).
- A visitor who speaks another language than the document downloads its locale bundle and
  then their own.
- An API that doesn't send `Vary: Cookie` gets no hint, and nothing reports it.
- A server that says `Vary: Cookie` and also reads another request header breaks the rule
  above, as it would break any cache.
- A read whose URL changes on each load, such as one with a timestamp, is hinted and never
  used.
- Reopen this when a stylesheet is so large that inlining it delays the first paint, or when
  the router can start a route's files itself.
