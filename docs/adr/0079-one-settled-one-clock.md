# ADR-0079: One `settled`, one clock

- Status: accepted
- Date: 2026-08-27
- Affects: `source/lib/core/elements/settled.js`, `source/lib/core/foundation/clock.js`, `source/lib/test/harness.js`, `source/lib/core/navigation/router.js`

## Context

The router and every component suite need to know when a render is finished. Each private answer is a guess, and a wrong guess is a flaky test on a slow machine.

A component that debounces with `setTimeout` leaves its tests to sleep past the timer. A sleep only asserts that nothing happened within N ms, which proves little on a loaded machine.

## Decision

- `@core/elements/settled.js` owns render completion. `whenRendered` waits for one element. `settled` walks the subtree until a pass finds nothing new, because a routed chain reveals its levels one at a time. The router and the test harness import both from here.
- `@core/foundation/clock.js` owns scheduled work. `schedule` returns a cancel function, and `configureClock({ clock })` swaps the implementation.
- `createManualClock()` offers `flush()` and `pending`. It has no `advance(ms)`, because a test that knows a debounce length is coupled to it.

## Consequences

- A suite for a component that schedules through the clock asserts on `clock.pending` and never sleeps.
- Both seams are public, so an adopter's suites use them too.
- Two modules time their own delays with `setTimeout`, and nothing stops a third. `auth/session.js` does it because its refresh schedule depends on the current time. The asynchronous check in `core/forms/field.js` does it too, so its suite waits out a short debounce.
- A component that needs to read the current time would add `now()` to the clock.
