# ADR-0167: An application lists its own pages

- Status: accepted
- Date: 2027-01-02
- Affects: `source/lib/core/navigation/types.d.ts`, `source/lib/core/navigation/router.js`, `cli/delivery/page-list.mjs`, `cli/delivery/list-pages.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/delivery/render-record.mjs`, `cli/delivery/verify-http.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/server/worker.mjs`, `cli/bin/srl.mjs`

## Context

A build and a refresh rendered the routes somebody named, one flag for each page (ADR-0148,
ADR-0151). A route such as `blog/:slug` had no way to say which pages it has, so each
application wrote its own crawler. santella.dev kept the same list four times. `routes.js`
had the patterns and the API the published paths. A script read `sitemap.xml` back with a
regular expression to build the flags, and a module of 365 lines named every route after each
edit and deleted the documents of withdrawn posts itself.

Twelve alternatives lost.

- **Read the routes from the source,** in the project model. A list needs a service, a manifest
  and an API, so it has to run. ADR-0038 left routes out of the model because one tool would
  read them. Three read this list now, and the model still needs none of them.
- **A file of routes,** or a module of its own as Angular's `app.routes.server.ts`. It would be
  a second table, which drifts from the first.
- **The sitemap as the list.** The application would write XML so that a tool can read it back,
  and a host without one would have no list.
- **List every route without params by itself,** as Angular does. `/login` and an editor behind
  a guard have a URL and want no document. A build would fail on the one and ship the other.
- **Turn the list on by declaring it.** An application that adds `pages` for a sitemap would
  start to need an API and a browser in every build.
- **Strip the functions from the browser's chunks.** That is an edit of the application's own
  code, which has to prove that nothing else uses what it removes.
- **A start of its own for the list,** beside `startApplication`. It would skip the providers
  and the session the functions need, or repeat them.
- **Withdraw a page that answers 404.** Some proxies answer 404 for every path while the API
  behind them is gone, as Traefik does for a stopped container. One broken minute would remove
  every document.
- **Ask each page of an empty list whether it is gone.** It tells an empty blog from a broken
  API, and costs a render for each page that is still there.
- **Withdraw only with a flag that confirms it.** A backend runs the command after each edit,
  and nobody is there to confirm.
- **Keep the list in the artifact or beside the served files.** The artifact is only read
  (ADR-0074). A file on the host is changed by whoever can change a document (ADR-0159).
- **Write the sitemap.** It needs the public origin, the date each page changed and the links
  between its languages. srl knows none of them, and would take a flag for each.

## Decision

### The route

`pages` on a route says which pages it has.

| `pages` | Pages |
|---|---|
| `true` | The one page of a path without params of its own |
| An array of params | One for each entry. A number becomes text, and a wildcard's value is `rest`. |
| `false` | None, on purpose |
| A function of `{ route, params, signal }` | One of the above, or a promise of it |
| Absent | The route is on no list |

- A parent gives the params of its own path. A child is then asked once for each page of its
  parent, one after another, and siblings share the parent's answer. A parent alone is no page.
- Each param of the path needs a value by the end of the chain, from any level of it.
- An empty array fails the list, at every level. srl can't tell it from a broken answer, and
  `false` says the other thing.
- The routes are asked side by side, and one that fails stops no other. Together they have the
  time a page has to settle, and then `signal` aborts.

### Who asks

The renderer asks, whichever one renders. `PageRenderer` has `pages(request)` beside `render`
(ADR-0166).

- The renderer puts a function under `Symbol.for('srl.pages')` and starts the application on
  `/`. `attachRouter` finds the function, hands its routes over and never returns, so nothing
  is navigated and no guard or resolver runs. ADR-0162 hands the application over the same way.
- `askPages` then walks the routes inside the page. It is one function, which Chrome gets as
  text and the render thread calls.
- The functions run after `ready`. They inject services and read the upstreams as a page does,
  with GET, without a visitor's cookie (ADR-0149).

In the library this is a lookup in `attachRouter`, 42 bytes of the minified gzip. The functions
ship with the routes. They show which endpoint lists the pages, and a browser never calls them.

### A build

- `srl build --pages` renders the list. Without the flag nothing reads `pages`.
- `--prerender` beside it adds routes, and a page that is both is rendered once.
- A list that fails fails the build before a page renders, and the error names each such route.
- A listed page that can't have a document fails like a page that doesn't render, so one error
  names them all.
- The report gives each listed document `listedBy`, the pattern of its route.

### A refresh

`srl prerender --pages --record <file>` follows the list.

- The record keeps the list and what was read to make it (ADR-0155). While those reads answer
  as before and none of them was the clock, the list is the last one and nothing starts.
- A page on the list renders when the record can't vouch for its document.
- A page left the list when the last list or the report's `listedBy` names it and the list now
  doesn't. Its document is removed before any page renders, with the directories it leaves
  empty. `/` goes back to the fallback's copy (ADR-0158).
- Only a document this build rendered is removed, by the rule `verify-http --refreshed` admits
  one (ADR-0159). Any other stays, and the output says so.
- A route whose list fails keeps its pages as they are, rendered again or not. They stay on the
  record's list, the next refresh asks again, and the command exits 1.
- An application that can't start, or can't be asked, changes nothing.
- A `--route` of the same command is never removed.
- A page on the list that answers 404 or 410 keeps its document and exits 1, as a route that is
  named does (ADR-0163). The list says that it exists, and the next one settles it. A deleted
  record normally leaves the list with the same edit, and is then never rendered.
- `--pages` without `--record` is refused. Nothing would know the pages an earlier refresh
  added, and one that is withdrawn would stay public.
- The record with the new list is written before the documents, so a refresh that is stopped
  leaves no page a later one can't withdraw.

### A sitemap and a check

- `srl pages --json` prints each page's route, params and pattern. The application writes its
  sitemap from that, with its own origin and its own dates. A list that fails prints nothing.
- `srl verify-http --refreshed --pages` asks for the same list. The host must have a document of
  this build for each page on it, and none for a page that left. Without `--pages` a page the
  build listed may be missing, because a refresh can have withdrawn it.
- Both ask in Node unless told otherwise, because nothing is drawn.

### Measured

On an 8-core Mac, with a test application whose API answers at once.

| 1,000 pages in Node | Time | Reads | Memory |
|---|---|---|---|
| Build | 21 s | | |
| First refresh | 13.5 s | 2,014 | 153 MB |
| Nothing changed | 0.22 s | 1,007 | 95 MB |
| One page added, one removed | 0.32 s | 1,018 | 124 MB |

200 pages in Chrome take 17 s to build and 8 s to refresh. A refresh without changes is the same
with either renderer, because neither starts.

On a copy of santella.dev's application with 50 posts in 60 pages, the list named the routes the
sitemap did. Six lines in its route table and a method that reads every post replace the script,
and the parts of the module that name, stage, place and remove documents.

## Consequences

- An application that upgrades changes nothing until it writes `pages` and passes `--pages`.
- A list that comes back shorter by mistake withdraws what it misses. Only an empty one is
  caught. The next good list renders those pages again.
- A route that is really empty has to say `false`, and a new blog's first build fails until it
  does.
- A list shows what anybody may see. A function can't list what needs a session.
- A refresh asks every read of every page again. An API that can say what changed since a moment
  would need a new option.
- A build and a first refresh hold every document in memory until the last one is rendered, so
  tens of thousands of pages need a machine with room for them.
- A record belongs to one build. What a refresh added under an earlier build is unknown to the
  next one, so a deploy replaces the directory or deletes what the new build doesn't have.
- A page whose path isn't a plain one, such as a tag with a space, can't be listed. Its function
  has to leave it out (ADR-0144).
- Two routes with the same pattern count as one when a list fails.
- Reopen this if a page needs to say more than its params, such as its date for a sitemap srl
  writes.
