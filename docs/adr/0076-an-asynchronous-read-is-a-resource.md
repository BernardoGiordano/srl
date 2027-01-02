# ADR-0076: An asynchronous read is a resource, and the latest call wins

- Status: accepted
- Date: 2026-08-27
- Affects: `source/lib/core/foundation/resource.js`, `example/src/pages/`, `example/src/state/order-records.js`

## Context

A screen that reads from a server needs an abort, a staleness check, a failure flag and a release when it leaves. Written by hand in each screen, those rules drift.

An auto-tracking resource, like Angular's `resource()`, re-runs whenever a signal it reads changes. That fits badly here. `ui-table` emits one `query-change` that carries page, size, sort and filters together, and a tracking resource would fire four requests and abort three. Tracking is also invisible, so a loader that reads one more signal quietly gains a trigger.

A query cache, with keys, deduplication and stale-while-revalidate, is a store, and a store is an application's decision. A keyed resource in core would fix a key, an invalidation rule and a lifetime that only one domain has proven.

Route-scoped injection could give a layout and its tab one value. It would change the injector and the router for a lifetime the application can already state. A props channel from a layout to its child would make route mounting carry application data, and it would leave any other reader without an owner.

## Decision

`resource(load, { initial, lifetime })` returns `{ value, pending, failed, reload }`.

- The latest call wins. `reload()` aborts the request in flight and drops any response that arrives for an aborted request.
- `initial` is required, so a template never handles `undefined`. `pending` starts `true`.
- The loader runs untracked, so signals it reads don't become dependencies of the effect that called `reload()`.
- `lifetime` may be a function. In a component it is `() => this.lifetime`, which picks up a fresh controller after the element moves in the DOM.
- The abort listener on the owner's lifetime goes away when a request is superseded and when it settles. A long-lived owner would otherwise collect one listener per request.
- `reload()` resolves with the value, or with `undefined` when the request was superseded, aborted or failed.

An application that needs one settled record in several places builds a store over `resource()`. The example's `OrderRecords` keeps one resource per order id while a reader is mounted. A status write refreshes it once for every reader, and the last reader's release deletes it.

## Consequences

- `pending` means a request is in flight, so a retry shows the loading state over rows still on screen.
- A failed reload keeps the previous value. A screen that must hide stale data does so itself.
- The collection's own asynchronous paths, such as `ui-dynamic-filter`'s parallel rule loads, aren't single values and don't use this.
- A second application domain that repeats the whole `OrderRecords` interface would justify a keyed module beneath both. A service that must live exactly as long as a route section would reopen route-scoped injection.
