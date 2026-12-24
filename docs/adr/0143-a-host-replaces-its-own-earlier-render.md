# ADR-0143: A host replaces its own earlier render

- Status: accepted
- Date: 2026-12-11
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/projection.js`, `source/lib/core/elements/signal-element.js`, `source/lib/core/elements/mount.js`

## Context

A prerendered page, whether written by Chrome at build time or by a server per
request, holds every component's render. When the component's definition arrives,
the element upgrades over that render, and `captureContent` read every child as
authored content. A host whose template draws no marker lost the render. A host
that draws a marker projected its whole earlier render into the fresh one, so the
page showed it twice. No test upgraded a component over rendered children.

The router has the same problem one level up. A shell's `<main>` holds the routed
chain, and the shell's takeover threw it away with the rest of its render. The
outlet stayed empty until the first navigation committed, which can wait on a
module fetch and a guard.

ADR-0141 already marks every host with `data-projects-content`, so a serialized
page carries the mark on every host that had rendered.

Three alternatives lost.

- **Adopt the earlier render.** Lit can attach to server markup only through its
  SSR hydration, which needs lit-ssr's part markers and a template the server
  rendered the same way. The runtime compiler produces neither, and a mismatch
  would bind parts to the wrong nodes without an error.
- **A separate snapshot attribute written by the prerenderer.** It would repeat
  what `data-projects-content` already says, and a clone of a rendered host
  would still duplicate.
- **The router claims the snapshot by selector.** That covers the root outlet
  only. A layout's `<x-route-outlet>` would still empty when the layout's module
  loads during `#prepare`, before the commit.

## Decision

A host that carries `data-projects-content` before its first capture holds its own
earlier render. `claimChildren` sorts that render's children three ways.

- The children of the host's own markers are authored content and go to the
  buckets. A marker belongs to its nearest marked ancestor, as in ADR-0141.
- The children of a mount point wait for the host's first render. `restoreViews` puts
  them in the element at the same path in that render, if it has the same tag and
  is empty.
- Everything else is the earlier render, and the host drops it before rendering.

`MountAttempt.place` marks every container it fills with `data-mounts-view`. The
router's outlet, `<x-route-outlet>` and `<x-outlet>` all fill through it, so a
snapshot names its mount points without help from the prerenderer.

A host holding handed-over nodes renders synchronously on connect, as a projecting
host does (ADR-0019). The takeover and the hand-over then finish before anything
can paint.

A carried host waits to take over until the host whose render carries it has taken
over, and a carried view waits until its mount places it again. The router's first
commit keeps the carried views its chain names. ADR-0150 records both.

## Consequences

- Every prerendered host renders once more on takeover. A client-rendered start
  pays the same render.
- State outside the markup is lost, except what the visitor typed or clicked
  ([ADR-0161](0161-one-module-takes-a-carried-page-over.md)). Authored nodes keep their
  identity and their state.
- A mount point that the first render draws behind a nested component rendering
  asynchronously is not found, so its view is dropped. It stays empty until its
  mount places again, and the loss leaves a mark (ADR-0161).
- Components inside a carried chain upgrade and wait. They render once the router
  places them (ADR-0150).
- A failed entry navigation leaves the prerendered chain on screen, as a failed
  navigation leaves the old screen (ADR-0003).
- Authored content for a marker the earlier render did not draw is not in the
  snapshot.
- An application must not write `data-projects-content` or `data-mounts-view`.
- A clone of a rendered host is a takeover too, so the clone shows its render once.
