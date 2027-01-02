# ADR-0168: One table holds what every command takes

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/commands/table.mjs`, `cli/commands/index.mjs`, `cli/commands/help.mjs`, `cli/bin/srl.mjs`, `cli/layout.mjs`, `cli/diagnostics/index.mjs`, `cli/diagnostics/json.mjs`, `tools/checks/command-reference.mjs`, `tools/benchmark/run.mjs`, `eslint.config.js`

## Context

Each command of `srl` read its own arguments. Most searched `process.argv` with `indexOf` and
`includes`, so a mistyped flag was dropped and the command succeeded without doing what it was
asked. `srl serve --help` started a server. Six commands used `parseArgs`, each with its own
usage text, and `srl --help` was one more copy of all of it. `srl build` also ignored a flag
it knew when the flag had no effect, such as `--renderer` without `--prerender`.

Nine alternatives lost.

- **A declaration beside each command.** `srl --help` would load every command, and with them
  Vite, TypeScript and parse5, or each command would need a second file. Commands also share
  flags, and a shared flag has no command to sit beside.
- **A package that parses arguments.** The dev server works before `npm install`, so `cli/`
  can't need one to read a flag.
- **`parseArgs` in strict mode, in each command.** It refuses an unknown flag, but it has no
  help, no types beyond text and no rules between flags. It splits the words underneath the
  reader.
- **Rules in the commands.** Help and the reference page couldn't show them, and a command
  would start before it found out that it can't run.
- **Rules as functions in the table.** Nothing can print a function.
- **Report every problem at once.** One mistyped flag also leaves its value without a flag and
  a required flag missing, so one mistake would print three.
- **Warn about an unknown flag and go on.** A script doesn't read a warning, and the command
  would still succeed without doing what it was asked.
- **Every flag in `srl --help`.** It took almost 200 lines, and a reader wants one command of
  them.
- **Flags for `threads`, `queue` and `memory` on `srl preview`.** They size a host for its
  visitors (ADR-0165), and a preview has one visitor. A host that needs them calls
  `serveArtifact`.

## Decision

`cli/commands/table.mjs` declares each command of `srl`. It names the module that runs it, its
short form, its arguments and its flags. A flag has a type, a line of help, and a default when
the command has one. The table is data and imports nothing.

Four things read it, and none of them has a second list.

| Reader | What it takes from the table |
|---|---|
| `cli/bin/srl.mjs` | The names, the short forms and the modules |
| `commandLine(import.meta, name)` in `cli/commands/index.mjs` | What to accept, and the type of each value |
| `cli/commands/help.mjs` | `srl --help` and `srl <command> --help` |
| `tools/checks/command-reference.mjs` | `docs/reference/commands.md`, which `npm run docs:check` compares |

### Reading a command line

- `commandLine` answers null when its module was imported, when it printed help, and when it
  refused. Otherwise it returns the values by name. A command's block runs on that answer
  alone, so nothing starts first.
- `srl` calls it before it loads the command's module, so help and a refusal load no compiler.
  The module calls it again, because it also runs by its path.
- Help wins over every mistake on the same line.
- A value never starts with a dash unless it follows an equals sign. `--out --force` is an
  `--out` without a value.
- A refusal names the first problem and the nearest known flag, and exits 1. A command whose
  JSON is a list of findings prints the refusal as a finding under `--json`, with the
  `refusalCode` the table gives.

### Rules

The table holds a rule that looks only at which flags are there. `required` and `anyOf` say
what has to be there, `needs` names flags of which one has to be there too, and `excludes`
names flags that can't be. `excludes` holds from either side.

A command keeps a rule that needs more than that. `srl check` knows its subjects and says
when `--write` stands beside the wrong one, because each of those refusals is a finding with a
code of its own (ADR-0072). An argument the command answers for is `reported` in the table.

`--concurrency` beside `--renderer node` is no mistake. Node renders one route at a time,
which is within any limit.

### Other programs

A module that runs by its path and is no command of `srl`, such as `template-check.mjs` or a
tool in `tools/`, hands `commandLine` a declaration of its own. It gets the same refusals and
the same help, and `srl --help` doesn't list it.

ESLint refuses `process.argv` everywhere else in `cli/` and `tools/`.

## Consequences

- A script that passes a flag some command ignored now fails. The
  [upgrade guide](../guide/upgrading.md#the-commands) lists the cases.
- `cli/test/commands.test.mjs` takes its cases from the table, so a new command is tested for
  refusal, for help and for its rules when it is declared.
- `cli/test/documented-commands.test.mjs` reads every command line in the guides, the READMEs
  and the scaffold, and holds it to the table.
- `srl language-server` declares `--stdio` and `--clientProcessId`, which LSP clients add by
  themselves. A client that adds another flag needs it declared.
- A module that runs by its path loads before it can refuse.
- A command that a project or a package adds to `srl` would need a declaration from outside
  the table, and would reopen where declarations live.
