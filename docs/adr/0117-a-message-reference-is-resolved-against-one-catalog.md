# ADR-0117: A message reference is resolved against one catalog

- Status: accepted
- Date: 2026-09-12
- Affects: `cli/message-catalog/`, `cli/checks/message-check.mjs`, `cli/project-model/parse.mjs`, `tools/checks/verify-deps.mjs`, `cli/language-server/service.mjs`

## Context

Comparing locale files with each other finds a key that was renamed in one language. It can't find the failure a user sees. `t('orders.titel')` passes every such comparison and renders `orders.titel` in every language, because no bundle has the key and nothing asks the source.

The repository verifier, an installed application and the editor all need the answer, and each would otherwise interpret a catalog by itself.

Four alternatives lost.

- A catalog format with its own extractor, such as `.po`, would make extraction trivial. A translator now opens a nested JSON file with comments in it and reads sentences, and that would go.
- A provider interface for translations would have one implementation on each side. The command line and the editor are the two adapters, and they are enough.
- Refusing a build for a key that no source names would get the rule switched off. A key may be one release ahead of its screen, and people also write bundles by hand.
- A regular expression beside the project model would read the same source a second time.

## Decision

`cli/message-catalog/` is the only module that interprets a catalog. It reads the bundles the manifest registers, flattens each one as the runtime does, keeps the position of every key and resolves a reference by the runtime's rule. The verifier, `srl check messages` and the language server are adapters over it.

- The project model records each `t()` and `standardText()` call while it parses a module, so one parse answers this too (ADR-0038). Templates are read with the checker's markup parse and the dialect's expression grammar.
- A reference that no bundle answers is an error. A catalog entry that no source names is a warning, and any dotted string in the source counts as naming it. A wrong answer costs more in the first case, so the two rules read different evidence.
- A computed key such as `t('billing.view.' + name)` claims every entry under its prefix. It is reported, and its entries are not called unused, because no check can say which of them it reaches.
- The shell's bundle answers for every file, because its translations load at startup. A remote's bundle answers for that remote's directory. A shell key that only a remote answers would render raw until the remote loads.
- `srl check messages --write` adds each missing key beside its siblings in the default-locale bundle, with the key as its message. It never deletes, and it leaves every other line alone.
- Test files and vendored files are skipped. A suite asks for keys it has left undeclared on purpose, and a minified module's `t` is a different function.

## Consequences

- The verifier keeps one message rule of its own. `ui-nav` asks for `nav.<name>` for each remote in the manifest, and no source names that key.
- The editor checks a reference against the saved bundles as it is typed. It doesn't ask whether an entry is unused, because one file can't answer that.
- The `{name}` grammar is stated twice, because `i18n.js` can't load in Node without an import map. `cli/test/message-catalog.test.mjs` holds the two to each other.
- Reopen this for a key nobody can know before runtime, such as a code a server sends. The next step would be a manifest entry that names the families an application resolves at runtime.
