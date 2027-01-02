# ADR-0107: A window bounds what a table renders

- Status: accepted
- Date: 2026-09-10
- Affects: `source/components/data/ui-table.js`, `source/components/data/ui-table.html`, `source/components/test/data/table.test.js`, `tools/benchmark/workloads.mjs`, `tools/benchmark/budgets.json`, `docs/guide/collection.md`

## Context

A page size bounds the DOM in `client` and `server` mode. `none` and `infinite` render every
row they hold, and `infinite` accumulates rows, so its DOM grows for as long as the user reads.

A table that a user scrolls has 16 ms to produce its next paint. Rendering 10,000 rows whole
takes many times that ([the performance guide](../guide/performance.md)).

Three alternatives lost.

- A window that turns itself on past some row count would change how a screen looks because its
  data grew.
- A scroll helper beside the table would leave row identity, selection, focus, the header and
  the column widths to somebody else, and every one of those has to know about the window.
- An adapter for a virtualisation library has one consumer. An application that wants a whole
  grid suite puts that grid behind an adapter of its own.

## Decision

`virtualized` renders the rows a viewport can show. `collection/table-window-10000.render` and
the scroll workload beside it carry a product limit of 16 ms, which is absolute and does not
scale with the machine ([ADR-0044](0044-a-regression-must-be-relatively-and-absolutely-large.md)).

- It is opt-in, because it makes three promises the table can't check. The rows are uniform in
  height, the table is its own scroller, and fixed column layout is acceptable. A wrong guess
  would only show as a scrollbar that disagrees with the content.
- The window decides what is rendered and nothing else. `visibleRows` is still the page, and the
  selection, the status line, `aria-rowcount` and the query read it. `renderedRows` is the slice
  in the DOM, and the template asks `rowIndexAt(offset)` for every row's identity.
- A spacer row above and below holds the scroll extent. Rendered rows carry `aria-rowindex`.
- `row-height` is an estimate for the first paint. The table then measures a real row, because
  a spacer sized from a wrong number is a scrollbar that lies.
- A scroll that unmounts the focused row moves focus to the same part of the nearest row that
  survives. It focuses with `preventScroll`, or the focus would move the window again.
- In `infinite` mode the window asks for the next page. The load-more sentinel sits below the
  fold of a bounded scroller, where an intersection observer never fires or never stops.
- A page, sort or filter change opens at its first row. Rows that arrive in `infinite` mode
  leave the scroller where it was, because that is the same list getting longer.

## Consequences

- Declared column widths matter more on a windowed table, where the browser never sees the
  content of every row.
- Rows of varying height would reopen this. They need a measured offset per row and another data
  structure, which is a second implementation.
