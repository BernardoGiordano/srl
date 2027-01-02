# ADR-0013: One HTTP client with an injected transport

- Status: accepted
- Date: 2026-09-09
- Affects: `source/lib/core/http/client.js`, `source/lib/auth/session-fetch.js`

## Context

Every application needs the same JSON client, and two hand-written copies drift in the methods they offer and in how they read a 422. The client belongs in `@core/http`. The authorized request path lives in `@auth/session.js`, and `core/` may not import `auth/`.

A layout and the tab inside it often read the same record on the same navigation, and each sends its own request.

## Decision

`@core/http/client.js` owns the client and takes the transport as a parameter. `@auth/session-fetch.js` binds it to the session. Tests, public APIs and remotes (through `host.auth.fetch`) pass their own transport.

`ApiClient.get` joins a request already in flight for the same URL.

- The shared entry lives from send to settle and stores nothing afterwards, so the client is no cache.
- Each caller gets its own copy of the body, and each caller's `signal` cancels only that caller. The request aborts when the last caller leaves.
- Only `get` is shared, because two identical POSTs are two intentions.

## Consequences

- One error type carries the status and the server's code, so a screen can tell "forbidden" from "broken" and put a 422 under the right input.
- Sharing a settled record across screens is an application's store (ADR-0076). It does not belong in the client.
