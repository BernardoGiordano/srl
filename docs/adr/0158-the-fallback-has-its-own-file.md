# ADR-0158: The fallback has its own file

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/delivery/artifact-report.mjs`, `cli/delivery/build.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/verify-http.mjs`, `cli/server/host.mjs`

## Context

The fallback answers every navigation no file names (ADR-0144), so it needs an empty
`<app-root>`. If it were `public/index.html`, which answers `/`, the home page could not be
prerendered. That is the page most visitors and crawlers open first. Angular has the same
conflict and writes its client-rendered fallback as `index.csr.html`.

Four alternatives lost.

- Moving the fallback only when a build prerenders `/`, as Angular does, would make the
  host's rewrite rule depend on a build flag. A refresh could not add `/` to a build that
  didn't name it, though it can add any other route (ADR-0151).
- A build without `index.html` breaks static hosts. They answer `/` through the directory
  index before any rewrite rule runs, and nginx's `try_files $uri $uri/` finds the root
  directory and answers 403.
- Unknown paths can't be answered with the prerendered home page. A visitor to `/orders/42`
  would see the home page until takeover, and a crawler would index it at every URL.
- Some static hosts look for a `404.html` by themselves, and they send it with status 404.
  Here the fallback also answers routes that exist.

## Decision

Every shell build writes the fallback to `public/index.csr.html`, and nothing else uses that
file.

- `FALLBACK` in `artifact-report.mjs` is that document. Its `route` is null, because it
  answers no URL of its own. Admission refuses a report whose fallback sits elsewhere.
- `/` is an ordinary route whose document is `public/index.html`. `--prerender /` and
  `srl prerender --route /` render it under the rules of every other route.
- A build that doesn't prerender `/` writes a copy of the fallback there, so `/` always has
  a document. Admission refuses a report without one.
- A host rewrites a navigation no file answers to `/index.csr.html`.
- The worker precaches `/index.csr.html`. A refresh compares that file to tell whether the
  served directory holds its build.
- `verify-http` requests a path no document can have and expects the fallback's bytes. It
  accepts a 404 there, because a host may send the fallback as its error page.
- A host that renders pages answers `/` from `index.html` only when that file isn't the
  fallback's copy (ADR-0164).

## Consequences

- A rewrite rule to `/index.html` works only while `/` isn't prerendered, because the two
  files then hold the same bytes. After that it answers unknown paths with the home page,
  and `verify-http` fails.
- A `/` that redirects has no document of its own, like any redirecting route. Its host can
  answer `/` with the target's document, because takeover follows the redirect and keeps the
  target's page.
- An artifact holds one more file, the size of the fallback, when `/` isn't prerendered.
- Reopen this if a host that can't rewrite to a named file matters.
