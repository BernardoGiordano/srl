# ADR-0148: The build gets a document stage

- Status: accepted
- Date: 2026-12-13
- Affects: `cli/delivery/build.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/delivery/artifact-report.mjs`, `cli/test/support/artifact-origin.mjs`, `source/lib/core/navigation/router.js`, `cli/package.json`

## Context

ADR-0143 to ADR-0145 prepared the runtime for a prerendered page. A host replaces its
own earlier render, the report names every document, and route data joins the
navigation. Nothing wrote a second document. The build fixed its list as
`SHELL_DOCUMENTS` before any page had run, and the list held only `index.html`.

A prerender has to run the page, and the page starts only with its import map. The map
resolves the shared specifiers and pins every byte the runtime fetches (ADR-0129). The
security step writes it, and ADR-0144 placed that step with the checks, after the list
was fixed.

A prerenderer outside the page also has to know when the page is done.
`navigationSettled()` sits inside a hash-named chunk whose exports are renamed, so
nothing outside the page can call it.

Five alternatives lost.

- **Prerender first and seal every document after.** The page can't start before its
  map exists.
- **Serialize the whole live document.** The runtime writes `lang`, `dir` and the theme
  on `<html>` from the visitor's settings, so the snapshot would fix the builder's.
  Taking only `<app-root>` keeps the head the build wrote.
- **Wait for the network to go idle.** An open event stream never goes idle, and an
  idle network says nothing about a render still in progress.
- **A global the router installs.** A name on `globalThis` is an interface no module
  declares, and every page would carry it.
- **Import the router from the prerenderer.** Only an application that shares the
  router with a Remote has a map entry for it.

## Decision

The shell build seals the fallback, then runs one document stage, then checks.

- The fallback is servable once its import map and entry hints are written. A
  `DocumentStage` receives the root, the fallback and the report's graph, may write documents into the
  artifact, and returns every document with the fallback first.
- The import-map and root checks, the worker, the inventory and the report read the
  returned list. The build refuses a list that doesn't start with the fallback or that
  names a second one.
- `fallbackStage` returns the fallback alone. It is the default, and its output is the
  same as before this change.
- `prerenderStage(routes, options)` is the second adapter. `srl build --prerender
  <route>`, given once per route, selects it.
- The prerender serves the artifact through `cli/origin`, with the report's CSP on the
  fallback. It opens each route in a headless Chrome that resolves only the origin's
  host, with nothing left from another route
  ([ADR-0160](0160-routes-render-at-once-in-tabs-they-reuse.md)).
- The router records a `srl:navigation` User Timing measure when the newest navigation
  settles. Its detail says how the navigation ended
  ([ADR-0163](0163-a-navigation-says-how-it-ended.md)), and a superseded navigation records
  none.
- The prerender loads each page to `DOMContentLoaded`, waits for that measure, then
  runs `settled()` on `<app-root>`. The origin serves the library's own `settled.js`, so
  the build and the tests share one definition of a finished render (ADR-0079).
- Each page reads the fallback's `<html lang>` as the visitor's only language.
- Every route is read before any document is written, so the fallback answers each
  navigation. A route's document is the fallback with the live `<app-root>` in place of
  the empty one and a head of its own (ADR-0153).
- A route fails the build when it isn't a plain path or starts with a name the build
  emits. It also fails when it redirects, fails its navigation, answers 400 or above,
  throws, renders a `<script>`, or doesn't settle within 30 seconds. The other routes still render, and
  the build names every route that failed (ADR-0151).
- `options.upstreams` forwards a page's reads, and `srl build --proxy` sets it
  (ADR-0149). `options.route` is an origin `route` hook for any other request beyond
  the artifact.
- Chrome is driven in `chrome-renderer.mjs`, which is one of two renderers the stage can use
  ([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)). Its `launchChrome` is
  the one the tests launch too.
  `puppeteer-core` and `chrome-launcher` are optional peers of `@srljs/cli`, loaded only
  when a build prerenders.

## Consequences

- Every document carries the fallback's import map because it starts from the
  fallback, so ADR-0144's one-map rule holds without a second write.
- A prerendered page sees an API only through `--proxy`. Without one, a route whose
  resolvers read an API fails its navigation.
- The route list is declared, because the project model holds no routes (ADR-0038). A command
  names the routes, or the application lists them and `--pages` asks for the list
  ([ADR-0167](0167-an-application-lists-its-own-pages.md)).
- A prerendered document is as old as its build, until `srl prerender` renders it again
  (ADR-0151). Takeover redraws live data.
- The build machine's clock and timezone reach the render. Its colour scheme doesn't,
  because each page prefers light (ADR-0162).
- A build that prerenders needs Chrome where it runs.
- An application without a router never records the measure, so a prerender of it
  times out and says that no router was attached.
- `/` is a route like any other, because the fallback has its own file
  ([ADR-0158](0158-the-fallback-has-its-own-file.md)).
- `--prerender` can't be combined with `--compose-from` or `--remote`. A composition
  keeps the documents its source report names and rewrites the map in each.
- A renamed measure must change `page-render.mjs` too, or every prerender times out.
