# ADR-0148: The build gets a document stage

- Status: accepted
- Date: 2026-12-13
- Affects: `cli/delivery/build.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/artifact-report.mjs`, `source/lib/core/navigation/router.js`, `cli/package.json`

## Context

A prerender has to run the page, and the page starts only with its import map. The map
resolves the shared specifiers and pins every byte the runtime fetches (ADR-0129). So a
document can be rendered only after the build has written the map, and before it checks and
lists the documents.

A prerenderer outside the page also has to know when the page is done. `navigationSettled()`
sits inside a hash-named chunk whose exports are renamed, so nothing outside the page can
call it.

Five alternatives lost.

- Rendering first and sealing every document afterwards can't work, because the page can't
  start before its map exists.
- A copy of the whole live document would fix the builder's settings. The runtime writes
  `lang`, `dir` and the theme on `<html>` from the visitor's.
- A wait for an idle network never ends on a page with an open event stream, and an idle
  network says nothing about a render still in progress.
- A global the router installs is an interface no module declares, and every page would
  carry it.
- The prerenderer can't import the router. Only an application that shares the router with a
  Remote has a map entry for it.

## Decision

The shell build seals the fallback, then runs one document stage, then checks.

- The fallback is servable once its import map and entry hints are written. A
  `DocumentStage` receives the root, the fallback and the report's graph, may write
  documents into the artifact, and returns every document with the fallback first.
- The import-map and root checks, the worker, the inventory and the report read the returned
  list. The build refuses a list that doesn't start with the fallback or that names a second
  one.
- `fallbackStage`, the default, returns the fallback alone.
  `prerenderStage(routes, options)` is the second adapter, and
  `srl build --prerender <route>` or `--pages` selects it.
- A route's document is the fallback with the page's `<app-root>` in place of the empty one
  and a head of its own (ADR-0153). Every route is read before any document is written, so
  each page starts on the fallback.
- The router records a `srl:navigation` User Timing measure when the newest navigation
  settles. Its detail says how the navigation ended
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)), and a superseded one records none.
- The prerender waits for that measure, then runs the library's own `settled()` on
  `<app-root>`, so the build and the tests share one definition of a finished render
  (ADR-0079).
- Each page reads the fallback's `<html lang>` as the visitor's only language.
- Chrome loads each page through `cli/origin`, with the report's CSP on the fallback, and
  resolves only that origin's host. No page sees what another route left
  ([ADR-0160](0160-routes-render-at-once-in-tabs-they-reuse.md)).
- A route that isn't a plain path, or starts with a name the build emits, fails the build.
  So does one that redirects, fails its navigation, answers 400 or above, throws, renders a
  `<script>`, or doesn't settle within 30 seconds. The other routes still render, and the
  build names every route that failed.
- `options.upstreams` forwards a page's reads, and `srl build --proxy` sets it (ADR-0149).
  `options.route` is an origin `route` hook for any other request beyond the artifact.
- Chrome is one of two renderers the stage can use
  ([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)). `puppeteer-core` and
  `chrome-launcher` are optional peers of `@srljs/cli`, and load only when Chrome renders.

## Consequences

- Every document carries the fallback's import map because it starts from the fallback, so
  one CSP admits them all (ADR-0144).
- A prerendered page sees an API only through `--proxy`. Without one, a route whose
  resolvers read an API fails its navigation.
- The project model holds no routes (ADR-0038). A command names them, or the application
  lists them ([ADR-0167](0167-an-application-lists-its-own-pages.md)).
- A prerendered document is as old as its build, until `srl prerender` renders it again
  (ADR-0151). Takeover draws the live data.
- The build machine's clock and timezone reach the render. Its colour scheme doesn't,
  because each page prefers light.
- An application without a router never records the measure, so its prerender times out and
  says that no router was attached.
- `--prerender` can't be combined with `--compose-from` or `--remote`. A composition keeps
  the documents its source report names and rewrites the map in each.
- A renamed measure must change `page-render.mjs` too, or every prerender times out.
