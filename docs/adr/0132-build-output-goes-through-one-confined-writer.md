# ADR-0132: Build output goes through one confined writer

- Status: accepted
- Date: 2026-10-07
- Affects: `cli/delivery/output-tree.mjs`, `cli/delivery/build.mjs`, `cli/delivery/release.mjs`, `cli/delivery/remote-release.mjs`, `cli/delivery/verify-release.mjs`, `cli/delivery/retention.mjs`, `cli/delivery/refresh-documents.mjs`, `cli/delivery/artifact-report.mjs`, `cli/delivery/template-html.mjs`, `cli/project-model/index.mjs`, `cli/scaffold/files.mjs`, `cli/scaffold/application.mjs`, `cli/scaffold/project.mjs`, `source/lib/core/remotes/manifest-policy.js`

## Context

The toolchain builds output paths from strings a project supplies, and each of them can lead
outside the output.

- A component's tag names its template file and a locale bundle's URL names its hash-named
  copy. The tag `x/../../` or the pattern `/i18n/{locale}.json?/../../x` leaves the stage.
- Publishing moves the directory `--out` names aside and deletes it. `srl build --out ..`
  would delete the project and its siblings, and `--out ~/Documents` the folder.
- `stat` follows links. A dangling link reads as absent, and a linked directory carries a
  write out of the project.

Composition writes the import map into `index.html`, and the map carries every asset URL
from each retained Remote release's descriptor. `release.json` is the one file a release
doesn't hash. An asset URL that holds `</script><script>` would become a classic script in
the shell's document, and it would run before the Remote's `requires` gate.

The template minifier parses source and output with parse5 6. That parser reads `<select>`
content by the rules from before customizable select, and drops a `<button>` or a `<div>`
there that a current browser keeps. Source and output lose the same element, so the proof of
equivalence passes.

Five alternatives lost.

- Refusing `--out` outside the repository would stop CI and the tests, which build into
  temporary directories. A marker file tells a build's directory from anyone else's without
  limiting where a build may go.
- Normalizing a path before the write would hide the bad input. A path that lands inside the
  root only after cleanup was written to leave it.
- Escaping only `</script` isn't enough, because `<!--` inside a script element also moves
  where the parser ends it. Escaping every `<`, `>` and `&` costs nothing, because
  `JSON.parse` returns the same value.
- An upgrade of parse5 changes every reader at once, which is the build, the checker and the
  project model. It needs its own decision.
- Shipping every template with a `<select>` as authored would leave out more than it has to.
  A `<select>` that holds options alone parses the same under both rules.

## Decision

`cli/delivery/output-tree.mjs` is the one module that writes build, release and scaffold
output.

- `within(root, path)` returns the path inside `root`. It refuses a path with an empty, `.`
  or `..` segment, a leading `/`, a backslash or a NUL.
- `writeWithin` and `copyWithin` refuse a write whose parent resolves outside the root
  through a symbolic link, or whose target is anything but a regular file.
- A symbolic link that points at nothing resolves to its target, so a directory created
  through it is checked where it would land.
- `createWithin` also refuses anything already at the path, a dangling link included.
  `entryWithin` reads what is there without following a link. The scaffolds admit every path
  through `entryWithin` before they write any, and create each file with `createWithin`.
  They refuse a new application or project directory when any entry already has its name.
- `replaceWithin` and `removeWithin` follow the same rule in a tree a server is reading. A
  reader gets the old file or the new one.
- `listFiles` lists every regular file, dot files included, and refuses a link or a special
  file. The build's inventory, release verification and retention read it.
- `admitOutput` refuses an output that holds the project or the home directory, with or
  without `force`. It replaces an existing directory only when that is empty or holds
  `artifact.json` at its top. `--force` admits any other directory. The `.previous` backup
  beside it follows the same rule, and admission runs again at publish.
- `embedJson` escapes `<`, `>`, `&`, U+2028 and U+2029. Both import-map writers use it. The
  build parses `index.html` again and requires the map's text to equal what it wrote, and
  report admission refuses an import map source that holds any of those characters.

These checks stand beside the writer.

- Composition, and a build given Remote reports, recompute each Remote's descriptor from its
  bytes. Every URL must sit below the Remote's base, every asset must be a file it
  published, every integrity must be that file's digest, and the entry must be among the
  assets.
- `admitPath` refuses a manifest URL that differs from its parsed form. `/api/../auth` and
  `/auth` reach one destination, and a reader that compares strings sees two (ADR-0133).
- The project model reports `project/invalid-tag` for a `defineComponent` tag the runtime
  would refuse, so the build stops before it names a file after the tag.
- The build refuses a locale bundle URL with a query, because it maps each URL to one file.
- The minifier counts each tag name's start tags in the source against the elements parse5
  built. A template where parse5 built fewer ships as authored.

## Consequences

- `srl build --out <dir>` fails when `<dir>` holds files and no `artifact.json`, unless
  `--force` is given.
- A manifest URL is written in its normal form, or the build and the runtime refuse it.
- Composition reads every Remote asset once more to recompute its digest.
- A scaffold reports `scaffold/unsafe-path` for a path that leaves the project through a
  symbolic link. A directory linked to another place inside the project works.
- An upgrade of parse5 past customizable select would retire the minifier's fallback.
