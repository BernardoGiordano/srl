# ADR-0168: One table holds what every command takes

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/commands/`, `cli/bin/srl.mjs`, `cli/layout.mjs`, `cli/diagnostics/json.mjs`, `tools/checks/command-reference.mjs`, `tools/benchmark/run.mjs`, `eslint.config.js`

## Context

A command that searches `process.argv` by itself drops a mistyped flag and succeeds without doing what it was asked. Usage text written beside each command is a second list of its flags, and `srl --help` is a third.

Eight alternatives lost.

- Declaring the flags beside each command would make `srl --help` load every command, and with them Vite, TypeScript and parse5. Commands also share flags, and a shared flag has no command to sit beside.
- A package that parses arguments would have to be installed first, and the dev server works before `npm install`.
- `parseArgs` in strict mode refuses an unknown flag. It has no help, no types beyond text and no rules between flags. The reader uses it to split the words.
- Rules inside the commands, or functions in the table, can't show in help or the reference page. A command would also start before it found out that it can't run.
- Reporting every problem at once turns one mistake into three. A mistyped flag leaves its value without a flag and a required flag missing.
- A warning about an unknown flag helps no script, and the command would still succeed without doing what it was asked.
- Listing every flag in `srl --help` buries the one command a reader wants.
- `threads`, `queue` and `memory` on `srl preview` would size a host for its visitors (ADR-0165), and a preview has one visitor. A host that needs them calls `serveArtifact`.

## Decision

`cli/commands/table.mjs` declares each command of `srl`, with the module that runs it, its short form, its arguments and its flags. The table is data and imports nothing. Four readers use it, and none of them has a second list.

| Reader | What it takes from the table |
|---|---|
| `cli/bin/srl.mjs` | The names, the short forms and the modules |
| `commandLine(import.meta, name)` in `cli/commands/index.mjs` | What to accept, and the type of each value |
| `cli/commands/help.mjs` | `srl --help` and `srl <command> --help` |
| `tools/checks/command-reference.mjs` | `docs/reference/commands.md`, which `npm run docs:check` compares |

- `commandLine` returns the values by name, or null when its module was imported, when it printed help and when it refused. A command runs on that answer alone, so nothing starts first.
- `srl` reads the line before it loads the command's module, so help and a refusal load no compiler. The module reads it again, because it also runs by its path.
- Help wins over every mistake on the same line.
- A value starts with a dash only after an equals sign, so `--out --force` is an `--out` without a value.
- A refusal names the first problem and the nearest known flag, and exits 1. A command whose JSON is a list of findings prints the refusal as a finding under `--json`.
- The table holds a rule that looks only at which flags are there, as `required`, `anyOf`, `needs` or `excludes`. A command keeps a rule that needs more. `srl check` answers for its subjects itself, because each of those refusals is a finding with a code of its own (ADR-0072).
- A module that runs by its path and is no command of `srl` hands `commandLine` a declaration of its own.
- ESLint refuses `process.argv` everywhere else in `cli/` and `tools/`, tests excepted.

## Consequences

- A script that passes a flag a command has no use for fails. The [upgrade guide](../guide/upgrading.md#the-commands) lists the cases.
- `cli/test/commands.test.mjs` takes its cases from the table, so a new command is tested when it is declared. `cli/test/documented-commands.test.mjs` holds every command line in the guides, the READMEs and the scaffold to the table.
- `srl language-server` declares `--stdio` and `--clientProcessId`, which LSP clients add by themselves. A client that adds another flag needs it declared.
- A command that a project or a package adds to `srl` would need a declaration from outside the table, and would reopen where declarations live.
