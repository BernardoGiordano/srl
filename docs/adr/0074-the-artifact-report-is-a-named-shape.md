# ADR-0074: The artifact report is a named shape, written and read in one place

- Status: accepted
- Date: 2026-08-27
- Affects: `cli/delivery/artifact-report.mjs`, `cli/delivery/build.mjs`, `cli/delivery/release.mjs`, `cli/delivery/remote-release.mjs`, `cli/delivery/verify-http.mjs`, `cli/server/host.mjs`, `tools/benchmark/run.mjs`

## Context

Every delivery tool reads `artifact.json`. `srl build` writes it beside the bytes. A release
is prepared from it, a live origin is verified against it, a host serves by it, a
composition makes one from another, and the benchmark measures what it describes.

Tools that each checked the document on their own would check different fields. A report
could pass one and fail another, and neither would say why.

A `types.d.ts` beside the writers lost. It declares the shape and owns nothing, so each
reader would still parse the document by hand.

## Decision

`cli/delivery/artifact-report.mjs` owns the shape.

- `writeReport` is the only writer and `readReport` the only reader. `parseReport` is the
  pure part between them, so a suite asserts the contract without running a bundler.
- Both directions validate, so a build can't publish a report its readers would reject. The
  document's own consistency is checked here once. The CSP has to admit the import map's
  hash, `templates.count` has to match the file list, and the inventory must not list
  `artifact.json` itself.
- The type is a discriminated union. A shell report carries `documents`, `shared`, `remotes`
  and `security`. A Remote report carries `kind: 'remote'`, its `name`, its publication
  `base` and its transport descriptor. `isRemoteReport` tells them apart.
- The transport descriptor is the runtime's own `RemoteDescriptor` without `mount`,
  `requires` and `grants`, which are the shell's to decide.
- Every report carries `REPORT_VERSION`, which is 2. The number moves when the shape does,
  and it is checked before any field. A report of another version is refused, and the
  message says which versions don't match and what to build or upgrade.
- A shell and a Remote share the number, because one module admits both.
- Nothing converts an old report, because an old shell artifact lacks the fallback file the
  shape names.
- Release policy stays out of the shape. A build may have no commit behind it and a release
  may not, so `release.commit` can be null here. `release.mjs` and `remote-release.mjs`
  require a full one.

## Consequences

- A field is added once, and every consumer sees it as a typed property.
- A Remote built by an older srl has to be built again, even when only the shell's half
  changed. A change of shape that kept the number would fail on whichever field comes first,
  which tells its reader nothing about what to do.
- `release.json` is another document and counts its own versions, so raising this number
  never blocks a rollback. `parseReport` recognizes one and doesn't advise building it
  again. `verify-release.mjs` admits it by hand.
- Reopen this if the report grows a field that only one consumer reads, or if `parseReport`
  needs an option that relaxes a rule for one caller.
