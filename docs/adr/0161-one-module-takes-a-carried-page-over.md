# ADR-0161: One module takes a carried page over

- Status: accepted
- Date: 2026-12-24
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/projection.js`, `source/lib/core/navigation/router.js`, `source/lib/core/application/runtime.js`, `cli/delivery/prerender.mjs`, `cli/dev/update-client.js`

## Context

A prerendered page is taken over host by host (ADR-0143), and the router keeps the
routed views (ADR-0150). `projection.js`, `signal-element.js`, `mount.js` and
`router.js` each did a part of it, over four WeakMaps and WeakSets in `projection.js`.

Two things went wrong without a word.

- A view the document showed could leave the page. A mount point behind a component that
  renders later isn't found, and a chain that matches other routes replaces the carried
  one. The page worked, and the visitor saw it change.
- A click on a carried control did nothing. On santella.dev's `/projects` that window
  lasted about 860 ms on slow 4G. A submit button was worse, because the browser loaded
  the page again with the form's fields in the URL.

Seven alternatives lost.

- **A console warning for each loss.** A visitor's console is the wrong reader, and a
  build or a beacon can't read it.
- **A callback the development client installs,** as for unknown names (ADR-0125).
  `srl serve` never prerenders, so the client would rarely see a loss, and a build can't
  reach a function inside a hash-named chunk.
- **Capture clicks from an inline script,** as Angular's event contract does. It would
  cover the time before the entry chunk runs, and the CSP admits no inline script but the
  import map.
- **Repeat every click in order,** as Angular does. A visitor who gets no answer clicks
  again, so a toggle would end where it began and an order would be sent twice.
- **Find the live element by position alone.** The data may have moved, and a click on
  "Delete" would reach another row.
- **Repeat a submit without what was typed.** The live form starts empty, so the form
  would send nothing or complain.
- **Fail the build on a loss.** The page still works, and a route whose guard depends on
  the visitor loses its view by design.

## Decision

`takeover.js` owns a carried page from the first script to the last host.

- `mayConnect` says whether a host may connect. `claimChildren` makes it the owner of its
  children and returns the authored ones. `placeView` fills a mount point and lets the
  view in it connect. `CarriedChain` holds the routed views for the router, which claims
  some and drops the rest. The rules are those of ADR-0143 and ADR-0150.
- A view the first render has no place for, and a carried chain the entry navigation
  replaces, each leave a `srl:takeover` User Timing mark. Its `detail.message` names both
  sides. A visitor who leaves for another page before the commit causes none.

`startApplication` first calls `holdInput`, which listens in the capture phase when the
document has carried hosts.

- A click on a carried element is held, and nobody else sees it. One click is kept per
  element.
- A changed control is remembered, and its value is read when its part of the page is
  about to be drawn again.
- When a view or an outermost host has rendered, its changed controls get their values
  with `input` and `change` events, and the one that had the focus gets it back. Then each
  click is dispatched on the live element.
- The live element is found by its path. An element with a sibling of its own tag must
  also have the same text, and the control itself the same label and content. A
  difference drops the input and leaves a mark.
- Links, labels, fields and popover buttons are left to the browser, and so is a button of
  a form that names an `action`.

A build loads each finished document once more, as a first visit, and prints each mark as a
`runtime/takeover` warning. `srl prerender` doesn't. The development client reports the
same marks from its page.

## Consequences

- The router and the elements ask one module, and a takeover bug has one place to be.
- A click before the entry chunk runs is still lost.
- A held click arrives with `isTrusted` false. What needs the visitor's own gesture, such
  as opening a window, works only while the browser still counts it.
- State typed into a carried page survives when the control is drawn in the same place.
  This closes that case of ADR-0150. A file input and an editable element lose theirs.
- A handler on a live element around a carried one sees a held click only when it is
  repeated.
- The check adds one page load per route to a build.
- A page whose entry navigation fails stays inert, and what was held is never repeated.
- Reopen this if a held click must cover the time before the entry chunk, which needs a
  second hashed inline script.
