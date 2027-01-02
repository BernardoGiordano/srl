# ADR-0130: The session decides audience, renewal and cadence

- Status: accepted
- Date: 2026-10-06
- Affects: `source/lib/auth/session.js`, `source/lib/auth/session-policy.js`, `source/lib/auth/types.d.ts`, `source/lib/host/remote-host.js`, `example/src/auth/`

## Context

A store authorizes whatever request it is handed, so somebody else has to decide which origins
may receive a credential. These facts make the decision, and the ones about renewal and timing,
a security matter.

- Fetch follows redirects. A 307 can forward custom credential headers and the request body to
  an origin outside the audience. A store can rebuild the request, so refusing redirects before
  authorization does not constrain the request that reaches Fetch.
- A refresh cookie survives a logout whose revocation call failed. A 401 that refreshed without
  a live session would spend it, sign the user back in and retry the request.
- A lifetime of 60 seconds or less, a client clock ahead of the server's, and an expiry past
  `2^31 - 1` ms (about 24.8 days) each put a naive refresh timer at zero delay, where it loops.
- A `BroadcastChannel` reaches every page on the origin, so another application, or another
  session in the same page, hears a logout that isn't its own.

Four alternatives lost.

- Stores are application code, copied and adapted. An audience check in each of them is one
  check in several copies that drift, and the session already holds every request.
- Refusing a request outside the audience would break the public calls an application routes
  through `fetch()`. A request sent without credentials leaks nothing.
- A fixed floor between refreshes alone still renews a 30-second token every few seconds, and
  it loops forever at the floor on a skewed clock.
- A channel name derived from the page identifies nothing. Routes change the URL, and `<base>`
  is optional.

## Decision

`AuthSession` takes options beside its store.

- `audience` lists the origins a request may carry credentials to, and defaults to the page's
  own. Each entry must be an origin. `authorize()` returns any other request unchanged, and
  that request's 401 renews nothing.
- `name` names the cross-tab channel `srl-auth:<name>`, and defaults to `default`. Applications
  that share an origin pass distinct names. A session ignores broadcasts from its own document.

`AuthSession.fetch()` sends a request admitted to the audience with `redirect: 'error'`. It sets
that on the final request, after the store authorized it, on both the first send and the retry.
Every redirect is refused, including one within the audience. A request outside the audience
keeps its redirect behavior, because the session attached no credentials to it.

`refresh()` renews only a live session. With none, it resolves null without asking the store.
Restoring a session is `init()`'s job.

The timer refreshes a minute before expiry, or halfway through a lifetime shorter than two
minutes. When an answer arrives with its next refresh due within 5 seconds, the refresh bought
no time. The first such answer is honoured, and each one after it waits on the transient-failure
backoff of 1, 5, 15 and 60 seconds. A wait past the timer's range re-arms at the limit.
`requireInstant()` refuses an expiry no `Date` can hold.

The sample stores reject a logout the server did not confirm. Local state clears first, and the
DPoP store rotates its key either way. Revoking a remote's host context aborts its requests and
body reads.

## Consequences

- An API on another origin needs its origin in `audience`. Until then its requests go out
  without credentials and come back 401.
- An admitted API endpoint that redirects causes a Fetch `TypeError`. Callers use its final URL,
  so that audience admission precedes authorization.
- `logout()` rejects when revocation fails. The session is still cleared locally, and the
  application decides what to tell the user.
- A session whose clock disagrees with the server's refreshes once a minute. Its transient
  refresh failure still ends the session at once, because the client reads the expiry as past.
- A skew estimate from the token response would let the timer correct for a wrong clock instead
  of backing off.
