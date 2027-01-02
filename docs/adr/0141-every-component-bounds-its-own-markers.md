# ADR-0141: Every component bounds its own markers

- Status: accepted
- Date: 2026-10-15
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/projection.js`

## Context

`projectContent` fills a host's `<x-content>` markers and skips a marker whose nearest
`[data-projects-content]` ancestor is another element. It is tempting to set that
attribute only on a host that has children to project. A component without any would
then draw its markers unmarked, and the nearest projecting ancestor would take them
for its own.

That ancestor fills the empty marker on its next render. When its content holds the
component, `append` throws `HierarchyRequestError` after the nodes have left the
ancestor's marker, so the ancestor's content vanishes. A badge that draws an
unconditional `<x-content>` would do this inside a card.

Three other alternatives lost.

- The walk could stop at the nearest custom element. A host's template may put its marker
  inside a plain custom element, such as a third-party element that slots its light DOM,
  and that marker belongs to the host.
- A set could hold the owners instead of the DOM. Two copies of the library on one page
  would each keep their own set, and an application's test reads the attribute with the
  same `closest` rule to find a host's own markers.
- Only a host whose template draws a marker could be marked. The runtime compiler does not
  record it and a JavaScript `render()` cannot declare it. A marker behind `*if` can
  appear on any render, so the check would query the subtree on every update of every
  component.

## Decision

`claimChildren` marks every host it runs on, with or without children. Every
`SignalElement` runs it on first connect, through `captureContent`, so every component
bounds the markers its own template draws. A marker belongs to its nearest marked
ancestor.

A childless host's buckets are empty, so it fills nothing.

## Consequences

- Every component carries `data-projects-content`, including one that draws no marker.
  Applications read the name, so it stays.
- A component that never receives content keeps its markers empty, which is what its
  template says.
- Each component pays one attribute write on first connect.
- A marker that a host passes to a nested component as authored content belongs to
  that component, so the host's content does not pass through.
  Reopen if a component needs to re-project its content, which needs ownership by
  template rather than by nearest host.
