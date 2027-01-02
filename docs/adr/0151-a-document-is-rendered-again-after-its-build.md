# ADR-0151: A document is rendered again after its build

- Status: accepted
- Date: 2026-12-18
- Affects: `cli/delivery/refresh-documents.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/output-tree.mjs`, `cli/bin/srl.mjs`

## Context

A prerendered document is as old as its build (ADR-0148). santella.dev edits posts,
projects, art and the CV in the browser, so a crawler reads the old text until the next
deploy. A visitor sees current data once the router takes the document over.

The build's stage already renders one route from a servable artifact. What was missing
is a way to run it on a build that has shipped.

Five alternatives lost.

- **A whole build per edit.** It bundles every chunk again to change one document, and
  needs the application's source and its toolchain where the edit happens.
- **Render into the artifact and rewrite its report.** A release is named by the hash of
  `artifact.json` (ADR-0074), so an edit would rename it. Two refreshes would also race
  on one file.
- **A long-running render server.** It would hold Chrome open between edits, and need a
  protocol, a port and a supervisor. An edit can wait for Chrome to start.
- **Take the artifact's own document as the starting page.** The origin answers a
  directory with its `index.html`, so the page would start on the old render and keep
  whatever takeover leaves on the host.
- **Write nothing when one route fails.** One broken page held back every other edit.
  santella.dev retried each route alone, which started Chrome once per route on a 1 GB
  server.

## Decision

`srl prerender --artifact <dir> --out <dir> --route <route>… [--proxy …]` renders
routes of a finished build and writes their documents into the directory a server
answers from.

- `renderDocuments` in `prerender.mjs` returns each route's outcome, its document or why
  it failed, and writes nothing. A route that fails doesn't stop the others. The build's
  stage and the command both call it, so a refreshed document is the one the build would
  have written.
- The build's stage fails when any route failed, and names each one.
- The artifact is only read. The command refuses its own `public/` as `--out`.
- The served directory must hold the same build. Its fallback is compared with the
  artifact's bytes before Chrome starts and again before the first write, because a
  deploy can land in between.
- The artifact's fallback must match the hash its report records. Every other file is
  pinned by the import map, which Chrome enforces.
- The origin answers each route that already has a document with the fallback.
- Every route renders before any document is written. The command then writes the
  routes that rendered. A route that failed keeps its served document and its record
  entry (ADR-0155), and the command exits non-zero. `--json` gives each route's `error`,
  or null, and the `status` its page answers
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)).
- Each document is renamed into place, so a reader gets the old one or the new one.
- The refusals of ADR-0148 hold. The directory of an existing document may be rendered
  into again, and a route the build never named may be added.

## Consequences

- The machine that refreshes needs Node, `@srljs/cli` and the whole artifact with its
  report. It also needs Chrome and the two prerender peers, unless it renders with
  `--renderer node` ([ADR-0162](0162-a-thread-renders-pages-over-a-dom-of-its-own.md)).
- The caller decides which routes an edit touched, or asks for the application's own list with
  `--pages` ([ADR-0167](0167-an-application-lists-its-own-pages.md)). With a render record, the caller names every route and the command finds
  the ones whose reads changed
  ([ADR-0155](0155-a-refresh-renders-only-what-its-reads-changed.md)).
- Removing the document of a route the caller names is the caller's, as deleting
  `<route>/index.html`. With `--pages` the command removes the page that left the list.
- Whatever made a failed route render still holds at the next refresh, because its
  document and its record entry are the old ones. So it renders again, and a caller
  needs no retry of its own.
- A build with a broken route renders the rest before it fails. A route that never
  settles costs its 30 seconds even when an earlier route already failed.
- The service worker names the documents its build shipped. A route added later is
  answered offline by the fallback.
- A deploy that lands between the second check and the last rename leaves a document of
  the old build. The window is a few milliseconds, and the next refresh closes it.
- `verify-http` compares a host with the report, so a host that refreshes needs
  `--refreshed` ([ADR-0159](0159-a-refreshed-document-is-verified-by-what-it-runs.md)).
