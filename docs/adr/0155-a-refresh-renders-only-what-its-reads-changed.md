# ADR-0155: A refresh renders only what its reads changed

- Status: accepted
- Date: 2026-12-20
- Affects: `cli/delivery/render-record.mjs`, `cli/delivery/page-render.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/server/page.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/bin/srl.mjs`, `source/lib/core/preferences/persistence.js`

## Context

`srl prerender` renders the routes its caller names (ADR-0151). A caller that decides which
pages an edit touched has to know which pages show that data, and nothing checks that it is
right. The renderer already watches what each page requests, to write its head (ADR-0153).

Four alternatives lost.

- Rendering every route and writing only the documents that differ still starts Chrome for
  every route, and Chrome is the cost.
- Each answer's body can't be read from the browser. Chrome finishes loading a body only
  once the page reads it, so a page that ignores the body of a 401 would hold the render
  forever.
- A page clock pinned to the start of the day would show a date up to a day older than the
  live page, and takeover would change the text.
- The record can't sit in the artifact or its report. The artifact is only read, and its
  report names the release (ADR-0074).

## Decision

With `recordReads`, each document comes with its render record. The record keeps every read
that went through an upstream and whether the page read the wall clock.

- A read counts when it is a GET the page sent as a `fetch`, an XHR or a script, by its
  `Sec-Fetch-Dest`. Images, fonts, stylesheets and event streams don't count.
- Before the page's request is forwarded, the same path is asked once more through the same
  upstream, with the page's headers minus the ones the browser adds. The record keeps a
  digest of that answer's status, `Vary` and body. So the recorded answer is never newer
  than the one the page saw.
- A refresh asks each recorded read with the same function, so the two digests compare. It
  asks each distinct read once, several at a time, so a slow answer holds up only the routes
  that read it.
- A script in the page flags a call to `Date.now()`, `Date()`, `new Date()` without
  arguments, or `Temporal.Now`. A `Date` made from a value reads no clock.

`srl prerender --record <file>` keeps one build's records in a file the caller names. A
route renders when one of these holds:

- the record has no render of it,
- its document is not in `--out`,
- its page read the clock,
- a recorded read answers differently, or doesn't answer.

The renderer starts only when some route has to render, or when the application has to be
asked for its list (ADR-0167).

- The record is written after the documents. With `--pages`, a list that changed is written
  before them too.
- A route that failed keeps its entry, which still describes its served document (ADR-0151).
- A record of another build, of another version or that doesn't parse counts as no record.
- A record and a `route` hook together are refused, because the hook's answers can't be
  asked again.
- `savePreference` stores no time. `configureI18n` saves the locale at startup, so otherwise
  every page would read the clock.

## Consequences

- Each read is asked twice while a refresh records. The build doesn't record, so the first
  refresh after a deploy renders every route.
- A page must follow from its reads and the clock. A render that uses `Math.random` or
  storage changes without the record seeing it.
- A page that reads the clock in another way isn't flagged. Examples are formatting the
  current time with `Intl` and no date, or adding up `performance.timeOrigin`.
- A page that reads the clock renders on every refresh.
- An upstream that answers by a header the record drops, such as `User-Agent`, answers
  differently each time, so its routes always render.
- A caller that renders into a staging directory must copy the served documents in first,
  because a route renders when its document is missing.
- Two renders of the same data differ in their bytes, because lit names its markers at
  random. Only a skipped render keeps its bytes.
