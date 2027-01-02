# ADR-0109: An update reports why it happened

- Status: accepted
- Date: 2026-09-10
- Affects: `source/lib/core/diagnostics/updates.js`, `source/lib/core/diagnostics/report.js`, `source/lib/core/diagnostics/types.d.ts`, `source/lib/core/elements/signal-element.js`, `source/lib/core/template/template.js`, `source/lib/test/diagnostics/updates.test.js`, `docs/guide/performance.md`, `docs/reference/source-layout.md`

## Context

An element renders when a signal its `render()` read changed or a reactive property was
written. A compiled binding patches its own lit Part when a signal its expression read changed,
and no element renders
([ADR-0014](0014-compiled-templates-and-scopes-keep-their-identity.md)). A timer around element
renders would report silence for the path that produces most updates.

Four alternatives lost.

- An always-on ring buffer makes every update pay for a record nobody reads, and the
  framework's own measurements would describe the instrumented build.
- A devtools panel or an inspection protocol is a second application or a compatibility surface,
  for one consumer with a console open.
- A state or component-tree inspector reads the live tree. That is a different question from
  explaining a change, and it needs a different lifetime.
- `onElementUpdate` and `onBindingUpdate` hooks leave each consumer to rebuild the nesting, the
  causes and the summaries.

## Decision

- Both paths report to `@core/diagnostics/updates.js`, which builds a tree. A binding patch
  recorded during an element's render is a child of that render. A patch outside any render is
  a top-level record. That difference is the diagnosis.
- The code that schedules an update names its cause. Nothing is inferred from timestamps.
- `cause: 'signal'` does not name the signal. `@preact/signals-core` reports no dependency by
  name, and a plausible guess would be worth less than an admission.
- `recordUpdates()` returns the call that stops it and yields the report. A second recording at
  the same time throws, because the two would split one tree.
- The limit bounds the tree and never the counts. Past 5,000 records `dropped` counts the rest,
  and a dropped record takes its children with it.
- `formatUpdateReport` renders text, which a console, a test and a bug report all take.

## Consequences

- With nothing recording, an update costs a null check and a call to an empty function.
- Every binding is labelled when its template compiles, because a recording almost always starts
  afterwards. That costs one `WeakMap` entry per binding.
- A second consumer of the records, such as a panel or a field beacon, would reopen this. So
  would a reactive library that names its dependencies.
