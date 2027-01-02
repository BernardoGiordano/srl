# ADR-0078: An open panel is one module

- Status: accepted
- Date: 2026-08-27
- Affects: `source/components/internal/open-panel.js`, `source/components/inputs/ui-combobox.js`, `source/components/data/ui-table.js`, `source/components/shell/ui-menu.js`

## Context

A menu, a combobox and the table's column chooser each open a panel, and each owes the same
duties. A pointer down outside dismisses the panel. Escape dismisses it and returns focus to
the trigger. `aria-expanded` and `aria-controls` name an element that exists. Written once per
element, those duties drift apart.

Two alternatives lost.

- A `<ui-panel>` element would put a second custom element between a combobox and its own
  listbox. That changes the accessibility tree to share code.
- A mixin on `SignalElement` would make every element in the collection pay for state that
  three of them use.

## Decision

`internal/open-panel.js` owns an open panel, for the elements of this collection.
`openPanel(host, trigger, panel, options)` opens one and returns the single call that undoes
everything. That call may run twice.

- `host` is what counts as inside. The chooser lives in a toolbar strip inside a table that
  fills the screen, so a pointer on a row has to close it. The test reads `composedPath()`,
  because `contains()` is wrong about a shadow root in the panel.
- `trigger` owns the panel in the accessibility tree and takes focus back.
- `anchor` defaults to the trigger. A combobox announces its panel from its input and must be
  as wide as the whole control, so it names another element. `null` leaves placement to the
  consumer, as `ui-menu` does. Placement is the only duty a consumer may decline.
- `aria-controls` is present only while the panel is open, because the panel does not exist
  otherwise.

`panelBinding(options)` drives this from a component's `updated()`. It takes selectors, because
the panel is a different element each time it opens. It reads the lifetime at each open,
because an element gets a new one when it re-enters the DOM (ADR-0076).

Three overlays stay out. `ui-dialog` has all of this from the browser (ADR-0029).
`ui-app-shell`'s drawer is a full-width overlay that a click on its own backdrop closes.
`ui-sidebar-group` expands in the flow and has nothing to dismiss.

## Consequences

- A new panel in the collection gets every duty from one call.
- Escape reaches every open panel at once. A `ui-date-range` inside a combobox panel works,
  because the inner editor stops the event. A third level, or two panels with an order between
  them, would need a stack and would reopen this.
