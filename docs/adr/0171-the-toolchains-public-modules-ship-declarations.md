# ADR-0171: The toolchain's public modules ship declarations

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/package.json`, `tools/delivery/package-types.mjs`, `tools/checks/pack-check.mjs`, `cli/server/host.mjs`, `cli/origin/types.d.ts`, `tsconfig.json`

## Context

The documentation tells a reader to import seven modules of `@srljs/cli`, such as
`server/host.mjs` for a server and `testing/web-test-runner.mjs` for a test configuration.
The package shipped their JavaScript alone. tsc reads a module under `node_modules` for its
JSDoc but not the modules it imports, so a strict project got 15 errors from inside
`server/host.mjs`, 13 from `server/renderer.mjs` and 63 from `delivery/build.mjs`.
`@srljs/core` had the same problem and ships declarations (ADR-0066).

Four alternatives lost.

- **A hand-written declaration for each module.** It says the same as the JSDoc, and nothing
  compares the two.
- **A declaration beside each module.** tsc prefers a `.d.mts` to the `.mjs` it describes, so
  this repository would stop checking the module itself.
- **Declarations of the whole toolchain.** A reader would be offered every function two
  modules share, and a change to one would look like a change to the package.
- **`typesVersions` instead of `exports`.** tsc alone reads it, and the core uses `exports`.

## Decision

`exports` in `cli/package.json` names the public modules. Each has a `types` condition that
points into `dist/types/`, and a `default` that is the module. A last entry, `./*`, keeps
every other file reachable by its path, as it was before the map existed.

`npm run package` writes the tree from the JSDoc. It holds the declarations of the public
modules and the ones they name.

- An export marked `@internal` is left out, and so is an import only that export needed.
- A declaration may name `node:` modules and the packages `cli/package.json` depends on or
  names as peers.
- The declarations of `server/host.mjs` and `server/renderer.mjs` name `origin/types.d.ts`
  and nothing else of the toolchain. They typecheck in a program without the DOM.

`npm run pack:check` installs the package and typechecks, under `strict`, every module the
README and the guides name and every sample that imports one. It also adds a server to the
scaffolded project and runs `srl check` over it.

## Consequences

- A page that tells a reader to import another module of the CLI fails `pack:check` until
  `exports` names its declaration.
- The declarations of `delivery/build.mjs` and `delivery/artifact-report.mjs` name the core's
  manifest types, which need the library's `tsconfig.base.json`.
- The tree adds 68 KB to the unpacked package, and the build of it takes 2 seconds.
- Go-to-definition on a public module lands in its declaration.
- Every file of the CLI stays importable by its path. Closing `./*` would be a breaking
  change.
