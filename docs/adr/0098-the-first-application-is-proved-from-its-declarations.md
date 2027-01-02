# ADR-0098: The installed shape is proved by a real install of declared dependencies

- Status: accepted
- Date: 2026-09-09
- Affects: `tools/fixtures/installed-layout.mjs`, `tools/checks/pack-check.mjs`, `tools/conformance/fixture.mjs`, `cli/scaffold/project.mjs`, `cli/delivery/build.mjs`, `cli/README.md`

## Context

A consumer's arrangement differs from this repository's. Both packages are real directories under `node_modules`, the project is the working directory, and npm resolves only what the project declares. That difference has broken the build. The import map resolver skipped every importer under `node_modules`, which is right while the library is a sibling directory and wrong once it is installed. No check that runs in the checkout can see it.

Three alternatives lost.

- A simulated layout extracts the tarballs and links every other package from the checkout. An undeclared package then resolves by accident, and an invalid peer range goes unnoticed.
- Linking the two srl packages into the probe defeats it. Node resolves a symlink to its target, so every test for an installed package answers no.
- Tailwind as a dependency of `@srljs/cli` would give the application a transitive compiler. The stylesheet and its Tailwind version belong to the application, and the compiler decides how its source is read.

## Decision

`tools/fixtures/installed-layout.mjs` packs both workspaces and hands the tarballs to a real `npm install`. Nothing is copied or linked from the checkout's `node_modules`. The packaged-install probe and the editor conformance run both use it.

- The manifest is the one `srl new` writes (ADR-0122). The install refuses a manifest that pins any version this checkout does not prove.
- Every step runs through the installed bin with `npx --offline --no-install`, so a missing bin is a refusal and never a download. A scaffold imported from the checkout would find the library beside `cli/` and paste that import map.
- `npm install` keeps npm's default cache policy. `--offline` fails on CI, where `npm ci` caches tarballs and no packuments. `--prefer-offline` trusts packuments cached months ago, so a release that needs a newer dependency finds no match.
- `npm run pack:check` runs the probe, and `npm run check` includes it.
- The build reports a missing Git commit as a diagnostic of its own, because an artifact records the commit it was built from.

## Consequences

- One declared dependency set proves npm's peer resolution, the transitive layout, the published files, the local bin and the first production build.
- The probe needs `npm run package` to have run, and it needs the registry.
- The two srl packages come from local tarballs, because unpublished bytes can't come from the registry. Publication itself is not proved here.
- Reopen this if another package manager becomes a supported way to install.
