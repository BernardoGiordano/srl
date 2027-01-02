# ADR-0171: The toolchain's public modules ship declarations

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/package.json`, `tools/delivery/package-types.mjs`, `tools/checks/pack-check.mjs`, `cli/server/host.mjs`, `cli/origin/types.d.ts`, `tsconfig.json`

## Context

The documentation tells a reader to import some modules of `@srljs/cli`, such as `server/host.mjs` for a server and `testing/web-test-runner.mjs` for a test configuration. tsc reads a module under `node_modules` for its JSDoc but not the modules it imports, so a strict project gets errors from inside the package. `@srljs/core` ships declarations for the same reason (ADR-0066).

Four alternatives lost.

- A hand-written declaration for each module repeats the JSDoc, and nothing compares the two.
- A declaration beside each module would stop this repository from checking the module itself, because tsc prefers a `.d.mts` to the `.mjs` it describes.
- Declarations of the whole toolchain would offer a reader every function two modules share, and a change to one would look like a change to the package.
- `typesVersions` is read by tsc alone, and the core uses `exports`.

## Decision

`exports` in `cli/package.json` names the public modules. Each has a `types` condition that points into `dist/types/` and a `default` that is the module. A last entry, `./*`, keeps every other file reachable by its path.

`npm run package` writes the tree from the JSDoc. It holds the declarations of the public modules and the ones they name.

- An export marked `@internal` is left out, and so is an import only that export needed.
- A declaration may name `node:` modules and the packages `cli/package.json` depends on or names as peers.
- The declarations of `server/host.mjs` and `server/renderer.mjs` name `origin/types.d.ts` and nothing else of the toolchain. They typecheck in a program without the DOM.

`npm run pack:check` installs the package and typechecks, under `strict`, every module the README and the guides name and every sample that imports one. It also adds a server to the scaffolded project and runs `srl check` over it.

## Consequences

- A page that tells a reader to import another module of the CLI fails `pack:check` until `exports` names its declaration.
- The declarations of `delivery/build.mjs` and `delivery/artifact-report.mjs` name the core's manifest types, which need the library's `tsconfig.base.json`.
- Go-to-definition on a public module lands in its declaration.
- Every file of the CLI stays importable by its path. Closing `./*` would be a breaking change.
