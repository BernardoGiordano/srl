# ADR-0161: One module takes a carried page over

- Status: accepted
- Date: 2026-12-24
- Affects: `source/lib/core/elements/takeover.js`, `source/lib/core/elements/carried.js`, `source/lib/core/elements/projection.js`, `source/lib/core/navigation/router.js`, `source/lib/core/application/runtime.js`, `cli/delivery/chrome-renderer.mjs`, `cli/dev/update-client.js`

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

Holding the click brings a danger of its own, because the router keeps a carried view for
any URL whose route names the same element. On a built application whose API held back its
answer, a visitor pressed Delete on `/posts/hello` and then followed a link to
`/posts/world`. The click was held for the view alone, so it ran there and deleted `world`.
Held input therefore has to know which record it was given to.

Eleven alternatives lost.

- **A console warning for each loss.** A visitor's console is the wrong reader, and a
  build or a beacon can't read it.
- **A callback the development client installs,** as for unknown names (ADR-0125).
  `srl serve` never prerenders, so the client would rarely see a loss, and a build can't
  reach a function inside a hash-named chunk.
- **Capture clicks from an inline script,** as Angular's event contract does. It would
  cover the time before any chunk arrives, and the CSP admits no inline script but the
  import map. A script of its own covers most of that time (ADR-0169).
- **Repeat every click in order,** as Angular does. A visitor who gets no answer clicks
  again, so a toggle would end where it began and an order would be sent twice.
- **Find the live element by position alone.** The data may have moved, and a click on
  "Delete" would reach another row.
- **Repeat a submit without what was typed.** The live form starts empty, so the form
  would send nothing or complain.
- **Compare each level's route parameters.** A layout would keep its input while its child
  changes. But any view can read the whole path and the query, so its own parameters don't
  say which record it shows.
- **Hold `input` and `change` events.** The control already holds what came of them. Text
  typed before the first script runs leaves no event to hold, and a radio group reports
  choices that no longer stand.
- **Drop typed text whenever the page's text differs.** A list that gained a row would cost
  a visitor the words they typed in the search field above it.
- **Repeat a click whenever its control is found.** A page such as `/posts/latest` can show
  another record under the same URL, with the same Delete button in the same place.
- **Fail the build on a loss.** The page still works, and a route whose guard depends on
  the visitor loses its view by design.

## Decision

`takeover.js` and `carried.js` own a carried page from the first script to the last host. The
first holds what every page needs, and the second what only a rendered page does. ADR-0169
says how each page gets them.

- `mayConnect` says whether a host may connect. `claimChildren` makes it the owner of its
  children and returns the authored ones. `placeView` fills a mount point and lets the
  view in it connect. `CarriedChain` holds the routed views for the router, which claims
  some and drops the rest. The rules are those of ADR-0143 and ADR-0150.
- A view the first render has no place for, and a carried chain the entry navigation
  replaces, each leave a `srl:takeover` User Timing mark. Its `detail.message` names both
  sides. A visitor who leaves for another page before the commit causes none.

### What is held

`holdInput` runs with the document's first module script, before the library has arrived. It
listens in the capture phase when the document has carried hosts.

- A click on a carried element is held, and nobody else sees it. So is a submit, which is
  what Enter does in a form without a submit button.
- One event is kept per element, in the order of the last one. Day, Week, Day ends on Day.
- Fields need no listener. Their values are read when their part of the page is about to be
  drawn again, and compared with what the document gave them. A change made before the
  first script ran counts, and a field left as it was gets nothing.
- Each held event also keeps the values the fields had when it came, so a submit sends what
  the visitor saw.
- Links, labels, fields, summaries and popover buttons are left to the browser, and so is a
  button of a form that names an `action`.

### Which record it belongs to

`CarriedChain` holds the routed views together with what was done in them, and it answers
for one page, the URL the document was loaded for. The router tells it three things.
`leave(href)` says what the visitor asked for, `claim(tags, href)` what the navigation is
about to place, and `drop(placed)` what it placed.

The path and the query name a page. Any other page refuses the input of every carried view,
layouts included.

| The navigation | Held input |
|---|---|
| Another path or other route parameters | Dropped |
| Another query | Dropped |
| Another fragment, or a trailing slash more or less | Repeated |
| The same URL again, which supersedes the entry | Repeated |
| Back or forward | As the URL it leads to says |
| Away and back again before the page was live | Dropped, because the visitor moved on |
| A guard or a route sends the entry to another page | Dropped |

The chain keeps refusing while it repeats. A repeated click that navigates, or a link
followed in between, stops the rest.

The same URL can also show other data than the document did. The document doesn't hold its
data, so the module compares what the view says before and after.

- A click or a submit needs the same text, and links and images that point to the same
  places. It acts on what the visitor saw, and the visitor can press again.
- A typed value needs the same `<h1>`. Most fields change nothing until they are sent, and
  the visitor can't get the words back. A page that is live in another language than the
  document's has a translated title, so there the title isn't compared.
- A shell around the routed views is compared by neither. It shows no record, and it greets
  a visitor the document didn't know.

### How it is repeated

- When a view or an outermost host has rendered, the control that had the focus gets it
  back, unless something else took it. A view that only moved keeps its focus too.
- Then everything held is repeated in order. A text field or a select gets its value with
  `input` and `change`. A checkbox or a radio button is clicked if its state differs,
  because a handler may listen for the click.
- A click by a pointer is repeated with the press before it, from `pointerdown` to
  `mouseup`, because some components answer the press. The combobox opens on it.
- The live element is found by its path. An element with a sibling of its own tag must
  also have the same text, and the control itself the same label and content.
- Whatever isn't repeated leaves a mark that names its element and the reason, and never
  what was typed.

A build loads each finished document once more, as a first visit, and prints each mark as a
`runtime/takeover` warning. `srl prerender` doesn't. The development client reports the
same marks from its page.

## Consequences

- The router and the elements ask `takeover.js`, which passes on what only a rendered page
  needs.
- A click before the document's first script runs is still lost. Text typed and choices made
  then are kept.
- A held click arrives with `isTrusted` false. What needs the visitor's own gesture, such
  as opening a window, works only while the browser still counts it.
- State typed into a carried page survives when the control is drawn in the same place.
  This closes that case of ADR-0150. A file input and an editable element lose theirs, and
  a `<details>` or a popover the visitor opened closes.
- A handler on a live element around a carried one sees a held click only when it is
  repeated. It sees the press twice, once as it happens and once repeated.
- A view whose text follows the clock or the visitor answers no held click, because its
  text differs from the document's each time. The visitor has to press again.
- Two records with the same text, links and images under one URL look the same, and a held
  click runs on the second. A typed value reaches the second under the same `<h1>`, and a
  field that saves on `change` then saves it there. A route that names its record in the path or the query has neither
  problem.
- A held click that changes the record without a navigation is followed by the next held
  click, as the visitor's own would be.
- Keys are held only where they type or submit. In the collection that leaves the arrow
  keys of a combobox, Enter or Space on a table row, and the arrow keys that resize or move
  a column. Drags are lost too, such as a column's resize handle.
- The check adds one page load per route to a build.
- A page whose entry navigation fails stays inert, and what was held is never repeated.
- Reopen this if a held click must cover the time before the first script, which needs a
  second hashed inline script, or if a document can name the record it shows.
