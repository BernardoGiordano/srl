#!/usr/bin/env node

/**
 * One entry point for the toolchain, so a consumer types `srl build --app web`
 * rather than `node node_modules/@srljs/cli/delivery/build.mjs --app web`.
 *
 * `cli/commands/table.mjs` names each command, its module and what it takes. The command
 * line is read here, before the module loads, so help and a refusal load no compiler and no
 * bundler. ADR-0168.
 *
 * The dispatch is an `import()` rather than a spawn, so there is one process, no second Node
 * startup, and an error keeps the stack of the tool that threw. The line below rewriting
 * `process.argv` is what lets that work. Each tool decides whether it is the program by
 * comparing `process.argv[1]` with its own path, and under this dispatcher the answer is yes.
 * The path is derived from this file's own URL, so it resolves through the same symlinks as
 * the module's `import.meta`.
 *
 * The vendor refresh and the bundle build are no commands, because they act on the library's
 * own committed bytes and are not in this package.
 */

import { fileURLToPath } from 'node:url';

import { overview } from '../commands/help.mjs';
import { commandLine, suggestion } from '../commands/index.mjs';
import { COMMANDS } from '../commands/table.mjs';

/** @import { SrlCommand } from '../commands/types.js' */

const [first, ...args] = process.argv.slice(2);

if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
  process.stdout.write(overview(COMMANDS));
  process.exitCode = first === undefined ? 1 : 0;
} else if (first === '--version' || first === '-v') {
  const manifest = await import('../package.json', { with: { type: 'json' } });
  process.stdout.write(`${manifest.default.version}\n`);
} else {
  const commands = Object.entries(/** @type {Readonly<Record<string, SrlCommand>>} */ (COMMANDS));
  const found = commands.find(([name, { alias }]) => name === first || alias === first);
  if (found === undefined) {
    const names = commands.map(([name]) => name);
    process.stderr.write(
      `srl: unknown command "${first}".${suggestion(first, names)} Known commands: ${names.join(', ')}.\n` +
        'Run `srl --help`.\n',
    );
    process.exitCode = 1;
  } else {
    const [name, { module }] = found;
    const url = new URL(`../${module}`, import.meta.url);
    const filename = fileURLToPath(url);
    process.argv = [process.argv[0] ?? process.execPath, filename, ...args];
    const line = commandLine({ filename }, /** @type {keyof typeof COMMANDS} */ (name));
    if (line !== null) await import(url.href);
  }
}
