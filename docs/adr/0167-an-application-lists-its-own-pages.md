# ADR-0167: An application lists its own pages

- Status: accepted
- Date: 2027-01-02
- Affects: `source/lib/core/navigation/types.d.ts`, `source/lib/core/navigation/router.js`, `cli/delivery/page-list.mjs`, `cli/delivery/list-pages.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/delivery/render-record.mjs`, `cli/delivery/verify-http.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/server/worker.mjs`, `cli/bin/srl.mjs`

## Context

A build and a refresh render the routes somebody names (ADR-0148, ADR-0151). A route such as
`blog/:slug` has as many pages as there are records, and only the application knows them.
Without a list of its own, each application would write a crawler, and delete the documents
of withdrawn pages itself.

Twelve alternatives lost.

- The project model can't read the list from the source. It needs a service, a manifest and
  an API, so it has to run.
- A file of routes, or a module of its own as Angular's `app.routes.server.ts`, would be a
  second table, which drifts from the first.
- A sitemap as the list would have the application write XML so that a tool can read it
  back, and a host without one would have no list.
- Listing every route without params by itself, as Angular does, lists too much. `/login`
  and an editor behind a guard have a URL and want no document. A build would fail on the
  one and ship the other.
- A list that turns itself on by being declared would surprise an application that adds
  `pages` for a sitemap. Every build would start to need an API and a browser.
- Stripping the functions from the browser's chunks is an edit of the application's own
  code, which has to prove that nothing else uses what it removes.
- A start of its own for the list, beside `startApplication`, would skip the providers and
  the session the functions need, or repeat them.
- A page that answers 404 can't be withdrawn for that. Some proxies answer 404 for every
  path while the API behind them is gone, so one broken minute would remove every document.
- Asking each page of an empty list whether it is gone tells an empty blog from a broken
  API, and costs a render for each page that is still there.
- A flag that confirms a withdrawal has nobody to give it, because a backend runs the
  command after each edit.
- The list can't sit in the artifact or beside the served files. The artifact is only read
  (ADR-0074), and a file on the host is changed by whoever can change a document (ADR-0159).
- srl can't write the sitemap. It needs the public origin, the date each page changed and
  the links between its languages, and srl knows none of them.

## Decision

`pages` on a route says which pages it has. [The routing
guide](../guide/routing.md#the-pages-a-route-has) lists its values.

- A parent gives the params of its own path. A child is then asked once for each page of its
  parent, one after another, and siblings share the parent's answer. A parent alone is no
  page.
- Each param of the path needs a value by the end of the chain, from any level of it.
- An empty array fails the list, at every level. srl can't tell it from a broken answer. A
  route that has no pages on purpose says `false`.
- The routes are asked side by side, and one that fails stops no other. Together they have
  the time a page has to settle, and then `signal` aborts.

### Who asks

The renderer asks, whichever one renders (ADR-0166).

- It puts a function under `Symbol.for('srl.pages')` and starts the application on `/`.
  `attachRouter` finds the function, hands its routes over and never returns, so nothing is
  navigated and no guard or resolver runs.
- `askPages` then walks the routes inside the page. It is one function, which Chrome gets as
  text and the render thread calls.
- The functions run after `ready`. They inject services and read the upstreams as a page
  does, with GET and without a visitor's cookie (ADR-0149).
- The functions ship with the routes. They show which endpoint lists the pages, and a
  browser never calls them.

### A build

- `srl build --pages` renders the list. Without the flag nothing reads `pages`.
  `--prerender` beside it adds routes, and a page that is both is rendered once.
- A list that fails fails the build before a page renders, and the error names each such
  route.
- A listed page that can't have a document fails like a page that doesn't render, so one
  error names them all.
- The report gives each listed document `listedBy`, the pattern of its route.

### A refresh

`srl prerender --pages --record <file>` follows the list.

- The record keeps the list and what was read to make it (ADR-0155). While those reads
  answer as before and none of them was the clock, the list is the last one and nothing
  starts.
- A page left the list when the last list or the report's `listedBy` names it and the list
  now doesn't. Its document is removed before any page renders, with the directories it
  leaves empty. `/` goes back to the fallback's copy (ADR-0158).
- Only a document this build rendered is removed, by the rule `verify-http --refreshed`
  admits one (ADR-0159). Any other stays, and the output says so.
- A route whose list fails keeps its pages as they are. They stay on the record's list, the
  next refresh asks again, and the command exits 1.
- An application that can't be asked changes nothing, and a `--route` of the same command is
  never removed.
- A page on the list that answers 404 or 410 keeps its document and exits 1, as a route that
  is named does (ADR-0163). The list says that it exists, and the next one settles it.
- `--pages` without `--record` is refused. Nothing would know the pages an earlier refresh
  added, and one that is withdrawn would stay public.
- The record with the new list is written before the documents, so a refresh that is stopped
  leaves no page a later one can't withdraw.

### A sitemap and a check

- `srl pages --json` prints each page's route, params and pattern, and the application
  writes its sitemap from that. A list that fails prints nothing.
- `srl verify-http --refreshed --pages` asks for the same list. The host must have a
  document of this build for each page on it, and none for a page that left. Without
  `--pages` a page the build listed may be missing, because a refresh can have withdrawn it.

## Consequences

- A list that comes back shorter by mistake withdraws what it misses. Only an empty one is
  caught. The next good list renders those pages again.
- A list shows what anybody may see. A function can't list what needs a session.
- A build and a first refresh hold every document in memory until the last one is rendered,
  so tens of thousands of pages need a machine with room for them.
- A record belongs to one build. What a refresh added under an earlier build is unknown to
  the next one, so a deploy replaces the directory or deletes what the new build doesn't
  have.
- A page whose path isn't a plain one, such as a tag with a space, can't be listed. Its
  function has to leave it out (ADR-0144).
- Reopen this if a page needs to say more than its params, such as its date for a sitemap
  srl writes.
