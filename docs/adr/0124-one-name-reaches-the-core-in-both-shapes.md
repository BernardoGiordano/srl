# ADR-0124: One name reaches the core in both delivery shapes

- Status: accepted
- Date: 2026-10-06
- Affects: `source/package.json`, `source/lib/srl-core.js`, `source/lib/importmap.json`, `source/tsconfig.base.json`, `source/tsconfig.source.json`, `cli/package/entry.mjs`, `cli/package/interface.mjs`, `cli/project-model/parse.mjs`, `cli/project-model/index.mjs`, `cli/delivery/build.mjs`, `cli/scaffold/`, `tools/delivery/package-bundle.mjs`, `tools/checks/verify-deps.mjs`, `source/components/internal/`

## Context

A bundler reaches the core as `@srljs/core`, through `exports`. A browser with an import map
can also reach each module by a deep path, such as `@core/elements/component.js`. An
application that mixed a bundle with deep paths through a bundler would load two copies of
the library, with two element registries.

An entry module loads every module behind it in development. Measured on a generated
application, that is 50 scripts instead of 30, and the first render comes at the same time
because they load in parallel. The production build drops nearly all the unused code, and
the payload grows by about 1% of its raw bytes.

Two alternatives lost.

- With two spellings, every guide would have to pick one audience.
- An entry for the component bundle too would register every component on every page,
  because loading a component module defines its tag. The build would keep all of them.

## Decision

- `srl.bundles.<name>.entry` names a source entry module. The core bundle declares
  `lib/srl-core.js`. `cli/package/entry.mjs` writes it from the same door as
  `dist/srl-core.js`, and it re-exports from the modules the deep paths load.
  `npm run importmap` writes it, and `npm run verify` fails when it is stale.
- The published import map maps `@srljs/core` to that entry, so the name and a deep path
  reach the same module instance. `srl check importmap` asks every application for it.
- Every reader of the import map follows the entry. `srl build` resolves `@srljs/core`
  through the application's map and never through `exports`. The project model resolves each
  name imported from the entry to the module that declares it, so both spellings read the
  same.
- Both tsconfig tables map `@srljs/core`. The published one names the declaration barrel,
  and the repository's one names the entry.
- The scaffold and the guides import the core as `@srljs/core`. Deep paths stay valid.
- Components keep their paths in an import map, and `@srljs/core/components` in a bundler.
- The component bundle offers `configureCollectionText`, the one name of
  `components/internal/` an application calls. The other helpers there are marked
  `@internal`.

## Consequences

- An import map without `@srljs/core` makes `srl check importmap` report
  `importmap/missing-specifier` until the fragment is pasted again.
- The example keeps its deep paths.
- Types declared in hand-written `types.d.ts` files are in neither barrel, so a type such as
  `RouteDef` is imported from its deep path.
- Reopen this if the development cost grows with the library, or if a component entry
  becomes possible without registering every component.
