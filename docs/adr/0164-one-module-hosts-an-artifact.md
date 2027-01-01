# ADR-0164: One module hosts an artifact

- Status: accepted
- Date: 2027-01-01
- Affects: `cli/server/host.mjs`, `cli/server/preview.mjs`, `cli/origin/index.mjs`, `cli/origin/forwarding.mjs`, `cli/delivery/verify-http.mjs`, `cli/test/support/artifact-origin.mjs`, `tools/benchmark/origin.mjs`

## Context

The artifact's report says how long each file may be cached, which policy every document
carries and which document answers a URL no file has. Nothing served an artifact by it. The
test origin and the benchmark origin each had a cache rule of their own, and the guide left
the headers to the reader.

`createRenderer` answers a navigation and nothing else. The guide's Node server needed
another host in front for the files, the headers and the API. An early version of it ended on
one `TRACE` request, and answered `/` with the empty fallback, because a file server finds
`index.html` there.

Seven alternatives lost.

- **A host that takes a `Request` and returns a `Response`,** as `renderer.respond` does.
  Node hands a server an `IncomingMessage`. Every caller would convert both ways, and a
  `Request` refuses a `TRACE`, drops an upgrade and hides a visitor who leaves.
- **A handler for a server the application owns.** The caller would repeat the error answer,
  the upgrade listener and the order of a shutdown. An API in the same process can listen on
  a port of its own and be an upstream.
- **A second file server inside the host.** It would hold another copy of the traversal
  check, the symlink rule and `Host` admission (ADR-0075, ADR-0131).
- **The public origin from the `Host` header.** A client writes that header, and a proxy that
  ends TLS hides the scheme. A page would read, and could print, whatever a client sent.
- **Leave the API to a proxy in front.** A session cookie needs the API on the page's origin,
  so every small deployment would need nginx for one rule. The rule already exists in
  `forwarding.mjs`.
- **Compress in the host.** Production needs TLS, the host speaks HTTP/1.1 without it, and
  the proxy that ends TLS compresses too.
- **Find the kind of host by asking,** for `verify-http`. A static host whose rewrite is wrong
  also answers an unknown path with a page, and would then pass.

## Decision

`serveArtifact(options)` in `cli/server/host.mjs` serves a built artifact. Every response
follows from the report.

| The request | The answer |
|---|---|
| A file | Its bytes, with the `Cache-Control` of its class in the report. A document also carries `security.csp`. |
| A route with a document on disk | That document, whoever wrote it last |
| Any other navigation | The fallback, or with `render` a page rendered for the request |
| `/` while `index.html` is the fallback's copy | The copy, or with `render` a rendered page |
| A path under an upstream's prefix | The upstream's answer |
| A path that names a file type, and no file | 404 |
| A target that is no URL, or a name no file can have outside a navigation | 400 |
| A path that leaves the directory, a dotfile, or an unknown `Host` | 403 |
| A method other than GET and HEAD | 405 |

- It is an adapter over `createOrigin`. `artifactOrigin(application, remotes)` turns the
  reports into the origin's `mounts`, `headers` and `fallback`. An origin that needs a rule on
  top, such as a test that swaps a document, starts from it.
- A file the report doesn't list is revalidated, and an HTML one carries the policy. That
  covers a route a refresh added (ADR-0151).
- The origin's `fallback` may be a function that answers the navigation itself. The renderer
  enters there, so a prerendered route and a rendered one share a host without a route list.
- `origin` is the public origin, stated by whoever runs the host. Its hostname is admitted,
  and a page reads it as `location.origin`. `render` refuses to start without it.
- A redirect comes from a page's router, and its `Location` names no origin (ADR-0162). The
  host adds none of its own, so `/about` and `/about/` both answer.
- Forwarding passes every method, cookie, stream and upgrade unchanged and rewrites `Host`, as
  `srl serve --proxy` does. A prerender still only reads (ADR-0149).
- `servedDir` names the directory `srl prerender --out` writes. Each request reads the disk,
  so a new document needs no restart. The report is read once, so a deploy does. A directory
  that holds another build is refused at the start.
- `close()` stops listening and gives the answers under way 5 seconds, which `grace` changes.
  Then it ends every connection, event streams and WebSockets included, and the render thread.
- A validator is the build, the file's size and its mtime. A range gets the whole file, and
  nothing is compressed. A visitor who leaves closes the file or the upstream's answer. A render goes on
  to its end and is dropped.

What counts as a navigation is the origin's rule, and a public host needed it wider. A path
is a file when its extension is a type the origin serves, so `/releases/1.3` is a page. A
request that accepts anything and carries no `Sec-Fetch-Mode` is a navigation, because link
previews and crawlers send that.

`srl preview` runs the same module on 127.0.0.1. `verify-http --rendered` checks a host that
renders. An unknown path, and `/` without a document, must answer below 500 with a page that
holds a render and runs the build's scripts, or a redirect on the same origin. Without the
flag the fallback's bytes are required, as before.

The module is stable when it serves files and forwards. With `render` it is experimental, as
`createRenderer` is.

## Consequences

- The cache classes and the policy have one reader. The test origin and the benchmark origin
  lost their copies. The benchmark still compresses, because it stands for the proxy in front.
- The prerender's own origin keeps its two headers. It serves a build before the report
  exists, and to one page that must keep nothing.
- A prefix only routes. An upstream protects its own paths, and it reads `X-Forwarded-For` as
  the visitor sent it unless a proxy in front writes it.
- A hostname the host doesn't know gets a 403, so a proxy that passes `Host` on needs
  `origin` or `allowedHosts`.
- A video needs ranges, so Safari doesn't play one this host serves. Put it behind an
  upstream or the proxy.
- Assets a former release left in `servedDir` are served, and revalidated.
- A client that forgets `Sec-Fetch-Mode`, such as a browser on plain HTTP, gets a page for a
  missing path that names no file type.
- Nothing tells `verify-http` which routes a refresh added. The report is never rewritten
  (ADR-0151), and a host can't list its documents.
- Reopen this if an application has to run inside the host's process, or if a host must
  serve TLS itself.
