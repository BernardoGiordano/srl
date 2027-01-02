# ADR-0102: A container rule has an element of its own

- Status: accepted
- Date: 2026-09-09
- Affects: `source/lib/core/forms/group.js`, `source/lib/core/forms/array.js`, `source/lib/core/forms/validators.js`, `source/lib/core/forms/types.d.ts`, `source/components/inputs/ui-form-error.js`, `source/components/inputs/ui-field.js`, `example/src/pages/sales/customer-detail-page.js`, `example/src/pages/sales/customer-detail-page.html`, `example/server/api.mjs`, `example/test/customer-form.test.js`

## Context

"The end day may not precede the start day" belongs to neither of the two controls it is about.
"At least one contact" may have no control at all. Computing such a rule is easy. Its message
needs a place on the screen, and `ui-field` is a label and one projected control.

Four alternatives lost.

- `ui-field` could take a container. Almost all of it is control wiring, and every line of that
  would be dead for a group.
- A validator could name the member that displays its code. That has no answer for
  `minRows(1)`, where no row exists to hold the message.
- A validator could return a path with its code. That needs a third error source on
  `FormField`, a path each leaf knows about itself, and a new push on every array change,
  because a row's path moves when the row above it goes. `applyErrors` already places a code
  by path and clears it on edit.
- A container could accept a server error. Nothing says which edit below the container would
  clear it. `setServerError` answers `false` from both containers, so a 422 that names
  `contacts` comes back unmatched.

## Decision

- `group(fields, validators)` and `fieldArray(create, initial, validators)` take the same
  `Validator<T>` a field takes, over the container's own value.
- `ui-form-error` shows the code. It is bound to a node and renders `visibleError` as a
  `role="alert"` paragraph. It resolves the code as `ui-field` does.
- `invalidPath` answers `''` when the container's own rule failed. `focusInvalidField` reads
  it, because `firstInvalid` says `''` for a valid form too.
- A member that is invalid on its own wins the path and the focus. A cross-field rule over a
  half-filled form is noise, and the specific control is the better place to send someone.
- A container shows its code after a submit, or once every member was touched. Disabled
  members are skipped, or one switched-off control would hide the message for good. An empty
  container counts as untouched, which keeps `minRows(1)` off a form nobody has filled in.

## Consequences

- `focusInvalidField` walks `ui-field` and `ui-form-error` and compares names. A selector would
  not do, because the path may be empty and `[name=""]` matches every unnamed element of both.
- A container with no validators keeps a constant where the computed would be. A computed over
  `values` would subscribe every reader of `valid` to every keystroke in every member.
- `uniqueBy` compares values as typed. A server that folds case first may still refuse a pair
  the client passed, and the server stays the authority.
- A client-side rule about one row of a set would reopen this. `applyErrors` can place its
  code, but nothing runs the rule again while the user types in another row.
