# ADR-0097: An installed editor is proved by installing it

- Status: accepted
- Date: 2026-09-09
- Affects: `tools/conformance/`, `tools/fixtures/installed-layout.mjs`, `.github/workflows/editors.yml`, `editors/vscode/`, `editors/webstorm/`

## Context

The editor plugins are the only things here that a user installs and never imports. Packaging proves that a plugin bundles, and the Plugin Verifier proves that it loads. The plugin suites replace the editor with a mock, so they can't fail when an installed extension does not activate, when a setting is misspelled, or when a provider never reaches the server.

Three alternatives lost.

- `@vscode/test-electron` runs one VS Code extension's tests. This list describes what every srl editor client must do, and a harness per editor would put it inside one editor's test framework.
- A headless entry point in the WebStorm plugin would let it answer the language scenarios. It would also ship a test-only command to every user, to cover a server that VS Code already drives.
- Asserting the text of a notification is impossible from outside. Neither editor has an API that reads one, so the messages stay asserted in the plugin suites.

## Decision

`tools/conformance/` holds one list of scenarios as data, and each editor is an adapter over it.

- `fixture.mjs` builds four projects. Two have srl installed, one declares srl without installing it, and one never asked for it. The installed pair comes from the packed tarballs and `srl new` (ADR-0098).
- The VS Code adapter downloads the oldest version `engines.vscode` admits and the current stable one. It installs the packed extension into a fresh profile and asks the editor's own providers from inside the extension host.
- The WebStorm adapter installs the packed plugin and opens each project in the IDE. It answers the session scenarios and reports every language scenario as `unavailable`, because nothing outside the IDE can ask it for a completion. It uses the IDE's own configuration directory, where the licence is.
- Session evidence is the list of running processes. A window that serves a folder has one language server for it, and a second one is a leak.
- Each run writes one table over every editor it reached, so a gap shows.
- CI runs the VS Code adapter. WebStorm needs a licensed IDE and runs locally with `npm run conformance -- --webstorm`. Neither is part of `npm run check`, because a contributor can't be asked to download an editor.

`editors/vscode/session.cjs` scopes each folder's providers with an absolute glob. A `RelativePattern` is lost when the language client sends it through the protocol, and every folder's providers then claim every folder's files. A rename in one project would edit another.

## Consequences

- The editor archives are not integrity-checked. A run drives them, and none of their bytes ship.
- The WebStorm run sets `idea.trust.all.projects` in its own properties file, because no script can answer the trust dialog. It applies to the fixture projects and never to the IDE somebody works in.
- Reopen this if an installed IntelliJ IDE can be asked for a completion from outside, or if WebStorm's language coverage becomes worth a headless entry point.
