# ADR-0149: One forwarding rule for the dev server and the prerender

- Status: accepted
- Date: 2026-12-13
- Affects: `cli/origin/forwarding.mjs`, `cli/dev/serve.mjs`, `cli/server/host.mjs`, `cli/server/page.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/render-record.mjs`, `cli/delivery/build.mjs`, `cli/bin/srl.mjs`

## Context

An application that reads `/api` on its own origin develops behind `srl serve --proxy`
(ADR-0075) and deploys behind nginx. The prerender (ADR-0148) serves the artifact
through `cli/origin` and had no way to forward. A page's read got the fallback's HTML or
a 404, so a route whose resolvers read an API failed its navigation.

The forwarding code lived inside `cli/dev/serve.mjs`, the one adapter that needed it.
A page also writes during a visit. santella.dev's shell posts `/visits` a second after
each tab opens.

Five alternatives lost.

- **A `proxy` option on the origin.** ADR-0075 keeps the origin's interface free of any
  one caller's deployment, and a second caller doesn't change that.
- **A second copy of the forwarding in the prerender.** The two copies would drift on
  prefix matching, Host rewriting and the 502, which is what ADR-0075 ended for the
  static rules.
- **Fixture responses checked into the application.** The document would show the
  fixture, and every new endpoint would need a new fixture.
- **Forward every method.** Every build would count a visit per route, and a write from
  a build would change the upstream's data.
- **Fail the build on a write.** A visit counter is a write the page already tolerates
  losing, so failing would make every application detect the prerender.

## Decision

`cli/origin/forwarding.mjs` owns the forwarding rule. An origin enters it through a `route`
of its own, and code without a socket through `forwardRead`.

- `parseUpstream` reads `<prefix>=<origin>`, and `upstreamFor` matches a prefix on a
  segment boundary. `forwarding(upstreams, options)` returns an origin `route` hook, an
  `upgrade` listener and a `close`.
- The rule keeps ADR-0075's behaviour. The prefix stays in the path, status and headers
  come back untouched, only Host is rewritten, and a dead upstream is a 502.
- Either side that stops midway ends the other, so a cut answer never looks whole. The
  headers go out before the body, so an event stream opens before its first event.
- Each request has a connection of its own. An upstream may close an idle one just as a
  request is written to it, and a write lost that way can't be sent again.
- `srl serve --proxy` and the host of a built artifact forward every method and upgrades
  (ADR-0134, ADR-0164).
- `srl build --proxy` takes the same value, repeatable, and needs `--prerender`.
  `prerenderStage(routes, { upstreams })` receives the list.
- The prerender's forwarding is read-only. Any method but GET and HEAD, and any upgrade,
  gets a 405, and the upstream never sees it.
- `forwardRead(upstreams, request)` gives a page rendered in Node the answers that a read-only
  `route` gives a page in Chrome. The prefix, the 405, the 502 and the line in the log are the
  same values. An upstream's redirect and its `Set-Cookie` come back untouched, and the page's
  own `fetch` follows the one and keeps the other, as a browser does (ADR-0166).
- The render record asks its reads through the same function that `forwardRead` sends them
  with (ADR-0155).
- Such a read shares the connections Node keeps open. It can be lost on one that the upstream
  is closing, and then reads as an upstream that didn't answer.
- A `route` hook given to `prerenderStage` runs before the upstreams.
- A route under a forwarded prefix fails the build, because the page never loads there.
- A failed route names each upstream that didn't answer.

## Consequences

- One set of flags serves development and the build.
- The upstream at build time is the deployer's choice. A local API gives local data. A
  public API gives what visitors see, as of the build.
- Chrome still resolves only the origin's host. The build process reaches the upstream.
- A prerender starts with no cookie, so every page renders as a signed-out visitor.
- A page whose navigation needs a write fails its navigation.
- Reopen this if a page needs a write to render, or if an application needs a prefix
  rewritten, which nginx would then have to repeat.
