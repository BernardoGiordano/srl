# ADR-0160: Routes render at once, in tabs they reuse

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/delivery/prerender.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/delivery/build.mjs`

## Context

A fresh Chrome tab for each route takes longer than rendering most pages, and one Chrome
process opens all of them. Rendering at once therefore helps only while pages wait for an
API.

Measured with 54 routes on an 8-core Mac. The far API adds 80 ms to every answer, as a build
that reads production does. Memory adds up every Chrome process at its peak and counts what
they share more than once, so it compares the rows only.

| Tabs at once, each used for 10 routes | Local API | Far API | Memory |
|---|---|---|---|
| 1 | 5.1 s | 19.2 s | 1.0 GB |
| 4 | 4.6 s | 6.4 s | 2.1 GB |
| 8 | | 5.1 s | 3.0 GB |

Four alternatives lost.

- A header that tags each page's requests would have to be known to every forward and every
  record, and a forgotten strip would reach the upstream.
- A host alias for each context would show the page another hostname, and Chrome would need
  a resolver rule for each.
- A fresh context for each route, several at once, gains little and costs the memory all the
  same.
- One default for both commands fits neither. A build often reads an API over a network. A
  refresh runs beside its API, often on a small server.

## Decision

`concurrency` workers take routes from one list. In Chrome each renders in a tab the
renderer keeps.

- Each route's page loads from an origin of its own on a new port. That origin holds the
  page's failed forwards and its recorded reads, so nothing needs a tag.
- Between two loads a tab goes to `about:blank`, which ends the old document, and Chrome
  deletes what it stored, cookies included.
- A tab is replaced after ten routes, because its process grows with each page, and after
  any route that failed.
- The records share one asker, so a read many pages make is asked once (ADR-0155).
- `srl build` renders four routes at once in Chrome, or as many as the machine has cores
  when that is fewer. `srl prerender` renders one. `--concurrency <n>` changes either.
- Node renders one route at a time whatever `concurrency` says, because each page loads the
  modules anew and they define their elements in the thread's one registry.
- `launchChrome` takes the first Chrome `chrome-launcher` finds, without listing the rest,
  which can take seconds.

## Consequences

- A route can't read another's cookies, storage or service worker. It can see a longer
  `history.length`.
- A page's `location.port` differs from route to route, so a page must not render it.
- Reopen this if Chrome opens tabs in parallel, or if the upstream limits a build.
