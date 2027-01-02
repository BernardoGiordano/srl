# ADR-0160: Routes render at once, in tabs they reuse

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/delivery/prerender.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/delivery/build.mjs`

## Context

The prerender rendered one route at a time, each in a fresh browser context (ADR-0148).
All of them loaded from one origin, which filed every read, failure and record entry
under the route rendering now. Two routes at once would have mixed them.

Measured on santella.dev's 54 routes, on an 8-core Mac. The far API adds 80 ms to every
answer, as a deploy that reads production does. Memory adds up the resident size of every
Chrome process at its peak, which counts what they share more than once. It compares the
rows, and a footprint is about half of it (ADR-0162).

| Tabs | At once | Local API | Far API | Memory |
|---|---|---|---|---|
| A fresh one per route | 1 | 12.6 s | | 0.9 GB |
| A fresh one per route | 4 | 10.5 s | | 1.7 GB |
| Reused, no limit | 1 | 4.6 s | | 1.2 GB |
| Reused for 10 routes | 1 | 5.1 s | 19.2 s | 1.0 GB |
| Reused for 10 routes | 2 | 4.5 s | 10.1 s | 1.4 GB |
| Reused for 10 routes | 4 | 4.6 s | 6.4 s | 2.1 GB |
| Reused for 10 routes | 8 | | 5.1 s | 3.0 GB |

The first two rows include 2.9 s that `chrome-launcher` spent listing every Chrome on
the Mac.

A fresh tab took 64 of a route's 154 ms, and 249 ms with four opening together, because
one Chrome process opens them all. Rendering at once therefore helps only while pages
wait for an API.

Four alternatives lost.

- **Tag each page's requests with a header the origin strips.** Every forward and every
  record would have to know the tag, and a forgotten strip would reach the upstream.
- **Give each context a host alias.** The page would see another hostname, and Chrome
  would need a resolver rule for each.
- **A fresh context per route, several at once.** It gained 2 s and cost 0.8 GB.
- **One default for both commands.** A build often reads an API over a network. A refresh
  runs beside its API, often on a small server, and gains nothing from the memory.

## Decision

`concurrency` workers take routes from one list, and each renders in a tab it keeps.

- Each route's page loads from an origin of its own on a new port. Its origin holds its
  failed forwards and its recorded reads, so nothing needs a tag.
- Between two loads a tab goes to `about:blank`, which ends the old document, and Chrome
  deletes what it stored, cookies included.
- A worker opens a new tab after ten routes and after any route that failed.
- The records share one asker, so a read many pages make is still asked once (ADR-0155).
- `srl build` renders four routes at once, or as many as the machine has cores when that
  is fewer. `srl prerender` renders one. `--concurrency <n>` changes either.
- `launchChrome` takes the first Chrome `chrome-launcher` finds, without listing the rest.

This replaces ADR-0148's fresh browser context per route.

## Consequences

- Outcomes stay in the order the routes were given, however they finish.
- A route can't read another's cookies, storage or service worker. It can see a longer
  `history.length`.
- Requests reach the API several at once during a build.
- A page's `location.port` differs from route to route, so a page must not render it.
- Reopen this if Chrome opens tabs in parallel, or if the upstream limits a build.
