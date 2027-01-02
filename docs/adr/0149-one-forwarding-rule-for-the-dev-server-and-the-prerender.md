# ADR-0149: One forwarding rule for the dev server and the prerender

- Status: accepted
- Date: 2026-12-13
- Affects: `cli/origin/forwarding.mjs`, `cli/dev/serve.mjs`, `cli/server/host.mjs`, `cli/server/page.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/render-record.mjs`, `cli/delivery/build.mjs`, `cli/bin/srl.mjs`

## Context

An application that reads `/api` on its own origin develops behind `srl serve --proxy`
(ADR-0075). A prerender needs the same reads, or a route whose resolvers read an API fails
its navigation. A page may also write during a visit, such as to count it.

Five alternatives lost.

- A `proxy` option on the origin would put each caller's deployment in every caller's
  interface, which ADR-0075 refuses.
- A second copy of the forwarding in the prerender would drift on prefix matching, `Host`
  rewriting and the 502.
- Fixture responses checked into the application would end up in the document, and every new
  endpoint would need a new one.
- A prerender that forwards every method would count a visit for each route at every build,
  and change the upstream's data.
- A build that fails on a write would make every application detect the prerender. A page
  already tolerates losing a visit counter.

## Decision

`cli/origin/forwarding.mjs` owns the forwarding rule. An origin enters it through a `route`
of its own, and code without a socket through `forwardRead`.

- `parseUpstream` reads `<prefix>=<origin>`, and `upstreamFor` matches a prefix on a segment
  boundary. `forwarding(upstreams, options)` returns an origin `route` hook, an `upgrade`
  listener and a `close`.
- The prefix stays in the path, status and headers come back untouched, only `Host` is
  rewritten, and a dead upstream is a 502.
- Either side that stops midway ends the other, so a cut answer never looks whole. The
  headers go out before the body, so an event stream opens before its first event.
- Each forwarded request has a connection of its own. An upstream may close an idle one just
  as a request is written to it, and a write lost that way can't be sent again.
- `srl serve --proxy` and the host of a built artifact forward every method and upgrades
  (ADR-0134, ADR-0164).
- A prerender only reads. Any method but GET and HEAD, and any upgrade, gets a 405, and the
  upstream never sees it. `srl build --proxy` takes the same value, repeatable.
- `forwardRead(upstreams, request)` gives a page rendered in Node the answers that the
  read-only `route` gives a page in Chrome. An upstream's redirect and its `Set-Cookie` come
  back untouched, and the page's own `fetch` handles both (ADR-0166).
- The render record asks its reads through the function that `forwardRead` sends them with
  (ADR-0155). These reads share the connections Node keeps open. One that is lost on a
  closing connection reads as an upstream that didn't answer.
- A `route` hook given to `prerenderStage` runs before the upstreams.
- A route under a forwarded prefix fails the build, because the page never loads there.
- A failed route names each upstream that didn't answer.

## Consequences

- One set of flags serves development and the build.
- The upstream at build time is the deployer's choice. A local API gives local data, and a
  public one gives what visitors see as of the build.
- Chrome resolves only the page's own host. The build process reaches the upstream.
- A prerender starts with no cookie, so every page renders as a signed-out visitor.
- A page whose navigation needs a write fails its navigation.
- Reopen this if a page needs a write to render, or if an application needs a prefix
  rewritten, which nginx would then have to repeat.
