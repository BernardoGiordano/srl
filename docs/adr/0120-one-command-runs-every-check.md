# ADR-0120: One command runs every check

- Status: accepted
- Date: 2026-09-17
- Affects: `cli/checks/`, `cli/diagnostics/catalog.mjs`, `cli/project-model/`, `cli/language-server/service.mjs`, `cli/delivery/build.mjs`, `tools/checks/verify-deps.mjs`

## Context

An agent or a person needs one answer about one change. Separate commands give separate answers in separate shapes, and the caller has to know all of them.

A code that covers several refusals is too coarse to act on. An editor fix then has to match the message text, and rewording the message breaks the fix without failing a test.

Three alternatives lost.

- An npm script that runs the commands in a row keeps one output shape and one process startup per command.
- Spawning `tsc` returns text. TypeScript is already a dependency of the CLI, and its compiler API returns diagnostics as values.
- One dialect code with a sub-kind field would add a field that one check needs. ADR-0072 puts that in the code.

## Decision

`srl check` runs five subjects in one process, `project`, `types`, `templates`, `importmap` and `messages`. It returns one `Diagnostic[]` ordered by application, and naming subjects narrows the run. Each application's project model is read once and shared.

- The type check builds one program from the root `tsconfig.json` and reports `types/ts<number>`. It doesn't share the template checker's program, because that one relaxes the unused-name rules for generated code.
- A code names one problem. Every finding of the project model is a `Diagnostic` with a `project/` code.
- `cli/diagnostics/catalog.mjs` holds one sentence per code, and `srl check --codes` prints it. A test fails when a check reports a code the catalogue lacks, and when the catalogue holds a code no check reports.
- The core expression parser throws an error that carries the code, so a refused binding has the same code in the browser and in the checker.
- The editor's `uses` quick fix answers `templates/missing-use`.
- `srl build` runs `project` and `templates` and refuses on any error, because those two decide whether the artifact's pages render. The type check also covers suites and tools, and the build resolves the import map by itself.

## Consequences

- An agent edits, runs `srl check --json` and reads codes.
- `srl build` needs a `tsconfig.json` at the repository root, which `srl new` writes.
- A full run builds two compiler programs. If that gets slow, sharing parsed source files between them comes first.
- Reopen this if a check needs a `Diagnostic` field beyond its code and message, or if one code starts to cover two problems.
