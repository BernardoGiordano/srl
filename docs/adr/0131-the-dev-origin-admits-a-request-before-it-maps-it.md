# ADR-0131: The dev origin admits a request before it maps it

- Status: accepted
- Date: 2026-10-07
- Affects: `cli/origin/index.mjs`, `cli/origin/types.d.ts`, `cli/dev/serve.mjs`, `cli/dev/updates.mjs`, `cli/diagnostics/index.mjs`, `cli/testing/web-test-runner.mjs`, `cli/testing/runner-sockets.mjs`, `editors/vscode/package.json`, `SECURITY.md`

## Context

Which file a URL names is half the question. The other half is whether the request was addressed to this server. These attacks start in the developer's own browser, network or checkout.

- A page on any site can post a `text/plain` body to `/__updates/diagnostics`, which needs no preflight. Printed raw, its message drives the terminal. OSC 52 writes the clipboard, OSC 0 sets the window title, and a newline forges a `FAIL` line.
- A page that rebinds its own hostname to 127.0.0.1 reads every file served and the update stream. `--proxy` rewrites Host to the upstream's, so a backend that checks Host itself answers that page too.
- A server bound to every interface answers the whole network. `@web/test-runner` binds every interface even when its `hostname` is `localhost`, and it serves the repository root with `.git/` in it.
- A symlink can lead static serving out of its mount, and a dotfile such as `.env` holds credentials.
- File names and request URLs reach the terminal through the update log.
- A cloned repository's `.vscode/settings.json` can set any `machine-overridable` setting. If `srl.nodePath` were one, the repository would choose the executable the extension runs.

Five alternatives lost.

- Admission in each adapter would give every server on `cli/origin/` its own Host check, and copies drift.
- Admitting loopback names only would refuse a phone that reaches `srl serve --host 0.0.0.0` at an IP address. Rebinding needs a hostname the attacker controls, so a browser sends an IP literal as Host only when the page's own origin is that address.
- A same-origin rule for every write would break the proxy. It forwards cross-site POSTs a backend also receives in production, such as an identity provider's `form_post` callback. The backend sees `Origin` untouched and decides. The rule covers the endpoint the dev server owns.
- Stripping control characters hides that something tried to drive the terminal. A visible escape tells the developer.
- Refusing every symlink breaks a workspace, which links `node_modules/@srljs/core` to the package source, and pnpm, which links every package. Comparing real paths keeps a link that stays inside its mount.

## Decision

`createOrigin` admits each request before any route or mount sees it.

- Host must name `localhost`, a `*.localhost` name, an IP literal, or a hostname in `allowedHosts`. Any other Host, or one that isn't a plain host and port, is 403.
- A path with a dot segment is 403, except `/.well-known/`.
- A file that exists must stay inside its mount once symlinks are resolved. The check runs on the file finally served, after the directory index and the history fallback are chosen. The fallback's mount is the deepest one whose directory holds it, and a fallback no mount holds is 403.

`cli/origin/` also exports `sameOrigin(request)`. It trusts `Sec-Fetch-Site`, then `Origin`, and passes a request carrying neither, since a tool that sends one can already reach a loopback port.

`srl serve` binds 127.0.0.1. `--host` binds another address, and the banner warns that the network can reach it. `--allowed-host` adds a hostname and repeats.

`/__updates/diagnostics` reads a body only from a same-origin request whose type is `application/json`. That type forces a preflight the server never answers.

`printable()` in `cli/diagnostics/` writes C0, DEL, C1, the bidi controls and the line separators as visible escapes such as `\x1b`. `formatLine` applies it to every part, newline included, so it prints one line. `formatText` keeps a message's newlines and tabs. The update log and the proxy's error lines go through it too.

The test-runner preset's first middleware answers only a loopback peer, admits Host with `admitsHost`, and 404s a dot segment. A WebSocket upgrade bypasses that middleware, so `cli/testing/runner-sockets.mjs` guards the handshake.

- It applies the same peer and Host rules, and the browser's `Origin` must match the connection's scheme, Host and port. A missing, opaque or foreign origin is refused, and neither forwarded headers nor fetch metadata can stand in for it.
- It checks message types, live session ids and required fields before the upstream parser sees a message. Result data can't replace a session's identity or lifecycle fields.
- An invalid message closes its socket and leaves the runner up. Rejections and the runner's error log go through `printable()`.
- The guard reaches into the upstream dispatcher, which exposes no listener list and no rejection capture. It refuses to start when that structure changes.

`srl.nodePath` takes `machine` scope, so only user settings set it. The extension declares `untrustedWorkspaces: { supported: false }`.

## Consequences

- A hostname from `/etc/hosts` or a tunnel needs `--allowed-host`.
- Opening `srl serve` to a phone needs `--host 0.0.0.0`. SECURITY.md keeps a server bound to an untrusted network out of scope.
- A page failure whose message spans lines prints `\x0a` between them.
- `formatText` can still start a new line from a project string with a newline in it, though it can't send an escape sequence.
- A test-runner update that changes its dispatcher needs an adapter update before the preset can start.
- MCP answers carry project text to the agent. The editor guide says so, and nothing filters it.
- A page on another origin can still send a GET to the dev server, but without CORS headers it can't read the answer.
