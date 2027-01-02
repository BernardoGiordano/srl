# ADR-0145: Route data joins the navigation

- Status: accepted
- Date: 2026-12-11
- Affects: `source/lib/core/navigation/router.js`, `source/lib/core/navigation/types.d.ts`

## Context

Every data screen in `example/` started its fetch in `onMount`, after its first
render. The router committed a screen that showed a loading state, and
`navigationSettled()` resolved before the data arrived. A prerenderer that waits
for the navigation would capture that loading state, and a server can't know what
a URL needs without mounting the page.

A retained layout had a second problem. Its params changed at publish, and its
data arrived a round trip later, so it rendered once with the new id and the old
record.

Three alternatives lost.

- **A `routeData` signal the page reads.** A page would have to know its own
  `RouteDef` to find its entry, and a layout and its child would share one
  signal.
- **Publish params at commit instead of before creation.** That would let data
  and params publish once for every level, but `useHost` would read the old
  path.
- **Re-run resolvers on query changes.** A table's filter state lives in the
  query and changes on every keystroke. Each change would become a navigation
  that blocks on the network. Data that follows the query stays in a
  `resource()` (ADR-0076).

## Decision

A route declares `resolve`, a record of resolvers keyed by element property. The
router runs them inside the staged navigation (ADR-0002).

- Resolvers run after the guards, because a guard's verdict decides whether a
  level is fetched at all.
- Every entering level's module and every resolver on the chain start together.
  Nothing is published until all of them settle.
- A rejection aborts the sibling resolvers and fails the navigation before the
  first DOM change. The URL and route signals roll back, and `navigationError`
  reports the cause (ADR-0003). An error that says the record doesn't exist shows the
  not-found page instead ([ADR-0163](0163-a-navigation-says-how-it-ended.md)).
- A superseded navigation ends quietly, even when its resolvers reject with the
  abort its successor caused. A superseded entry navigation therefore leaves
  `attachRouter` to resolve.
- An entering level's values become `MountRequest.props`, so they pass the same
  property sink as `<x-outlet>` props and are set before the element connects.
- A retained level resolves again only when the params its own path and its
  ancestors' paths declare change. Its new values are assigned in the same turn
  as `publish`, so it renders once with params and data that agree. When the
  navigation then fails and rolls back, such as on a throwing `mount`, the level
  gets its earlier values back.
- A resolver receives `route`, those params and a `signal`. The signal aborts
  when a newer navigation starts, a sibling fails or the router stops.
- `resolve` on a componentless route or a redirect throws when attaching.

`params` are published before an entering element is created, because a remote's
`useHost` reads the path between creation and insertion.

## Consequences

- `navigationSettled()` resolves once the screen and its data are both on
  screen, so a prerenderer can wait on it.
- A resolver's input is the URL, so a server or a build step can run it without
  mounting a page.
- A slow resolver holds the old screen. `isNavigating` is the only progress
  signal.
- A failed fetch is a failed navigation. The page has no inline retry, and the
  shell shows `navigationError`. A failed entry navigation rejects
  `attachRouter`.
- A page that must refresh after a write still needs a `resource()` or a new
  navigation.
- Module loads finish before any `mount` factory runs, so a failed import never
  builds a sibling level.
- Pages that would need a loading state for a slow resolver, or a resolver that
  follows the query, would reopen this.
