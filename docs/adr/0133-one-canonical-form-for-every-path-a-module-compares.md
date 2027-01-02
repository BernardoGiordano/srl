# ADR-0133: One canonical form for every path a module compares

- Status: accepted
- Date: 2026-10-07
- Affects: `source/lib/core/foundation/paths.js`, `source/lib/core/remotes/manifest-policy.js`, `source/lib/core/navigation/router.js`, `source/lib/host/remote-host.js`, `source/lib/core/http/client.js`, `cli/delivery/release-target.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/service-worker.mjs`, `cli/server/page.mjs`, `cli/server/renderer.mjs`

## Context

Several modules compare paths. When each canonicalizes on its own, a path one of them
accepts means something else to the next.

- The link `/.//evil.example/x` resolves to the pathname `//evil.example/x`. A router that
  navigates to that text parses it again as another origin. `navigate('javascript:…')` would
  run in the page, and a remote reaches `navigate` through `host.router`.
- The browser keeps `%2F`, `%5C` and `..;` as written, and a server reads them afterwards.
  nginx decodes `/api/analytics/..%2f..%2fadmin` before it resolves dots, and a servlet
  container reads `..;` as `..`. A grant compared with `startsWith` would pass both.
- A grant that admission normalized, such as `//evil.example/`, `/api/../` or `/api/x?/`,
  would confer a wider prefix than the one written. The mounts `/a//b` and `/a/b` would be
  two to admission and one to the router, so declaration order would pick the guard.
- An API client that joins its base and a path as text lets `//host` and `/\host` leave the
  origin, and `/../x` climb out of the base.

Three alternatives lost.

- A fix in each module would be one more rule beside the others, and the next module that
  compares paths would write another.
- Normalizing instead of refusing would hide the bad input. A path that lands inside a
  prefix only after cleanup was written to leave it (ADR-0132).
- `ApiClient` can't refuse every path outside the canonical form. An application encodes a
  record id with `encodeURIComponent`, and an id that holds `/` arrives as `%2F`. The client
  confines the result to its base and leaves the path's spelling to the application.

## Decision

`source/lib/core/foundation/paths.js` holds the one canonical form. It imports nothing, so
Node tools and `manifest-policy.js` load it by relative path.

- `admitPath(text, where, { query })` returns root-relative text unchanged, or refuses it.
  It refuses a backslash, a missing or doubled leading `/`, a fragment, a query unless
  asked, and any text the URL parser would change. Then it applies `admitPathname`.
- `admitPathname(url, where)` refuses what a parsed URL still carries. That is an escaped
  separator or dot (`%2F`, `%5C`, `%2E`), a segment that is `.` or `..` before a `;`, and an
  empty segment other than a trailing slash.
- `within(prefix, path)` holds for a path equal to the prefix or below it. Both sides are
  admitted, so the comparison is a string comparison.
- `destination(href, origin)` names a route or an external http or https URL, and refuses
  every other scheme. The URL travels whole.
- `rootRelative(url)` writes a URL's path and query as text, for a header or a request that
  names no origin. It puts `/.` before a pathname that begins with `//`, as the URL standard
  does for a URL without a host, and the parser drops it again.

The callers follow it.

- Manifest admission admits every URL, mount and grant through `admitPath`. A grant prefix
  is refused unless it is written as the path it confers. Mount containment uses `within`.
- The router carries absolute hrefs and URL objects, and never parses a pathname as a
  reference. `navigate` throws synchronously for a refused scheme. A guard or route redirect
  that leaves the origin fails the navigation.
- The remote host admits the request's pathname, compares it with `within`, and sends every
  granted call with `redirect: 'error'`, because a server could redirect a call that passed.
- `ApiClient` resolves its base once and rejects a request URL that leaves the base's origin
  or path.
- `validateAbsolutePath` refuses a release root that `admitPath` refuses.
- `rootRelative` writes the server renderer's `Location`, a server page's request to an
  upstream, and the reads that become a document's hints and its render record. The service
  worker is a classic script, so it repeats the rule for the pages it asks for and keeps.
- A page on a server can't take an address on another origin. `history.pushState` throws for
  one, as in a browser. A page that leaves for another site answers with the application and
  no `Location` (ADR-0166).

## Consequences

- A remote's call to a path that holds `%2F`, `%5C`, `%2E`, `..;` or `//` is refused, even
  under its grant. A remote whose API names records by ids with slashes needs another
  spelling.
- A remote's granted call fails when the server answers with a redirect.
- `navigate('javascript:…')` throws. A shell or a remote that passes an href from data needs
  a `try`.
- `ApiClient.get` is `async`, so a refused path rejects like every other failure.
- A new module that compares paths imports `paths.js` and writes no rule of its own.
