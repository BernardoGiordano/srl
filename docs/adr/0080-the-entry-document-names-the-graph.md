# ADR-0080: The entry document names the graph

- Status: accepted
- Date: 2026-08-28
- Affects: `cli/delivery/document-head.mjs`, `cli/delivery/build.mjs`, `cli/test/document-head.test.mjs`

## Context

The checked-in `index.html` is a development document. It loads the browser Tailwind build,
which compiles the stylesheet again for every visitor and may need `'unsafe-eval'`, which
the production CSP doesn't allow. An edit made by hand before each deploy and undone after
it would one day be committed by accident.

A cold start also finds its own dependency graph one round trip at a time. The browser
fetches the document, then the entry chunk, then the manifest, then the root module, then
what that module imports. The build knows the whole graph and writes it to `artifact.json`.
It can't name a chunk while Vite transforms the document, because that runs before any chunk
exists.

Two alternatives lost.

- Vite's own `modulePreload` hints the static closure of the HTML entry. It knows nothing of
  `app.manifest.json`, and it can't know that the entry's dynamic import of the root module
  is always taken. The document's contents would also follow the engine's version.
- One transform after the chunks exist would fail late. The removal proves that `index.html`
  has the shape an artifact expects, and that should fail before a bundle is made.

## Decision

The production document is derived from the checked-in one and never edited by hand. Two
steps write it.

- `productionHtml` in `build.mjs` runs first and removes what only development needs. That
  is the browser Tailwind build and its input, the collection's stylesheets, the development
  import map, comments, and every node marked `data-artifact="source-only"`.
- It counts each node it expects, and a wrong count fails the build. A page without its
  stylesheet still answers 200, so a smoke test would pass it.
- `document-head.mjs` runs once the graph exists and writes hints ahead of the entry's
  script. It is pure and takes the report's `entry`, `chunks` and `security`, so a test
  needs no build.

The hints come in the order the browser should begin them.

1. `preload as=fetch` for `/app.manifest.json`, which startup always reads.
2. `modulepreload` for the entry chunk's static closure, which the browser needs before it
   may evaluate the entry.
3. `modulepreload` for the entry chunk's dynamic imports and their static closures. That is
   the root module, which every start imports. The chunk with the rules for a rendered page
   is left out (ADR-0169).

These rules hold for every hint.

- A `modulepreload` repeats the digest the import map pins for that URL. Under other
  integrity metadata the browser would fetch the file twice.
- Each hint carries `crossorigin`, because a module script and a same-origin `fetch()` both
  use CORS mode. The browser hands the answer to a hint without it to neither of them.
- A hint moves a transfer and nothing else. `runtime.js` still imports the root module
  dynamically, because a static import would evaluate it before startup's own steps.
- No route chunk is hinted. The fallback answers every URL, and hints for every route would
  cost the whole application's bytes. A prerendered document answers one route and names its
  files ([ADR-0153](0153-a-prerendered-document-has-its-own-head.md)).
- No locale bundle is hinted, because the visitor's preference and languages choose it
  ([ADR-0083](0083-a-locale-bundle-is-hash-named-and-immutable.md)).
- `modulePreload` is false in both of the build's Vite configurations.

## Consequences

- An edit to an application's `<head>` can fail its build.
- The manifest, the entry's static closure and the root module transfer at once. An entry
  chunk that only re-exports still costs a request, and no longer a round trip of its own.
- Every application gets this, and none configures it.
- The document grows by one `<link>` with a 64-character digest for each chunk. That is the
  wrong trade only where a round trip costs nothing.
