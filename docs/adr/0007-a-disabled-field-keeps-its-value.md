# ADR-0007: A form's values are what its controls hold

- Status: accepted
- Date: 2026-08-12
- Affects: `source/lib/core/forms/field.js`, `source/lib/core/forms/group.js`, application services

## Context

Two conversions look natural inside a form, and both lose data without an error.

Angular drops a disabled control's value out of `group.value`. A form that disables a field
for a read-only user then sends a partial `PUT`, and the server writes the column back to
nothing. The screen looks correct while it happens.

A DOM control gives back a string, and a form could convert it on every keystroke.
`Number('')` is `0`, so a field left empty and a field set to zero become the same value
before any validator sees them. For a revenue field that is the difference between "unknown"
and "spent nothing".

## Decision

- A field's value is whatever its control holds. That is usually a string, a `string[]` for
  a multi-select or a boolean for a checkbox. The type follows the initial value, and the
  validators are typed against it.
- A disabled field runs no validator, reports valid and shows no error, because a rule the
  user can't reach must not refuse a submit.
- A disabled field's value stays in `group.values`. `dirty` still counts it, because it will
  be sent and an unsaved-changes guard must not forget it.
- The function that builds the request converts types and omits what the payload must omit.

## Consequences

- `setDisabled()` works as a mode switch, so one set of fields serves reading and editing. A
  form switched off while a save is in flight keeps everything it will send.
- An empty field stays distinct from a zero, so `required` and a range validator work on the
  same field.
- Every screen that sends numbers writes a conversion line for each request.
- Somebody who expects `values` to skip disabled controls is surprised once. The alternative
  fails silently on every request.
