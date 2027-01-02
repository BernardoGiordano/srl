# ADR-0121: The install carries its own documentation

- Status: accepted
- Date: 2026-09-17
- Affects: `tools/delivery/package-docs.mjs`, `tools/checks/readme-check.mjs`, `tools/checks/dialect-reference.mjs`, `tools/checks/pack-check.mjs`, `source/lib/core/template/dialect.js`, `source/lib/core/template/expression-parser.js`, `source/package.json`, `cli/package.json`, `docs/reference/`, `docs/documentation.md`

## Context

The shipped source cites decision records by number. A person or an agent working from `node_modules` has the code and may never open the repository, so a citation has to resolve inside the install.

A reference page has the same duty. The runtime and the checker both read `dialect.js`, and a page written by hand can disagree with both.

Three alternatives lost.

- Links from the package READMEs to GitHub reach the default branch, which describes the next version, and they need a network.
- A docs package, or a pointer from one package into the other, depends on how the package manager lays out `node_modules`. Both packages cite records.
- A hand-written reference page beside `dialect.js` is closer to the code, but nothing fails when the two disagree.

## Decision

`npm run package` copies `docs/` into both packages and writes an `llms.txt` index at each package root, from the tables in `docs/README.md` and the records in `docs/adr/`. Both `files` lists name them. The copies are build output and are not committed.

- The copy is refused when a relative link leaves the package or names a file the package lacks. It is also refused when `docs/README.md` doesn't list a guide or reference page, because the index would miss it. `npm run package:check` fails when a copy is stale.
- The packaged-install probe (ADR-0098) checks each installed package for its index, for every relative link in its pages, and for every record the package cites.
- The pages in `docs/reference/` carry generated blocks. The dialect page prints the tables `dialect.js` holds. It shows the rules that live in code by running sample spellings through the dialect's own functions, so the page states the parser's verdict. `npm run docs:check` fails when a generated page drifts.

## Consequences

- An agent in `node_modules/@srljs/cli` resolves `ADR-0072` to a file in that package, at the installed version.
- Each tarball grows by the size of `docs/`, and the two copies are identical.
- A page can't link to source outside `docs/`. It names the file in prose or links to the repository by URL.
- The sample spellings are written by hand, so a new construct reaches the dialect page only when somebody adds a sample.
- The `Start here` pages ship under `Optional` in `llms.txt`, because they describe the repository.
- Reopen this if a docs site replaces the shipped copy as the place readers go, or if the tarball size starts to matter.
