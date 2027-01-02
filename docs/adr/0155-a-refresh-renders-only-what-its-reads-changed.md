# ADR-0155: A refresh renders only what its reads changed

- Status: accepted
- Date: 2026-12-20
- Affects: `cli/delivery/render-record.mjs`, `cli/delivery/page-render.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/bin/srl.mjs`, `source/lib/core/preferences/persistence.js`

## Context

`srl prerender` renders the routes its caller names (ADR-0151). The caller had to know
which pages show the data an edit changed. santella.dev kept that knowledge by hand, in
five routers, a table in its notes and a sweep. A project edit rendered every route, and
so did each sweep, whether or not anything had changed. A test checked that each router
named some route. Nothing checked that it named the right ones.

The prerender already watched what each page requested, to write its head (ADR-0153).

Four alternatives lost.

- **Render every route and write only the documents that differ.** It still starts Chrome
  for every route, and Chrome is the cost. It needs about 300 MB, and each route takes
  about 0.16 s.
- **Read each answer's body from the browser.** Chrome finishes loading a body only once
  the page reads it. santella.dev's session check never reads a 401's body, and the
  render waited for it forever.
- **Pin the page's clock to the start of the day.** The document would show a date up to
  a day older than the live page, and takeover would change the text.
- **Keep the record in the artifact or its report.** The artifact is only read, and its
  report names the release (ADR-0074).

## Decision

`renderDocuments` with `recordReads` returns each document's render record. The record
keeps every read that went through an upstream and whether the page read the wall
clock.

- The origin records a read when it is a GET the page sent as a `fetch`, an XHR or a
  script, by its `Sec-Fetch-Dest`. Images, fonts, stylesheets and event streams aren't
  recorded.
- Before it forwards the page's request, the origin asks the same path once more,
  through the same upstream, with the page's headers minus the ones the browser adds. It
  keeps a digest of the answer's status, `Vary` and body. The answer the record holds is
  therefore never newer than the one the page saw.
- A refresh asks each recorded read with the same function, so the two digests compare.
  It asks each distinct read once, eight at a time, so a slow answer holds up only the
  routes that read it.
- A script in the page flags a call to `Date.now()`, `Date()`, `new Date()` without
  arguments, or `Temporal.Now`. A `Date` made from a value reads no clock.

`srl prerender --record <file>` keeps one build's records in a file the caller names. A
route renders when one of these holds:

- the record has no render of it,
- its document is not in `--out`,
- its page read the clock,
- a recorded read answers differently, or doesn't answer.

Chrome starts only when some route renders. The record is written after the documents.
A route that failed keeps its entry, which still describes its served document
(ADR-0151). A record of another build, of another version or that doesn't parse counts
as no record. `--json` prints each route with `rendered`, the reason and any `error`. A record and a
`route` hook together are refused, because the hook's answers can't be asked again.

`savePreference` stops storing `savedAt`. Nothing read it, and `configureI18n` saves the
locale at startup, so every page read the clock.

Measured on a local copy of santella.dev with 54 routes. The cold refresh is the first
after a deploy.

| Refresh | Rendered | Time |
|---|---|---|
| Cold, no record | 54 | 8.6 s |
| Nothing changed | 1, `/projects`, which reads the clock | 0.84 s |
| Nothing changed, without `/projects` | 0 | 0.25 s |
| `/api/cv` answers differently | 1, `/cv` | 0.9 s |
| `/api/site` answers differently | 53, since the rail is on every page | 8.8 s |

## Consequences

- This reopens ADR-0151's "The caller decides which routes an edit touched." With a
  record, the caller names every route and says that something changed. With `--pages` it
  names none. The record then keeps the application's list with the reads behind it, so an
  unchanged list costs those reads and no start of the application
  ([ADR-0167](0167-an-application-lists-its-own-pages.md)).
- Each read is asked twice while the prerender records. The build doesn't record.
- A page must follow from its reads and the clock. A render that uses `Math.random` or
  storage changes without the record seeing it.
- A page that reads the clock through anything else isn't flagged. Examples are
  formatting the current time with `Intl` and no date, or adding up
  `performance.timeOrigin`.
- A page that reads the clock renders on every refresh. santella.dev's `/projects` shows
  "N days ago", and its stats change most sweeps anyway. A caller that wants an age
  limit would need a new option.
- An upstream that answers by a header the record drops, such as `User-Agent`, answers
  differently each time, so its routes always render.
- A caller that renders into staging must copy the routes' served documents in first,
  since a route renders when its document is missing.
- The first refresh after a deploy renders every route, because the record names the old
  build. A build could write a record beside its documents.
- A rendered document's bytes differ from the last render even with the same data,
  because lit names its markers at random. Only a render that was skipped keeps its
  bytes.
