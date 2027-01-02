# ADR-0028: `ui-field` wires the control the caller projects

- Status: accepted
- Date: 2026-08-12
- Affects: `source/components/inputs/ui-field.js`, `source/components/inputs/form-control.js`

## Context

A field wrapper can render the control itself, configured through properties, or accept the
control as projected content.

Rendering it takes a property for every attribute an input has, such as `type`,
`autocomplete`, `min`, `step` and `inputmode`. The list still misses one the day somebody
needs it, and the caller learns new names for something they can already write in HTML.

A native `<input>`, `<textarea>` or `<select>` already offers what the wrapper needs. A custom
element such as `ui-combobox` does not. Its value is no string, its focusable node is
generated inside it, and its change event has a name of its own.

Two ways to make such an element fit lost. A base class would decide the inheritance of
elements that already extend `SignalElement`, in exchange for seven members. A mixin would
work, and it would put the contract somewhere harder to read than a list of seven names.

## Decision

The caller projects the control and `ui-field` wires it. Tailwind reaches the control,
because everything here is light DOM.

- A native control needs nothing.
- Any other element joins by having the seven members of `FormControl`. `isFormControl` checks
  for all of them and is the whole runtime check.
- The wiring members are methods, because the element usually forwards them to a node it
  renders. `setDisabled` belongs to the element, because only the element knows which of its
  rendered nodes to switch off.
- The wiring is an `effect` and two listeners, because `ui-field` did not render the control.
  It is idempotent and runs again after every update, since a control behind an `*if` comes
  back as a different element.
- `ui-field` has no disabled attribute. The `FormField` holds that state (ADR-0007), and a
  second copy would have to be kept in step.

## Consequences

- The screen writes the control and the label. The ARIA wiring, the error paragraph and the
  disabled state come with them.
- An application's own element becomes a form field without changing its inheritance.
- `@implements` is the only compile-time check on the contract. An element that misses a
  member is not recognised as a control, so `ui-field` leaves it unwired.
