# ADR-0082: Chain depth is the gated delivery fact

- Status: accepted
- Date: 2026-08-30
- Affects: `tools/benchmark/chain.mjs`, `tools/benchmark/browser.mjs`, `tools/benchmark/node/startup.mjs`, `tools/benchmark/budgets.json`, `tools/benchmark/types.d.ts`, `cli/delivery/artifact-report.mjs`, `docs/guide/performance.md`

## Context

The benchmark resolves no host, so its own server answers each request in well under a
millisecond. That makes the numbers repeat, and it hides latency. Twenty requests in a row
take about as long as twenty at once, and the request count and the bytes are the same too.
A page that discovers a few kilobytes of JavaScript one round trip at a time would pass
every gate.

An absolute limit on a startup duration would fail on a slower machine for no fault of the
code. Depth is how many requests had to wait for another one to arrive. It is a count, so it
doesn't change with the machine and needs no speed scaling (ADR-0044).

## Decision

- `chain.mjs` derives depth from the initiator the browser reports for each request.
  `requestChain(records)` returns the longest chain and counts its root as 1. It is pure, so
  a test asserts the rule from a literal.
- The chain ends at the first routed view. Requests a mounted view starts for its own data
  would otherwise make the depth depend on how long the harness keeps reading.
- `chainDepth` is a metric of every load and navigation workload, in a unit of its own. Its
  `minDelta` is 1. The slack of 20 for counts would let a chain grow from three to ten.
- The build writes `chain`, as `{ depth, path }`, to the artifact report. `entryChain` walks
  `chunks[].imports` breadth-first, because a chunk reachable in one hop is discovered in
  one hop, however many longer ways lead to it. The walk also ends on a circular graph.
- It follows static imports only. A route chunk is a dynamic import, and following those
  would report the depth of the whole application.
- `parseReport` derives the chain again and refuses a report that disagrees.
- `product` in `budgets.json` limits `delivery/artifact-size.chainDepth` to the depth the
  example artifact builds. The limit is on the artifact, so it needs no browser. The source
  origin has no such limit, because it ships no bundler and its depth describes the source
  layout.
- The browser workloads' depth is gated against the baseline, like every other metric.
- `delivery/journey-40ms` pays for the round trip. It opens the built artifact cold with
  40 ms of added latency, 5 Mbit/s down and 1 Mbit/s up, and measures from document start to
  the first lazy route on screen. Its title states the latency and the download speed, so
  nobody quotes the number without them.
- The journey runs on the artifact origin only, because it is a claim about a built
  application. No baseline records it, so depth stays the gated fact.

## Consequences

- A change that adds a serial hop fails, and the limit on the build fails without a browser.
- A chunk of no bytes that adds a level shows here, where byte totals can't see it.
- Depth isn't latency. The same graph has the same depth on a fast connection and a slow
  one.
- Depth can't see a chain that gets wider. Twelve templates in one round trip are as deep as
  one.
- Emulation has no packet loss, congestion, TLS or DNS, so the journey's number is a floor.
- Reopen this when a baseline records the journey.
