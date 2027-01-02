# ADR-0099: A performance claim carries its standing

- Status: accepted
- Date: 2026-09-09
- Affects: `tools/benchmark/evidence.mjs`, `tools/benchmark/run.mjs`, `tools/benchmark/report.mjs`, `tools/checks/performance-check.mjs`, `docs/guide/performance.md`

## Context

A benchmark number leaves the repository when somebody quotes it, and the conditions that make it worth quoting have to travel with it. A green run says less than it seems to. A run on another machine fails nothing and still prints its medians. No workflow runs the gate, so a relative limit holds only when a person runs it on a matching machine. A table typed by hand loses all of that and outlives the run it came from.

## Decision

`tools/benchmark/evidence.mjs` turns a measured set into claims, and each claim has a standing.

| Standing | Meaning |
|---|---|
| `limited` | An absolute limit holds it, compared raw on any machine. |
| `gated` | A later run on the same environment profile fails if it regresses. |
| `reported` | Nothing fails if it moves. |

- The standing is a field, so a caller that prints "gated" has to read a value that says so. A run that can't be compared turns every claim that depends on the machine into `reported`, unless an absolute limit holds it.
- `measure.mjs` decides whether a comparison failed. This module decides what a number may be quoted as.
- The same call returns the provenance and the coverage. Coverage lists the workloads that are pending, unmeasured or left out of a baseline on purpose, and each gap states its reason.
- The artifact baseline records one workload on purpose, because its timings have no settled sample policy.
- `tools/checks/performance-check.mjs` generates the tables in `docs/guide/performance.md`, and prose there is written by hand. `npm run docs:performance` fails when the page disagrees with the baselines, and `npm run check` runs it.
- The guide says whether a workflow runs the gate. The generator reads that from `.github/workflows`.

## Consequences

- A number in the guide can't outlive its run. Recording a baseline without updating the page fails a check.
- "Gated" means that a matching machine would fail. It does not mean that one will.
- Reopen this when a workflow runs the gate on a known machine.
