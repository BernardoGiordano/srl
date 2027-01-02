# ADR-0016: A remote reaches the shell only through its host context

- Status: accepted
- Date: 2026-08-12
- Affects: `source/lib/core/remotes/mfe.js`, `source/lib/host/remote-host.js`

## Context

A remote is a separately released static folder mounted under the shell's origin. It needs an authorized `fetch`, permission checks, navigation and translation.

Three designs lost.

- The remote imports `@auth/session.js`, which the import map already resolves. That makes the shell's whole module graph a public API. It only works for remotes built on the same stack, and it hands the remote the session with no way to limit or revoke it.
- Each remote gets a token of its own. That multiplies refresh logic and leak points, and it can't work under `bff`, where JavaScript never sees a token.
- The shell publishes a global object. Every script could read it, all of them would hold the same authority, and nothing could revoke it.

## Decision

A remote reaches the shell through `mount(host)` and nothing else. The host context is a capability object for one remote. It is bounded by that remote's declared `grants` and revoked when the remote's root unmounts. `host.auth.fetch` performs an authorized request, so no token crosses the boundary.

The contract is `rootTag`, a `mount(host)` that returns one root element per mount, and the `contract` version the remote targets. The shell knows a remote's mount path and root tag and nothing about its internals. A remote shares the shell's stack and never its state.

Grants are least privilege between trusted teams. They guard against mistakes and scope creep, and they give an audit point. They are no sandbox. A remote runs in the shell's realm on the shell's origin, so hostile code can reach `document` and patch `fetch`. Calling grants isolation would be a false security claim, and the documentation must not make it.

## Consequences

- `core/remotes/mfe.js` imports no auth. The adapter that builds a context lives in `host/`, which keeps the dependency rule intact.
- Leaving a route revokes the context, so a stale reference gets a refusal instead of a live credential.
- Anything a remote needs must be in the contract. Changing the contract bumps its version, and `tools/test/frozen-interface.test.mjs` checks it.
- A remote that must run untrusted code belongs in a cross-origin iframe with `postMessage`. That gives up the shared DOM, design system, router and element definitions.
- The API allowlist is defense in depth. The server can't tell which remote made a call, because every remote presents the same session. Enforcing grants there means exchanging the shell's token for a per-remote, audience-restricted one (RFC 8693) at a backend, and that change stays inside `remote-host.js`.
