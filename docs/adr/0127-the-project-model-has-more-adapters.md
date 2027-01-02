# ADR-0127: The project model has more adapters than the editor

- Status: accepted
- Date: 2026-10-06
- Affects: `cli/project-model/`, `cli/mcp/server.mjs`, `tools/delivery/package-elements.mjs`, `tools/checks/readme-check.mjs`, `tools/checks/pack-check.mjs`, `source/package.json`, `docs/reference/components.md`

## Context

The project model knows every element's inputs, attributes, events and projection names. Storybook, IDE plugins and agents want the same facts, and each reads a format of its own.

Two alternatives lost.

- A separate analyzer for the Custom Elements Manifest would read the source a second time and disagree with the checker about what an element offers.
- An MCP server that shells out to `srl check --json` would parse its own output and start a process per call.

## Decision

Each reader gets an adapter over the model.

- `srl model --json` prints `projectIndex()`, which carries a `schemaVersion`. The version changes when a field is removed or changes meaning. An added field keeps it.
- `cli/project-model/custom-elements.mjs` writes a Custom Elements Manifest. `srl model --custom-elements` prints an application's own elements. `npm run package` writes the library's to `custom-elements.json`, which the package's `customElements` field names.
- `docs/reference/components.md` is generated from the model, and `npm run docs:check` fails when it drifts.
- `srl mcp` serves the check runner, the catalogue, the model and the shipped documentation over stdio, all in process. Each answer is structured content with the same JSON as text. Stdout carries protocol messages and nothing else.

The packaged-install probe reads the manifest, runs a check and reads a guide through the installed package.

## Consequences

- A new reader of the model costs an adapter, as a new editor costs a launcher (ADR-0090).
- The manifest has no descriptions, because the model holds no prose.
- The MCP server answers one request at a time, so a full check delays the calls behind it.
- The MCP server offers tools only. Resources and prompts need other protocol capabilities, and nothing asks for them yet.
- Reopen this if a reader needs prose the model doesn't hold, or if MCP drops the protocol versions in `cli/mcp/server.mjs`.
