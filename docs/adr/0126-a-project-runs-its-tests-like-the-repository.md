# ADR-0126: A project runs its tests the way the repository does

- Status: accepted
- Date: 2026-10-06
- Affects: `cli/testing/web-test-runner.mjs`, `web-test-runner.config.mjs`, `cli/scaffold/project.mjs`, `cli/package.json`, `tools/checks/verify-deps.mjs`, `tools/checks/pack-check.mjs`, `tools/fixtures/installed-layout.mjs`, `example/test/`, `docs/guide/testing.md`

## Context

`@srljs/core/testing/harness.js` is no use to a project whose test runner can't resolve the application's URLs. The runner serves the project root, where the library sits under `node_modules`, and a deployed page sees it at `/lib/`.

Two alternatives lost.

- An `srl test` command would wrap the runner and hide its configuration. The CLI would also depend on `@web/test-runner` for every project, tested or not.
- A copy of the configuration in the scaffold would be one more copy of the mount table, free to drift from the one every srl origin uses.

## Decision

`testRunnerConfig({ app })` in `cli/testing/web-test-runner.mjs` returns a `@web/test-runner` configuration, and this repository's own configuration calls it too.

- It rewrites each URL with `resolveMount` from `cli/origin/` (ADR-0075). The library's mounts come from `cli/layout.mjs`, and the application's routes come from its top-level entries, so a new file at the application root resolves without an edit.
- The test page carries the application's import map, enforces Trusted Types for the library's policies, and maps the harness under the name `exports` gives it. A test in `example/` imports the harness by that name, as a consumer's does.
- `@web/test-runner` is an optional peer, so a project without browser tests installs no browser tooling. The preset loads its default reporter from the project's install and nothing else.
- `srl new` writes the configuration, a `test` script and one test. The packaged-install probe runs them.

ADR-0131 says which requests the runner answers.

## Consequences

- A consumer's first test runs with no configuration of their own.
- The preset is the one place that knows how a test page differs from a deployed page.
- The probe needs Chrome, as the repository's own browser suites do.
- `srl generate app` writes no test, because the project's configuration names one application. A second application adds a `files` glob or a configuration of its own.
- Reopen this if a second runner becomes supported, or if the CLI starts launching browsers for another reason.
