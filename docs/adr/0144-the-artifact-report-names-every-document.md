# ADR-0144: The artifact report names every document

- Status: accepted
- Date: 2026-12-11
- Affects: `cli/delivery/artifact-report.mjs`, `cli/delivery/build.mjs`, `cli/delivery/service-worker.mjs`, `cli/delivery/verify-http.mjs`, `cli/server/host.mjs`

## Context

A prerendered page is a second HTML document in an artifact. The cache classes, the CSP, the
import map, composition, the service worker, the host and `verify-http` all have to know
that it exists.

Three alternatives lost.

- A glob over `public/**/*.html` finds template files too, because those are HTML. It would
  also be one more place that works the fact out again.
- A route-to-file map would have to be configured in each host. Any static host already
  serves `<route>/index.html`, so a derived path needs no configuration.
- An import map and CSP for each document can't work on one origin that sends one policy. A
  prerender that changed the map would also change which pins the running application
  trusts.

## Decision

A shell report carries `documents`, a list of `{ path, route, fallback }`. A document that
the application's own list named also carries `listedBy`, the pattern of its route
(ADR-0167).

- `path` is the document's inventory path and `route` the URL it answers. The path follows
  from the route by the directory-index rule every static host applies, so `/login` is
  `public/login/index.html`.
- Admission refuses any other pairing, a route under `/assets/`, a route that isn't a plain
  path, two documents for one route, and a document the inventory doesn't list as
  `revalidate`.
- Exactly one document is the `fallback`. It answers every navigation no file names and has
  a null `route` ([ADR-0158](0158-the-fallback-has-its-own-file.md)).
- Every document carries the same import map, and `security` stays one block. The CSP admits
  the map by one hash, so documents with different maps would need different policies on one
  origin (ADR-0129).
- One document stage declares the build's documents (ADR-0148). Security, entry hints,
  verification, the inventory and the report all read the list.
- Composition rewrites the import map in every document the source report names.
- `verify-http` checks the CSP on every document, then fetches each route and checks that
  the host answers it with that document. It does the same for a path no document names,
  which must get the fallback.

## Consequences

- A host that serves `/login` with the fallback instead of `public/login/index.html` fails
  `verify-http`.
- Only the fallback must hold an empty `<app-root>`. Every document must hold an
  `<app-root>` and a `<noscript>`.
- Reopen this if a page needs a different import map or a route that is not a plain path.
