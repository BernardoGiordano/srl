# ADR-0029: The modal is a native `<dialog>` that asks before it closes

- Status: accepted
- Date: 2026-08-12
- Affects: `source/components/overlays/ui-dialog.js`

## Context

The usual custom overlay is a `role="dialog"` div with a backdrop node, a focus trap, a
scroll lock and a stacking-context fight. `<dialog>` already implements all of it.

- `showModal()` promotes the element to the top layer, so no ancestor's `overflow`,
  transform or stacking context can clip it.
- It makes the rest of the document inert, so Tab can't leave the panel and a screen reader
  can't walk into the page behind.
- It renders a `::backdrop`, which can blur the page without a second full-screen node.
- It returns focus to whatever had it when the dialog closes.

A native dialog also closes itself on Escape. A screen that binds `open` to its own state
would find out afterwards, and that screen is the one that knows whether closing is allowed.
Leaving a half-filled form has no safe default, so picking one on Escape is wrong half the
time.

## Decision

`ui-dialog` is a native `<dialog>` shown with `showModal()`. It carries no `aria-modal`,
because a dialog shown that way matches `:modal` and is announced as modal already. The
attribute is the version of that claim which can be wrong.

Escape and a backdrop click ask to close. `cancel` is always prevented. The element lowers its
own `open` and emits `close`, and the consumer decides what that means. A screen that binds
nothing gets ordinary closing.

`mandatory` refuses even to ask, so the consumer's own buttons are the only way out. It is off
by default, because WAI-ARIA asks for Escape everywhere else.

## Consequences

- Top-layer behaviour, inertness and focus return are the browser's, so they hold in print, in
  `inert` subtrees and in forced-colors mode.
- A screen that binds `[.open]` stays the single source of truth.
- A consumer that binds `[.open]` and ignores `close` gets a dialog that reopens on the next
  render. That failure is visible at once. A form abandoned because Escape was pressed is not.
