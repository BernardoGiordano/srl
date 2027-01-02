# ADR-0105: A selection is a set of row keys

- Status: accepted
- Date: 2026-09-10
- Affects: `source/components/data/ui-table.js`, `source/components/data/ui-table.html`, `source/components/internal/text.js`, `source/components/test/data/table.test.js`, `source/components/test/standard-text.js`, `example/src/pages/settings/settings-users.js`, `example/src/pages/settings/settings-users.html`, `example/i18n/en.json`, `example/i18n/it.json`

## Context

A sort reorders the page, paging swaps the rows out, a filter removes some and a reload
replaces the array. The table decides each of those, so a screen that kept its own selection
would have to reconcile it against all of them.

"Selected" also hides a question. It can mean the current page, the rows loaded so far, or
every record matching the query, including ones this browser has never seen. A checkbox built
before that answer means something different in each of the four pagination modes.

Three alternatives lost.

- A `selection="single | multiple"` mode would add a second control shape and give one property
  two meanings. Choosing one row is `interactive` plus `row-activate`, which exists.
- A table that kept the selected rows would hold records the consumer may have replaced.
  Comparing them needs an equality rule, and `rowKey` is the one the consumer declared.
- A `select-all-matching` checkbox reads as one control and asks a server how many records,
  under whose scopes, retrieved how. Export stays unbuilt for the same reason.

## Decision

- A selection is a set of row keys. No transition needs code to preserve it, and none can move
  it onto a different record.
- Its scope is the rows the table was given. `selection-change` carries
  `{ keys, rows, scope: 'loaded' }`, and `rows` may be shorter than `keys` on a server table. A
  screen that means every matching record owns that itself.
- A row whose `rowKey` is null or undefined can't be chosen and gets a disabled checkbox. The
  positional key that `*for` falls back to would name another record after a sort.
- The header checkbox acts on the rows of the current page. A wider action is a screen's
  button, because only the screen knows what it costs.
- In `client`, `none` and `infinite` mode, `rows` is the whole collection, so a key with no row
  is dropped with a `selection-change`. In `server` mode an absent key means "on another page",
  and it stays.
- A selection is never persisted. It is a step inside one workflow, and restoring it onto a
  list that has changed is worse than restoring nothing.

## Consequences

- Shift-click extends from a remembered key, so the anchor survives a sort. On another page the
  range is the clicked row alone.
- `rowSelectable` is read again only when its identity changes. A screen whose answer depends on
  other state passes a getter.
- A screen that must act on every record matching a query would reopen this. That is a server
  operation with its own authorization and progress.
