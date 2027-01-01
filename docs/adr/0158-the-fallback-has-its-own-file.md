# ADR-0158: The fallback has its own file

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/delivery/artifact-report.mjs`, `cli/delivery/build.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/verify-http.mjs`

## Context

`public/index.html` did two jobs. It answered `/`, and it answered every navigation no
file names (ADR-0144). The second job needs an empty `<app-root>`, because the page is
unknown, so `/` was the one route that could not be prerendered (ADR-0148). A home page
is the page most visitors and crawlers open first.

Angular has the same conflict and writes its client-rendered fallback as
`index.csr.html`.

Four alternatives lost.

- **Move the fallback only when a build prerenders `/`,** as Angular does. The host's
  rewrite rule would then depend on a build flag. A refresh could not add `/` to a build
  that didn't name it, though it can add any other route (ADR-0151).
- **Write no `index.html` until `/` is prerendered.** A static host answers `/` through
  its directory index before any rewrite rule runs. nginx's `try_files $uri $uri/` finds
  the root directory and answers 403.
- **Answer unknown paths with the prerendered home page.** A visitor to `/orders/42`
  would see the home page until takeover, and a crawler would index it at every URL.
- **Call the file `404.html`,** which some static hosts look for by themselves. Those
  hosts send it with status 404, and here it also answers routes that exist.

## Decision

Every shell build writes the fallback to `public/index.csr.html`, and nothing else uses
that file.

- `FALLBACK` in `artifact-report.mjs` is that document. Its `route` is null, because it
  answers no URL of its own. Admission refuses a report whose fallback sits elsewhere.
- `/` is an ordinary route whose document is `public/index.html`. `--prerender /` and
  `srl prerender --route /` render it under the rules of every other route.
- A build that doesn't prerender `/` writes a copy of the fallback there, so `/` always
  has a document. Admission refuses a report without one.
- A host rewrites a navigation no file answers to `/index.csr.html`.
- The worker precaches `/index.csr.html`, and a refresh compares that file to tell
  whether the served directory holds its build.
- `verify-http` requests a path no document can have and expects the fallback's bytes. It
  accepts a 404 there, because a host may send the fallback as its error page.
- A host that renders pages answers `/` from `index.html` only when that file isn't the
  fallback's copy (ADR-0164).

This replaces the parts of ADR-0144 and ADR-0148 that kept `/` as the fallback.

## Consequences

- Every host's rewrite rule changes from `/index.html` to `/index.csr.html`. An old rule
  keeps working while `/` isn't prerendered, because the two files hold the same bytes.
  After that it answers unknown paths with the home page, and `verify-http` fails.
- An artifact built before this change must be built again before it is composed,
  released or verified.
- A `/` that redirects still has no document of its own, as any redirecting route. Its
  host can answer `/` with the target's document, because takeover follows the redirect
  and keeps the target's page.
- An artifact holds one more file, the size of the fallback, when `/` isn't prerendered.
- Reopen this if a host that can't rewrite to a named file matters.
