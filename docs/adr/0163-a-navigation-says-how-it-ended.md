# ADR-0163: A navigation says how it ended

- Status: accepted
- Date: 2027-01-01
- Affects: `source/lib/core/navigation/router.js`, `source/lib/core/navigation/head.js`, `source/lib/core/navigation/types.d.ts`, `cli/delivery/page-render.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/server/worker.mjs`, `cli/server/renderer.mjs`

## Context

The router knew why a navigation failed and passed on only `failed: true`. A build read
"its navigation failed" where the resolver had said "post nope answered 404".

A route's `status` was a constant, so no page could answer 404 from its data. Under
`createRenderer` a record that doesn't exist was a failed navigation, which answers 500 with
the empty fallback. A malformed URL such as `/posts/%E0%A4%A` was too, because the matcher
decoded the parameter and threw. In a browser a first visit to either one stopped the
router, and the page stayed empty.

Two kinds of page need a 404. One has a resolver that throws, because the API client throws
for a 404. The other asks for the record, gets null and draws its own "not found" view.

Seven alternatives lost.

- **Only `status` as a function.** A resolver that throws has no data to give it, so every
  resolver would have to catch the 404 and return null, and every page would need a second
  view.
- **A `notFound()` the application throws.** It is one more name to learn, and each resolver
  would catch an `ApiError` to throw it. `ApiError` already says the status.
- **A value the page writes during its render,** as Angular's `RESPONSE_INIT`. The status
  would depend on a component having run, and two components could disagree.
- **A redirect to `/404`,** as Angular's `RedirectCommand` from a resolver. The address bar
  loses the URL the visitor asked for, and a server answers 302 where a crawler needs 404.
- **Any later route that matches.** `/posts/:id` could then fall through to `/posts/*`,
  which may be a Remote's mount, and a missing post would answer 200.
- **400 for a malformed URL.** The browser opens such a URL without complaint, so the
  application needs a view for it, and it has one for "nothing is here". A 400 would be a
  second status for the same page.
- **A failed navigation in the browser and a 404 on the server.** A link would leave the old
  screen with an error, and a reload of the same URL would show a page.

## Decision

Every navigation ends with one outcome, `{ url, failed, status, reason }`. It is the `detail`
of the `srl:navigation` measure, and the router is the only place that decides it.

| What happened | `failed` | `status` | `reason` | On screen |
|---|---|---|---|---|
| The page was drawn | false | The route's, or 200 | null | The page |
| A resolver rejected with a `status` of 404 or 410 | false | The error's | The error's message | The `*` route |
| A parameter can't be decoded | false | 404 | The path, and that it isn't UTF-8 | The `*` route |
| No route matches | false | 404 | That no route matches | An empty outlet |
| A later navigation failed | true | The old screen's | The error's message | The old screen |
| The first navigation failed, or a later one after the old screen left | true | 500 | The error's message | What is left |

- `status` is a number, or a function of the context `head` takes. The deepest level that
  names one wins. It runs before anything is published, so one that throws or returns no
  whole number rolls back.
- Only a resolver can say that a record doesn't exist. A module that answers 404 is a broken
  deploy, and fails.
- The router then matches the same URL again inside the same navigation (ADR-0002). Only a
  route whose own path is `*` may answer, and none below the level that said so. Guards run
  for it as for any route. A redirect starts over with every route.
- The status of the missing record wins over the one the `*` route names, so a 410 stays a
  410.
- What a wildcard captured stays undecoded when it can't be decoded, because the `*` route
  has to match that URL.
- `reason` is a string, so the measure stays cloneable. It goes to the build's output and to
  the server's log, and no response carries it. A server logs every answer that has one.
- A build and a refresh refuse a document for a page that answers 400 or above, because a
  file server would send it with 200. `RouteOutcome` and `srl prerender --json` carry the
  `status`. A refresh leaves the old document in place, and removes it once the page leaves the
  application's list ([ADR-0167](0167-an-application-lists-its-own-pages.md)).
- `attachRouter` leaves a `srl:router` mark. When no navigation settles in time and the mark
  is missing, the error says that the application attached no router.
- A page error that repeats a failed navigation's reason is reported as that failure, so
  Chrome and Node word it the same way.

## Consequences

- An application whose API client throws `ApiError` answers 404 for a missing record and
  changes nothing.
- A 404 from any resolver replaces the page, a secondary read included. A page that can do
  without a read catches its error.
- An API that wrongly answers 404 for everything turns every page into a 404, where a crawler
  would have retried a 500. The server's log names each read.
- A layout that holds both the missing level and the `*` route resolves its data twice,
  because the router keeps nothing from the first match.
- A route given to a build by mistake, which no entry of the table matches, fails the build.
  It used to ship a document with an empty outlet.
- A route with a constant error status can't be prerendered. An error page for a host needs a
  route without one.
- An application without a router still waits the full timeout, because a router may attach
  late.
- A beacon that sends `reason` may send private data. The guide says not to.
- Reopen this if a page needs another status from a resolver, such as 401 or 451.
