# ADR-0150: The entry navigation keeps the carried chain

- Status: accepted
- Date: 2026-12-13
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/carried.js`, `source/lib/core/elements/signal-element.js`, `source/lib/core/elements/mount.js`, `source/lib/core/navigation/router.js`

## Context

ADR-0143 has a host take over its earlier render as soon as it upgrades, and has the
router replace a prerendered chain at its first commit.

A lazy route defines its element while the entry navigation fetches, in parallel with
the level's resolvers. The carried view upgrades, takes over with its default
properties and renders empty. The commit then replaces it with a new element that
has the data. A component the page imports defines before the page does, so a
nested host inside the page's snapshot also takes over with its defaults.

`carried-chain.test.js` showed it. Between the modules and the data, the outlet read
`nonenone none`, because the layout, the page and the page's label had each rendered
without data. santella.dev's layout and five pages are lazy, so every prerendered
URL would paint that frame.

Four alternatives lost.

- **Write each level's resolved values into the document.** A resolver may return a
  value no serialization carries. santella.dev's projects, art, CV and shell
  resolve to a service's signals, so an editor's write shows on the page. A value
  read back from the document would be a copy of the signal's value, not the signal.
  The prerender also refuses a page that renders a `<script>`, and the values would
  go stale with the snapshot.
- **Load the data before the module.** The view would upgrade with its data, but the
  entry would wait for two round trips in turn, and a component the page imports
  would still define first.
- **Keep the element at commit and leave the takeover at upgrade.** The view would
  still render once with its defaults between its definition and the commit.
- **An attribute the prerender writes on the carried chain.** `data-projects-content`
  already marks a host that carries a render, and `data-mounts-view` marks what a
  mount filled.

## Decision

A carried host carries `data-projects-content` and hasn't captured its content yet.
It waits to take over in two cases.

- Its nearest ancestor host is carried too. That host's takeover drops it or moves
  it, and a move connects it again.
- It is a carried view, the only child of a mount point. It waits until its mount
  places it again.

A waiting `SignalElement` doesn't connect for Lit, so it renders nothing and its
snapshot stays as it was. Properties written to it reach its first render, as they
do for an element created and then connected. Its `updateComplete` resolves at once,
so `settled()` doesn't wait for it. Its disconnect runs no `onDestroy`, because it
never mounted.

`MountAttempt.place` leaves an element that is already the container's only child
where it is, then releases it. A released view takes over at once.

The router reads the carried chain when it starts. Its outlet is the first mount
point. Each mount point's only child is the next view, and that view's
`<x-route-outlet>` is the next mount point.

- The first navigation that places a chain pairs carried views with its entering
  levels in order, skipping componentless levels. A level keeps the view whose tag is
  its element. Pairing stops at the first level that differs or has `mount`.
- A kept view receives the level's data while it waits, and `#place` releases it in
  its outlet. Another URL may name the same element, so keeping the view doesn't keep what
  the visitor did in it (ADR-0161).
- The carried views no level kept are removed when the chain is placed.
- A navigation superseded before its commit leaves the chain to the next one.
- A failed entry navigation leaves the chain waiting, so the snapshot stays on
  screen, as a failed navigation leaves the old screen (ADR-0003).

This replaces the last decision of ADR-0143, where the router treated a prerendered
chain as any old screen.

## Consequences

- Each carried host renders once on entry, with its data. No frame between the
  snapshot and the live page is empty.
- The resolvers still run in the browser, so the data is read at build time and
  again on entry. The snapshot shows in between, and the page then shows current
  data.
- A carried view is inert until the commit. A link in it still reaches the router,
  which supersedes the entry. A click on any other control is held, and repeated if the
  view still shows the same page
  ([ADR-0161](0161-one-module-takes-a-carried-page-over.md)).
- A carried host whose ancestor host never takes over keeps its snapshot. That
  happens only when the ancestor's module never loads.
- After a failed entry navigation, the carried views never render.
- `<x-outlet>` places its own element over a carried view, so the view never
  renders and goes when the outlet's mount places.
- Reopen this when a renderer can carry resolved values with their identity, such
  as a per-request server renderer (path B).
