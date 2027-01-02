# ADR-0116: A browser claim names the build that ran

- Status: accepted
- Date: 2026-09-12
- Affects: `cli/test/support/journey/`, `cli/test/browser-journey.test.mjs`, `tools/browser/`, `tools/checks/browser-check.mjs`, `docs/guide/browser-support.md`, `.github/workflows/ci.yml`

## Context

The library and component suites run in Chrome alone, and each one proves its own component. A user meets all of them at once. A table window moves while a row in it has focus, an error arrives after the user has left the field, and a dialog has to give focus back. No isolated suite fails when those interact.

A support claim has the same weakness. A list of engine names in a configuration file is a sentence anybody can type. A recorded run is a fact about a build.

## Decision

One journey is written once and runs on Blink, Gecko and WebKit. It drives the built example artifact under the Content Security Policy the build emitted, because a support claim is about the bytes that ship.

- An engine adapter may navigate, press a key and evaluate a reading. `observer.mjs` decides what a page looks like, and `journey.mjs` decides what the application should do. An adapter with a method such as `selectRow()` would hold the same expectation once per engine, and the copies could come to mean different things.
- Readings go through the accessibility surface, such as `document.activeElement`, `aria-activedescendant` and `aria-rowindex`. An assertion on a private field would pass on an engine where a screen reader is told nothing.
- A difference between engines is declared. WebKit leaves full keyboard access off, so Tab skips a checkbox there and a Safari user presses Option+Tab. Each engine names its key as `nextControl`, and the published table prints it.
- `npm run journey:record` writes the run to `tools/browser/journeys.json`, with the engine builds, the machine, the date and each step's readings. `tools/checks/browser-check.mjs` generates the browser guide from that file, and `npm run docs:browsers` fails when they disagree.
- A person records a screen-reader pass by hand in `tools/browser/assistive.json`. A driver that reads ARIA attributes is not a screen reader announcing them, so the two files never merge. While that file is empty, the guide says the project makes no assistive-technology claim.

## Consequences

- CI runs all three engines, so a regression on one fails a pull request. That costs a browser download, and `playwright` is pinned exactly because the published table quotes its builds.
- A passing engine is the build in the table and no other version.
- The journey is one path. Every other screen is proved on Chrome alone.
- Focus in a windowed table stops at the first rendered row when it moves backwards, because a window renders a slice (ADR-0107). The journey only moves forward.
- Reopen this when somebody records a screen-reader pass.
