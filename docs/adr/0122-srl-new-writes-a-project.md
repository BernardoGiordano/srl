# ADR-0122: `srl new` writes a project, and `srl generate` adds to one

- Status: accepted
- Date: 2026-09-17
- Affects: `cli/scaffold/`, `cli/package.json`, `tools/fixtures/installed-layout.mjs`, `tools/checks/pack-check.mjs`, `tools/checks/verify-deps.mjs`, `tools/conformance/`, `cli/README.md`, `README.md`

## Context

An application is a set of files that each satisfy a contract the toolchain enforces later. The document needs the facts the production HTML transform reads (ADR-0080). Its import map has to match the library's published fragment, or the page is blank. The manifest has to pass the library's admission policy. The build needs at least two JavaScript chunks. A person who writes those files by hand learns of a mistake from a failed build or an empty page, and written instructions drift from the contract.

A project needs more than an application. It needs exact versions of the packages it builds with, scripts, a `.gitignore`, and notes that tell a coding agent how to verify a change.

Five alternatives lost.

- A `create-srl` package would be a third package to release with the pair, and it would only shorten `npx @srljs/cli new`.
- A command that adds project files when they are missing behaves differently depending on what the directory holds. It also needs the CLI installed first, and installing the CLI is the step that needs the pins.
- Running `npm install` from `srl new` needs the network, picks the package manager, and takes the install away from the packaged-install probe.
- The smallest application that runs skips `startApplication` and the router. Its manifest and its locale bundle are then files nothing reads, and adding a first route means rewriting `main.js`.
- A `--force` flag would overwrite source files a person owns, and nothing could undo it.

## Decision

`srl new <project>` writes a new directory with `package.json`, `.gitignore`, `AGENTS.md`, `tsconfig.json`, `web-test-runner.config.mjs` and an application at `<project>/web/` with one test. `--app` renames the application. The command installs nothing and doesn't run Git. `srl generate` adds to an existing project.

- `package.json` pins `@srljs/core`, `@srljs/cli`, the Tailwind packages, the types and the test runner exactly. It declares `dev`, `check`, `build`, `preview` and `test`. The tool versions sit in `scaffold.devDependencies` in `cli/package.json`, and `npm run verify` reports `deps/scaffold-drift` when one differs from the repository's lockfile.
- The application boots the way a real one does. `main.js` calls `startApplication`, the root element attaches the router, and the one route loads the home page lazily. The page, the build or a check reads every file the scaffold writes.
- Each scaffold has a pure function from facts to file contents, and an adapter that finds the facts and writes. A test can then assert the contents without a build.
- The adapter finds every fact that depends on the install. The import map is the library's published fragment, the integrity hash comes from the bytes in the package, and the URLs come from the library's manifest.
- Under npx the CLI runs from npx's cache and the new project has installed nothing, so the stylesheet imports point at `<project>/node_modules/@srljs/core`. `srl generate app` points at the package the current project installed.
- `srl generate component <[dir/]tag>` writes a module and its template, and `--styles` adds a scoped stylesheet (ADR-0119). It refuses an invalid or reserved tag, and a tag the project model already knows.
- A scaffold refuses an existing file or directory before it writes anything. An existing application directory is refused whole, because a merge would leave a shape nobody described. `srl generate app` keeps an existing `tsconfig.json` and says which `include` entry to add.
- A name that `cli/layout.mjs` never reads as an application, such as `dist`, is refused, because nothing would build it.
- Scaffold findings use `scaffold/*` codes. They are not `srl check` codes, so the catalogue doesn't list them (ADR-0120).

`tools/checks/pack-check.mjs` writes no application of its own. It runs `srl new` from an installed CLI, generates a component, commits with `git add .`, and runs the scaffolded scripts (ADR-0098). The command an adopter runs first is the command under test.

## Consequences

- The quickstart is four commands, `npx @srljs/cli@<version> new my-app`, `cd my-app`, `npm install` and `npm run dev`.
- A change to the HTML contract, the manifest policy or the published tsconfig base breaks the scaffold inside `npm run check`.
- The first `npm run build` needs a Git commit, and `srl new` says so when it finishes.
- A Tailwind upgrade here fails `npm run verify` until `scaffold.devDependencies` follows it.
- The scaffolded manifest carries `$schema` and one `i18n` section, because a plain application may omit the host sections (ADR-0010).
- Reopen this if another package manager becomes a supported install path, or if `srl new` has to write into an existing directory.
