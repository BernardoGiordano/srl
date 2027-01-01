# ADR-0075: One application origin, with every server as an adapter

- Status: accepted
- Date: 2026-08-31
- Affects: `cli/origin/`, `cli/dev/serve.mjs`, `cli/delivery/prerender.mjs`, `cli/server/host.mjs`, `cli/test/support/artifact-origin.mjs`, `tools/benchmark/origin.mjs`, `example/server/static.mjs`, `web-test-runner.config.mjs`

## Context

Five servers in this repository serve an srl application: the dev server, the benchmark origin, the artifact test origin, the test runner's rewrite and the example's static server. Each once answered the same questions on its own. Which mount claims a URL? May the path leave the mount? What does a directory return? When does a missing path fall back to `index.html`? What is the `Content-Type`?

The answers drifted. The history fallback disagreed three ways, and the traversal guard, the toolchain's one security rule, had no test. An adopter also had no origin to run browser tests against.

## Decision

`cli/origin/index.mjs` owns the rules and is published. An adapter supplies up to four options.

- `route` handles the adapter's own endpoints, before static files.
- `transform` supplies a body to send instead of the file.
- `headers` adds response headers.
- `fallback` names the document a navigation gets when no file matches, or is a function that answers the navigation.

The origin enforces these shared rules.

- The history fallback applies only to a navigation. A path whose extension is a file type the origin serves is never one, so a missing `.js` stays a 404. `Accept` names `text/html`, or accepts anything on a request no browser marked with `Sec-Fetch-Mode`, which is how a link preview asks. A page's own `fetch` of a missing endpoint stays a 404.
- No cache may keep a refusal.
- A request target is a path, even one that starts with `//`. A URL parser would read `//host/x` as a host and `/x`, and another file would answer. A target that is a whole URL gives its path, and any other target gets a 400.
- A path that leaves its mount, or names a dotfile, gets a 403. A bad percent escape or an embedded NUL names no file, so a navigation gets the fallback and anything else a 400.
- A file carries a weak `ETag` built from its size and mtime, and a matching `If-None-Match` gets a 304.
- A file is sent from one open handle, which also states its size, so a file replaced meanwhile can't give a wrong length. A browser that hangs up closes the file.

The origin has no `proxy` option. `srl serve --proxy <prefix>=<origin>` enters the forwarding rule in `cli/origin/forwarding.mjs` through the dev server's own `route`, and the prerender and the host of a built artifact enter it the same way (ADR-0149, ADR-0164). The rule forwards the request and passes status and headers back unchanged, rewriting only `Host`. The prefix isn't stripped and matches whole path segments, so `/api` never matches `/apiary`. The proxy runs before the method check and the fallback, so `POST /api/session` reaches the backend and a missing endpoint 404s from the backend. An application whose session is a backend cookie develops on one origin, the same way it deploys.

## Consequences

- Each server keeps only what makes it different, such as proxying, gzip, a cache policy or a tampered byte for a test.
- `cli/test/origin.test.mjs` tests the shared rules without a browser.
- Development servers send `no-cache`, so a reload revalidates instead of downloading everything again.
- An edit that changes neither size nor mtime is missed until the file is touched.
