# ADR-0161: What a visitor does on a carried page is held and repeated

- Status: accepted
- Date: 2026-12-24
- Affects: `source/lib/core/elements/carried.js`, `source/lib/core/elements/takeover.js`, `source/lib/core/navigation/router.js`, `source/lib/core/application/runtime.js`, `cli/delivery/chrome-renderer.mjs`, `cli/dev/update-client.js`

## Context

A prerendered page is on screen before it is live (ADR-0150). Until then a click on a
carried control would do nothing, and a submit button would load the page again with the
form's fields in the URL. A view the document showed can also leave the page, when its mount
point isn't found or the entry navigation draws other routes.

Repeating a held click brings a danger of its own, because the router keeps a carried view
for any URL whose route names the same element. A visitor presses Delete on `/posts/hello`
and then follows a link to `/posts/world`. A click held for the view alone would run there
and delete `world`. So held input has to know which record it was given to.

Eleven alternatives lost.

- A build or a beacon can't read a console warning, and a visitor's console is the wrong
  place for it.
- A callback the development client installs would rarely see a loss, because `srl serve`
  never prerenders. A build can't reach a function inside a hash-named chunk either.
- An inline script that captures clicks, as Angular's event contract does, would cover the
  time before any chunk arrives. The CSP admits no inline script but the import map. A
  script of its own covers most of that time (ADR-0169).
- Repeating every click in order, as Angular does, would end a toggle where it began and
  send an order twice. A visitor who gets no answer clicks again.
- Position alone can't find the live element. The data may have moved, and a click on
  "Delete" would reach another row.
- A submit repeated without what was typed would send nothing or complain, because the live
  form starts empty.
- A comparison of each level's route parameters would let a layout keep its input while its
  child changes. Any view can read the whole path and the query, so its own parameters don't
  say which record it shows.
- Held `input` and `change` events would add nothing the control doesn't hold. Text typed
  before the first script runs leaves no event, and a radio group reports choices that no
  longer stand.
- Dropping typed text whenever the page's text differs would cost a visitor their words in a
  search field because the list below it gained a row.
- Repeating a click whenever its control is found would reach the wrong record. A page such
  as `/posts/latest` can show another one under the same URL, with the same Delete button in
  the same place.
- Failing the build on a loss is too strict. The page still works, and a route whose guard
  depends on the visitor loses its view by design.

## Decision

`carried.js` holds what the visitor does, and repeats it once its part of the page is live.
Every loss leaves a `srl:takeover` User Timing mark with a `detail.message`. A view that
leaves the page is named with what took its place. Input that isn't repeated is named with
the element and the reason, and never with what was typed.

### What is held

`holdInput` runs with the document's first module script, before the library has arrived. It
listens in the capture phase when the document has carried hosts.

- A click on a carried element is held, and nobody else sees it. So is a submit, which is
  what Enter does in a form without a submit button.
- One event is kept for each element, in the order of the last one. Day, Week, Day ends on
  Day.
- Fields need no listener. Their values are read when their part of the page is about to be
  drawn again, and compared with what the document gave them. A change made before the first
  script ran counts, and a field left as it was gets nothing.
- Each held event keeps the values the fields had when it came, so a submit sends what the
  visitor saw.
- Links, labels, fields, summaries and popover buttons are left to the browser, and so is a
  button of a form that names an `action`.

### Which record it belongs to

`CarriedChain` holds the routed views with what was done in them, and answers for one page,
the URL the document was loaded for. The router tells it what the visitor asked for with
`leave(href)`, what the navigation is about to place with `claim(tags, href)`, and what it
placed with `drop(placed)`.

The path and the query name a page. Any other page refuses the input of every carried view,
layouts included.

| The navigation | Held input |
|---|---|
| Another path, other route parameters or another query | Dropped |
| Another fragment, or a trailing slash more or less | Repeated |
| The same URL again, which supersedes the entry | Repeated |
| Back or forward | As the URL it leads to says |
| Away and back again before the page was live | Dropped, because the visitor moved on |
| A guard or a route sends the entry to another page | Dropped |

The chain keeps refusing while it repeats. A repeated click that navigates, or a link
followed in between, stops the rest.

The same URL can also show other data than the document did, so the module compares what the
view says before and after.

- A click or a submit needs the same text, and links and images that point to the same
  places. So a view whose text follows the clock or the visitor answers no held click.
- A typed value needs the same `<h1>`. Most fields change nothing until they are sent, and
  the visitor can't get the words back. A page that is live in another language than the
  document's has a translated title, so there the title isn't compared.
- A shell around the routed views is compared by neither. It shows no record, and it greets
  a visitor the document didn't know.

### How it is repeated

- When a view or an outermost host has rendered, the control that had the focus gets it
  back, unless something else took it.
- Then everything held is repeated in order. A text field or a select gets its value with
  `input` and `change`. A checkbox or a radio button is clicked if its state differs,
  because a handler may listen for the click.
- A click by a pointer is repeated with the press before it, from `pointerdown` to
  `mouseup`, because some components answer the press. The combobox opens on it.
- The live element is found by its path. An element with a sibling of its own tag must also
  have the same text, and the control itself the same label and content.

A build with Chrome loads each finished document once more, as a first visit, and prints
each mark as a `runtime/takeover` warning. `srl prerender` doesn't. The development client
reports the same marks from its page. A visitor who leaves for another page before the
commit causes no mark for the view.

## Consequences

- A click before the document's first script runs is lost. Text typed and choices made then
  are kept.
- A held click arrives with `isTrusted` false. What needs the visitor's own gesture, such as
  opening a window, works only while the browser still counts it.
- A file input loses its choice and an editable element its text. A `<details>` or a popover
  the visitor opened closes.
- Two records with the same text, links and images under one URL look the same, and a held
  click runs on the second. A typed value reaches the second under the same `<h1>`, and a
  field that saves on `change` then saves it there. A route that names its record in the
  path or the query has neither problem.
- Keys are held only where they type or submit, and drags are lost.
- A page whose entry navigation fails stays inert, and what was held is never repeated.
- Reopen this if a held click must cover the time before the first script, which needs a
  second hashed inline script, or if a document can name the record it shows.
