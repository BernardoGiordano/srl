# ADR-0075: One application origin, with every server as an adapter

- Status: accepted
- Date: 2026-08-31
- Affects: `cli/origin/`, `cli/dev/serve.mjs`, `cli/delivery/prerender.mjs`, `cli/server/host.mjs`, `cli/testing/web-test-runner.mjs`, `cli/test/support/artifact-origin.mjs`, `tools/benchmark/origin.mjs`, `example/server/static.mjs`

## Context

Every server of an srl application answers the same questions. Which mount claims a URL? May the path leave the mount? What does a directory return? When does a missing path fall back to `index.html`? What is the `Content-Type`? The dev server, the host of a built artifact, the prerender, the benchmark, the test origins and the example's server all need the answers.

Answers written once per server drift. The traversal guard is a security rule, and it has to be tested once for all of them. An adopter also needs an origin to run browser tests against.

## Decision

`cli/origin/index.mjs` owns the rules and is published. An adapter states only what makes it different.

- `route` handles the adapter's own endpoints, before static files.
- `transform` supplies a body to send instead of the file.
- `headers` adds response headers.
- `fallback` names the document a navigation gets when no file matches, or is a function that answers the navigation.
- `allowedHosts` names the hostnames it answers beyond the loopback names and IP addresses (ADR-0131).
- `revision` goes into each `ETag`, so two deploys whose files share a size and a time stay apart.

The origin enforces these shared rules.

- The history fallback applies only to a navigation. A path whose extension is a file type the origin serves is never one, so a missing `.js` stays a 404. `Accept` names `text/html`, or accepts anything on a request no browser marked with `Sec-Fetch-Mode`, which is how a link preview asks. A page's own `fetch` of a missing endpoint stays a 404.
- No cache may keep a refusal.
- A request target is a path, even one that starts with `//`. A URL parser would read `//host/x` as a host and `/x`, and another file would answer. A target that is a whole URL gives its path, and any other target gets a 400.
- A path that leaves its mount, or names a dotfile, gets a 403. A bad percent escape or an embedded NUL names no file, so a navigation gets the fallback and anything else a 400.
- A file carries a weak `ETag` built from its size and mtime, and a matching `If-None-Match` gets a 304.
- A file is sent from one open handle, which also states its size, so a file replaced meanwhile can't give a wrong length. A browser that hangs up closes the file.

The origin has no `proxy` option, because one would put each caller's deployment in every caller's interface. An adapter that forwards enters the rule in `cli/origin/forwarding.mjs` through its own `route` (ADR-0149). A `route` runs before the method check and the fallback, so `POST /api/session` reaches the backend, and a missing endpoint gets the backend's own 404. An application whose session is a backend cookie develops on one origin, the same way it deploys.

## Consequences

- Each server keeps only what makes it different, such as proxying, gzip, a cache policy or a tampered byte for a test.
- `cli/test/origin.test.mjs` tests the shared rules without a browser.
- Development servers send `no-cache`, so a reload revalidates and doesn't download everything again.
- An edit that changes neither size nor mtime is missed until the file is touched.
