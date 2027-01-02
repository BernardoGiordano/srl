# Contributing

Use Node.js 22 or newer. Install development dependencies and run the
repository checks before opening a change.

```bash
npm install
npm run check
```

The application itself can run without an install. The browser loads committed
source and the runtime files in `source/lib/vendor/`. The install supplies
type checking, lint, tests, packaging, and benchmarks.

## Checks while editing

Run the narrow check for the files you changed, then `npm run check` before
pushing.

| Change | Check |
|---|---|
| JavaScript or JSDoc | `npm run typecheck && npm run typecheck:compat && npm run lint` |
| Component template or public members | `npm run templates:check` |
| Tool or language server | `npm run test:tools` |
| VS Code launcher | `npm run test:editors` |
| Import map, manifest, dependencies, or message keys | `npm run verify` |
| Generated documentation | `npm run docs:check && npm run docs:adr` |
| Browser behavior | `APP=example npm test` |
| Package contents | `npm run package && npm run pack:check` |

`npm run typecheck` runs TypeScript 7 in half a second. `npm run typecheck:compat` runs the
TypeScript 6 that `srl check types` uses, in about four. One can refuse a type the other
accepts, so `npm run check` runs both.

The [getting-started guide](docs/getting-started.md) explains the main commands.
The [performance guide](docs/guide/performance.md) explains the separate
benchmark gate.

## Code boundaries

`source/lib/core/` does not import authentication or application code.
`source/` does not depend on the example or repository tools.
`npm run verify` enforces these rules. The
[architecture map](docs/architecture.md) shows the dependency direction.

`source/package.json` declares browser mounts, import prefixes, bundles, and
vendored dependencies. The generated import map and the root TypeScript paths
must agree with it. Update the declaration and run the verifier when adding a
published module.

`cli/commands/table.mjs` declares what each command of `srl` takes, and
`commandLine()` beside it is the one reader of `process.argv`. Declare a flag
there before you use it, then run `npm run docs:write`. A tool in `tools/` hands
`commandLine()` its own declaration.

`exports` in `cli/package.json` names the modules of the CLI a project may import, each with
the declaration `npm run package` writes from its JSDoc. Add an entry there before a guide
tells a reader to import another one.

Keep JSDoc types beside JavaScript. A source comment should explain a local
rule or surprising choice. Put a longer decision and its tradeoffs in
[an ADR](docs/adr/), then cite its number near the code. Start from the
[template](docs/adr/0000-template.md) and run `npm run docs:adr:write` after
adding a record.

## What belongs in the collection

A shared element depends only on library modules or other shared elements.
It receives content through properties, attributes, or projection. Its
interaction text comes from standard keys, while application-specific labels
come from the caller. Pages, routes, and application services stay in the
application.

## Tests

Browser suites use Chrome and the real DOM. The application tests replace
HTTP at their boundary. Use the shared settling helper and manual clock
rather than timing guesses. [Writing tests](docs/guide/testing.md) has the
test conventions.

The library and collection suites run beside the example's, as more `files`
in the root `web-test-runner.config.mjs`. Keep framework fixtures under
`source/lib/test/fixtures/`, because the library suite must run with any
application mounted at `/`. `APP=<name> npm test` runs another application's
suite.

The [cross-browser journey](docs/guide/browser-support.md) has one entry for each
engine, in `ENGINES` in `cli/test/support/journey/engines.mjs`, and one definition of
each step, in `journey.mjs` beside it. Steps press keys and read observable page state,
and never call component methods. Record a run after changing either.

`cli/test/renderer-parity.test.mjs` renders the collection in Chrome and in
Node. A new element, or a new input of one, needs a state in
`cli/test/fixtures/artifact-parity`, and the suite names the one it misses.

`npm run conformance` installs the packed packages into fixture projects and drives an
installed VS Code. With `-- --webstorm` it also covers WebStorm's session scenarios, which
need a local licensed IDE. CI runs the VS Code half. `--report <path>` writes the result as
Markdown.

## Pull requests

Describe the behavior changed, the checks run, and any measurement behind a
performance claim. Keep a change focused enough that its tests and reasoning
can be reviewed together.

## Releasing

`@srljs/core`, `@srljs/cli` and both editor extensions release together at one
version. Each release's notes are on its GitHub release.

The maintainer publishes by hand. The `release` and `editors` workflows are disabled. They
publish on a pushed `v*` tag, and name the secrets they need.

Report security issues as [SECURITY.md](SECURITY.md) describes.
