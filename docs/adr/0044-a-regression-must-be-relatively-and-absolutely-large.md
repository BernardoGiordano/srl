# ADR-0044: A benchmark comparison fails only on a change the code made

- Status: accepted
- Date: 2026-08-12
- Affects: `tools/benchmark/measure.mjs`, `tools/benchmark/budgets.json`, `tools/benchmark/environment.mjs`, `tools/benchmark/browser.mjs`, `tools/benchmark/browser/`, `tools/benchmark/node/editor.mjs`

## Context

Two runs of identical code disagree. A laptop that warms up during the first run reports the second one slower. Chrome quantises `performance.now()` to 100 µs, so a 0.1 ms workload reports 0.1 or 0.2, and a percentage between the two is noise. A gate that fails on any of these gets switched off.

Five alternatives lost.

- A relative threshold alone turns one clock tick into a regression.
- An arithmetic loop as the only reference misses what slows a page. Desktop load slowed every render workload by 45 to 75% while the loop reported the machine unchanged at 1.01x.
- `@web/test-runner` owns the sample loop and decides when a page is recycled. It gives a suite no way to collect garbage or read a heap.
- `setRequestInterception` blocks the network and also disables Chrome's cache, which a warm start needs.
- An absolute limit on an editor's response time, set near one machine's numbers, fails on every slower machine.

## Decision

### What makes two runs comparable

- A result file describes the machine, the browser and the runtime dependency versions, and comparisons key on a hash of them. The versions are in it because a faster median after a Lit upgrade is a different fact from a faster median after an optimisation.
- Each run also measures two fixed workloads, one of arithmetic and one that builds styled elements and forces a layout. A time in the baseline is scaled by the one that matches the suite's kind of work.
- Neither loop may be tuned. A changed loop invalidates every recorded baseline.
- A run from another environment, or one whose references moved too far, is reported and fails no relative limit. A run whose references moved too far can't become the baseline.

### What fails

- A regression has to exceed a relative threshold and a minimum change for its unit. Thresholds are per suite. The tooling suite has a much wider one, because neither reference stands in for a disk or a child process.
- The gate reads the median. The p95 is reported, because a growing tail is worth seeing, but over a few samples it moves by tens of percent between two runs of identical code.
- A workload with no baseline entry is reported as new.
- `budgets.json` also holds four absolute limits, which are compared raw on any machine. Two are counts, one of them chain depth (ADR-0082). Two are the 16 ms of one frame, for a table window (ADR-0107). Each is a requirement with room in it.
- `editor/edit-burst.validations` is limited to 1. Ten edits inside one debounce window are one check on any machine, and the relative gate can't see a change of one under a `minDelta.count` of 20. No editor duration has an absolute limit.

### How a sample is taken

- The harness drives Chrome over the DevTools protocol. `--host-resolver-rules` and `--proxy-server` block the network and leave the cache alone. A workload that reaches for a CDN fails.
- The sample loop runs inside the page, because a protocol round trip per sample costs more than some workloads.
- Each sample's Lit root is cleared, because clearing it releases the signal effects `render()` owns.
- Each sample's answer is checked in the page and again in Node. A fast wrong answer fails the workload.
- A benchmark uses an element's public interface, so a change behind that interface needs no new benchmark.
- Editor workloads run over the real protocol against copies of the application in a temporary directory. Interactive ones take a hundred samples in the ci profile, so their p95 can be read.

## Consequences

- A uniformly slower machine reports no regression. A workload that got slower relative to the machine still does.
- A run slowed by a busy disk or network is not normalised.
- Results are comparable only within one environment profile.
- Reopen the absolute editor limit if an interactive p95 approaches its 100 ms target on a named machine.
