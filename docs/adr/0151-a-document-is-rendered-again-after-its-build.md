# ADR-0151: A document is rendered again after its build

- Status: accepted
- Date: 2026-12-18
- Affects: `cli/delivery/refresh-documents.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/output-tree.mjs`, `cli/bin/srl.mjs`

## Context

A prerendered document is as old as its build (ADR-0148). When someone edits a page between
deploys, a crawler reads the old text until the next one. A visitor sees current data once
the router takes the document over.

Five alternatives lost.

- A whole build for each edit would bundle every chunk again to change one document, and it
  needs the application's source and toolchain where the edit happens.
- Rendering into the artifact would rewrite its report. A release is named by the hash of
  `artifact.json` (ADR-0074), so an edit would rename it, and two refreshes would race on
  one file.
- A long-running render server would hold Chrome open between edits, and need a protocol, a
  port and a supervisor. An edit can wait for Chrome to start.
- The artifact's own document can't be the starting page. The page would start on the old
  render and keep whatever takeover leaves on the host.
- Writing nothing when one route fails would let one broken page hold back every other edit.

## Decision

`srl prerender --artifact <dir> --out <dir> --route <route>… [--proxy …]` renders routes of
a finished build and writes their documents into the directory a server answers from.

- The build's stage and this command render through `documentRenderer` in `prerender.mjs`,
  so a refreshed document is the one the build would have written. It returns each route's
  document or why it failed, and writes nothing. A route that fails doesn't stop the others.
- The artifact is only read. The command refuses its own `public/` as `--out`.
- The served directory must hold the same build. Its fallback is compared with the
  artifact's bytes before anything renders and again before the first document is written,
  because a deploy can land in between.
- The artifact's fallback must match the hash its report records. The import map pins every
  other file.
- A page starts on the fallback, also on a route that already has a document.
- Every route renders before any document is written. A route that failed keeps its served
  document and its record entry (ADR-0155), and the command exits non-zero. `--json` gives
  each route's `error`, or null, and the `status` its page answers
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)).
- Each document is renamed into place, so a reader gets the old one or the new one.
- The refusals of ADR-0148 hold. The directory of an existing document may be rendered into
  again, and a route the build never named may be added.

## Consequences

- The machine that refreshes needs Node, `@srljs/cli` and the whole artifact with its
  report. It also needs Chrome and the two prerender peers, unless it renders with
  `--renderer node` ([ADR-0162](0162-a-thread-renders-pages-over-a-dom-of-its-own.md)).
- The caller decides which routes an edit touched. With a render record the command finds
  them ([ADR-0155](0155-a-refresh-renders-only-what-its-reads-changed.md)), and with
  `--pages` it asks the application for its list
  ([ADR-0167](0167-an-application-lists-its-own-pages.md)).
- A route the caller names keeps its document until the caller deletes `<route>/index.html`.
  With `--pages` the command removes the page that left the list.
- A failed route renders again at the next refresh, because its document and its record
  entry are the old ones. A caller needs no retry of its own.
- A route that never settles costs its 30 seconds even when an earlier one already failed.
- A deploy that lands between the second check and the last rename leaves a document of the
  old build. The window is a few milliseconds, and the next refresh closes it.
- `verify-http` compares a host with the report, so a host that refreshes needs
  `--refreshed` ([ADR-0159](0159-a-refreshed-document-is-verified-by-what-it-runs.md)).
