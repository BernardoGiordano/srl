# ADR-0144: The artifact report names every document

- Status: accepted
- Date: 2026-12-11
- Affects: `cli/delivery/artifact-report.mjs`, `cli/delivery/build.mjs`, `cli/delivery/service-worker.mjs`, `cli/delivery/verify-http.mjs`, `cli/test/support/artifact-origin.mjs`, `tools/benchmark/origin.mjs`

## Context

A shell artifact had one HTML document, `public/index.html`, and eight places knew
it by name. `cacheClass` allowed only that path, so a second HTML file came out
`unknown` and the build refused it. `emitSecurity`, `verifyImportMap` and
`verifyBrowserRoot` wrote and checked only that file. `composeArtifact` rewrote the
import map in that file alone, so a second document would keep a map the new CSP no
longer admits. The service worker precached it as the only offline shell.
`verify-http`, the test origin and the benchmark origin sent the CSP on that file
alone.

A prerendered page is a second document. A build that emits one needs every consumer
to know it exists.

Three alternatives lost.

- **Find documents by globbing `public/**/*.html`.** Template files are HTML too,
  and the glob would be one more place that works the fact out again (ADR-0088).
- **A route-to-file map the host must be configured with.** Any static host already
  serves `<route>/index.html`, so deriving the path keeps deployment
  configuration-free.
- **An import map and CSP per document.** One origin sends one policy per response,
  and a prerender that changed the map would also change which pins the running
  application trusts.

## Decision

A shell report carries `documents`, a list of `{ path, route, fallback }`.

- `path` is the document's inventory path and `route` the URL it answers. The path
  follows from the route by the directory-index rule every static host applies, so
  `/` is `public/index.html` and `/login` is `public/login/index.html`. Admission
  refuses any other pairing, a route under `/assets/`, a route with an empty, dot or
  trailing segment, and a document the inventory doesn't list as `revalidate`.
- Exactly one document is the `fallback`. It answers every navigation no file names,
  which is the history fallback. It is `public/index.csr.html`, with a null `route`
  ([ADR-0158](0158-the-fallback-has-its-own-file.md)).
- Every document carries the same import map, and `security` stays one block. The
  CSP admits the map by one hash (ADR-0041, ADR-0129), so documents with different
  maps would need different policies on one origin.
- One document stage declares the build's documents (ADR-0148). Security, entry hints,
  verification, the inventory and the report all read the list.
- Composition rewrites the import map in every document the source report names.
- The service worker precaches the fallback without a pin and keeps each other
  document once a visitor loads it
  ([ADR-0154](0154-the-worker-keeps-the-pages-a-visitor-opens.md)). An offline
  navigation gets the page kept for its path, ignoring a trailing slash, or the
  fallback.
- `verify-http` checks the CSP on every document, then fetches each route and
  checks that the host answers it with that document's bytes. It does the same for a
  path no document names, which must get the fallback.
- The test origin and the benchmark origin take the list and send the CSP on every
  document.
- `artifact-report-fixture.mjs` holds one shell report and a variant with a second
  document. The report, `verify-http` and worker tests start from it or from the
  same shape.

## Consequences

- An artifact built before this change carries report version 1, and has to be rebuilt
  before it can be composed, released or benchmarked
  ([ADR-0074](0074-the-artifact-report-is-a-named-shape.md)).
- A host that serves `/login` with the fallback instead of `public/login/index.html`
  fails `verify-http`.
- Only the fallback must hold an empty `<app-root>`. Any other document must still
  hold an `<app-root>` and a `<noscript>`.
- The precache holds one document however many routes are prerendered (ADR-0154).
- Reopen this if a page needs a different import map or a route that is not a plain
  path.
