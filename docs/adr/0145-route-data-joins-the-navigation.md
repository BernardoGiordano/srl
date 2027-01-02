# ADR-0145: Route data joins the navigation

- Status: accepted
- Date: 2026-12-11
- Affects: `source/lib/core/navigation/router.js`, `source/lib/core/navigation/types.d.ts`

## Context

A page that fetches in `onMount` renders once without its data, and `navigationSettled()`
resolves before the data arrives. A prerenderer that waits for the navigation would capture the
loading state, and a server can't know what a URL needs without mounting the page. A retained
layout would render once with the new id and the old record.

Three alternatives lost.

- A `routeData` signal makes a page know its own `RouteDef` to find its entry, and a layout and
  its child would share one signal.
- Publishing params at commit would let data and params publish once for every level. A remote's
  root may read the path between its creation and its insertion, and it would read the old one.
- Resolvers could run again on query changes. A table's filter state lives in the query and
  changes on every keystroke, so each change would become a navigation that blocks on the
  network. Data that follows the query stays in a `resource()` (ADR-0076).

## Decision

A route declares `resolve`, a record of resolvers keyed by element property. The router runs
them inside the staged navigation (ADR-0002).

- Resolvers run after the guards, because a guard's verdict decides whether a level is fetched
  at all.
- Every entering level's module and every resolver on the chain start together. Nothing is
  published until all of them settle.
- A rejection aborts the sibling resolvers and fails the navigation before the first DOM change,
  so it rolls back (ADR-0003). An error that says the record doesn't exist shows the not-found
  page instead ([ADR-0163](0163-a-navigation-says-how-it-ended.md)).
- A superseded navigation ends quietly, even when its resolvers reject with the abort its
  successor caused. A superseded entry navigation therefore leaves `attachRouter` to resolve.
- An entering level's values become `MountRequest.props`, so they pass the same property sink as
  `<x-outlet>` props and are set before the element connects.
- A retained level resolves again only when the params its own path and its ancestors' paths
  declare change. Its new values are assigned in the same turn as `publish`, so it renders once
  with params and data that agree. A later rollback gives it its earlier values back.
- `resolve` on a componentless route or a redirect throws when attaching.

## Consequences

- `navigationSettled()` resolves once the screen and its data are both on screen.
- A resolver's input is the URL, so a server or a build step can run it without mounting a page.
- A slow resolver holds the old screen, and `isNavigating` is the only progress signal.
- A failed fetch is a failed navigation. The page has no inline retry, and a failed entry
  navigation rejects `attachRouter`.
- A page that must refresh after a write still needs a `resource()` or a new navigation.
- Module loads finish before any `mount` factory runs, so a failed import never builds a sibling
  level.
- Pages that need a loading state for a slow resolver, or a resolver that follows the query,
  would reopen this.
