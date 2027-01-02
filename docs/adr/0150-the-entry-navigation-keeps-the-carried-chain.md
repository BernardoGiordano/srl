# ADR-0150: A carried page is taken over host by host, and the entry keeps its views

- Status: accepted
- Date: 2026-12-13
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/carried.js`, `source/lib/core/elements/projection.js`, `source/lib/core/elements/signal-element.js`, `source/lib/core/elements/mount.js`, `source/lib/core/navigation/router.js`

## Context

A prerendered page holds every component's render. When a component's definition arrives,
its element upgrades over that render. A host that read every child as authored content
would show its earlier render twice, or lose it.

The router has the same problem one level up. A shell's `<main>` holds the routed chain, and
a shell that dropped it would leave the outlet empty until the first navigation commits.
That can wait on a module, a resolver and a guard.

A lazy route also defines its element while the entry navigation fetches, and a component
the page imports defines before the page does. Each would take over with its default
properties and paint an empty frame before the data arrives.

Six alternatives lost.

- Lit can adopt server markup only through its SSR hydration, which needs lit-ssr's part
  markers. The runtime compiler doesn't write them, and a mismatch would bind parts to the
  wrong nodes without an error.
- A separate attribute written by the prerenderer would repeat what `data-projects-content`
  and `data-mounts-view` already say. A clone of a rendered host would lack it and still
  show its render twice.
- A router that claims the snapshot by selector covers the root outlet only. A layout's
  `<x-route-outlet>` would still empty when the layout's module loads before the commit.
- Resolved values written into the document lose their identity. A resolver may return a
  service's signal, and a value read back would be a copy. The values would also go stale
  with the document.
- Loading the data before the module would make the entry wait for two round trips in turn,
  and a component the page imports would still define first.
- Keeping the element at commit and letting it take over at upgrade would still draw it once
  with its defaults.

## Decision

A host that carries `data-projects-content` before its first capture holds its own earlier
render. It waits to take over in two cases.

- Its nearest ancestor host is carried too. That host's takeover drops it or moves it, and a
  move connects it again.
- It is a carried view, the only child of a mount point. It waits until its mount places it
  again.

A waiting `SignalElement` doesn't connect for Lit, so its snapshot stays as it was.
Properties written to it reach its first render. Its `updateComplete` resolves at once, so
`settled()` doesn't wait for it. Its disconnect runs no `onDestroy`, because it never
mounted.

When a host takes over, `claimChildren` sorts its earlier render three ways.

- The children of the host's own markers are authored content. A marker belongs to its
  nearest marked ancestor (ADR-0141).
- The children of a mount point wait for the host's first render. `restoreViews` puts them
  in the element at the same path in that render, if it has the same tag and is empty.
- Everything else is the earlier render, and the host drops it before it renders.

`placeView` fills every mount point, which are the router's outlet, `<x-route-outlet>` and
`<x-outlet>`. It marks the container with `data-mounts-view`, so a snapshot names its mount
points. It leaves an element that is already the only child where it is, then releases it,
and a released view takes over at once. A host that holds handed-over nodes renders
synchronously on connect, as a projecting host does (ADR-0019), so nothing paints in
between.

The router reads the carried chain when it starts. Its outlet is the first mount point. Each
mount point's only child is the next view, and that view's `<x-route-outlet>` is the next
mount point.

- The first navigation that places a chain pairs carried views with its entering levels in
  order, skipping levels without a component. A level keeps the view whose tag is its
  element. Pairing stops at the first level that differs or has `mount`.
- A kept view receives the level's data while it waits, and is released in its outlet.
  Another URL may name the same element, so keeping the view doesn't keep what the visitor
  did in it ([ADR-0161](0161-one-module-takes-a-carried-page-over.md)).
- The carried views no level kept are removed when the chain is placed.
- A navigation superseded before its commit leaves the chain to the next one.
- A failed entry navigation leaves the chain waiting, so the snapshot stays on screen, as a
  failed navigation leaves the old screen (ADR-0003).

## Consequences

- Each carried host renders once on entry, with its data. A client-rendered start pays the
  same render.
- The resolvers run in the browser again, so the data is read at build time and on entry.
  The page then shows current data.
- State outside the markup is lost, except what the visitor typed or clicked (ADR-0161).
  Authored nodes keep their identity and their state.
- A carried view is inert until the commit. A link in it still reaches the router, which
  supersedes the entry.
- A mount point that the first render draws behind a component that renders later isn't
  found. Its view is dropped, the mount point stays empty until its mount places again, and
  the loss leaves a mark (ADR-0161).
- A carried host whose ancestor's module never loads keeps its snapshot. After a failed
  entry navigation, the carried views never render.
- `<x-outlet>` places its own element over a carried view, so that view never renders.
- Authored content for a marker the earlier render did not draw is not in the snapshot.
- An application must not write `data-projects-content` or `data-mounts-view`.
- A clone of a rendered host is a takeover too, so the clone shows its render once.
- Reopen this when a renderer can carry resolved values with their identity.
