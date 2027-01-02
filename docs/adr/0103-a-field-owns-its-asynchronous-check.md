# ADR-0103: A field owns its asynchronous check

- Status: accepted
- Date: 2026-09-09
- Affects: `source/lib/core/forms/field.js`, `source/lib/core/forms/settled.js`, `source/lib/core/forms/group.js`, `source/lib/core/forms/array.js`, `source/lib/core/forms/types.d.ts`, `source/components/inputs/ui-field.js`, `source/lib/test/forms/async-validation.test.js`, `example/src/pages/sales/customer-detail-page.js`, `example/src/services/sales-service.js`, `example/server/api.mjs`, `example/test/customer-form.test.js`

## Context

Only a server knows whether an address is already registered. A 422 says so at submit time,
which is late. Asking while the user types needs a debounce, a supersession, a memory of the
value already answered for, and a lifetime. Every screen would write those four again.

Six alternatives lost.

- An asynchronous `markSubmitted()` would change every call site, and most forms have no
  asynchronous rule.
- If a pending field counted as valid, a submit fired during a check would send a value nobody
  has verified, and nothing would report it.
- If the validator debounced itself, every check an application writes would repeat the timer
  and the abort wiring.
- `resource()` (ADR-0076) runs on demand and holds a value. A check runs because a value
  changed and holds a code.
- A field whose owner ended could stay pending until its validator settles. A validator may
  ignore its abort signal and never settle, and `whenSettled()` would then hold a submit
  handler for the life of the page.
- A field whose owner ended could report itself invalid. Only an edit clears that state, and
  nobody edits a field whose screen has gone.

## Decision

`field(initial, validators, { async, debounce, lifetime })` takes asynchronous validators of
the shape `(value, signal) => Promise<string>`. The library ships none, because each needs an
application's own endpoint.

- A check waits for 300 ms of quiet by default. The next keystroke aborts it, and a superseded
  answer is dropped. The last answered value is remembered, so an unchanged value asks nothing.
- A check runs only once every synchronous rule passes. The server's code comes first, then the
  synchronous rules, then the asynchronous one.
- The initial value and a value set by `reset` are never checked. They came from the server, and
  a saved customer's own address must not report as taken.
- A rejected check reports no code. It found nothing wrong, and the write decides.
- A pending node is not valid. `pending` is true through the debounce window too, and false while
  the field is disabled.
- `markSubmitted()` stays synchronous. A submit awaits `form.whenSettled()` first.
- An owner that ends also ends the check, whatever the validator does. The owner is bound from
  the keystroke, so its end counts during the debounce as well. The field stops pending, drops a
  late answer and records none, and `whenSettled()` resolves.
- The lifetime is read for each check, because an element gets a new one after it is attached
  again.

## Consequences

- A write through `field.value.value` schedules no check and keeps the server error. Call
  `setValue`, as `ui-field` does.
- A container that switches its members off does not cancel a check in flight. The field
  ignores the answer.
- A screen decides what to do after it awaited `whenSettled()`, since it may have left in the
  meantime.
- An asynchronous rule over a set of values would reopen this, because container validators are
  synchronous. So would an owner that goes away and comes back while the same check runs.
