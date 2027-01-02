/**
 * What an installed editor actually does with an installed project. ADR-0097.
 *
 *   node tools/conformance/conformance.mjs --report conformance.md
 *
 * Packaging proves the artifact's layout and the Plugin Verifier proves the plugin loads.
 * Neither proves that installing it makes an editor start the project's own toolchain and
 * answer with it. This installs the packed extension into a real editor, drives the
 * shared scenarios through the editor's own providers, and writes one parity report over
 * every editor it could reach.
 *
 * VS Code runs by default, at the minimum version `engines.vscode` claims and at
 * current stable. WebStorm needs an installed, licensed IDE, so it is opt-in behind
 * `--webstorm`.
 */

import { writeFile } from 'node:fs/promises';

import { commandLine } from '../../cli/commands/index.mjs';
import { COMMANDS } from '../../cli/commands/table.mjs';
import { hasErrors, info, outputFormat, report } from '../../cli/diagnostics/index.mjs';
import { build, remove } from './fixture.mjs';
import { findings, parity } from './report.mjs';
import { SCENARIOS, only } from './scenarios.mjs';
import * as vscode from './vscode.mjs';
import * as webstorm from './webstorm.mjs';

/** @import { Command, Line } from '../../cli/commands/types.js' */
/** @import { AdapterRun } from './types.js' */

const GROUP = 'editor conformance';

const DECLARED = /** @satisfies {Command} */ (/** @type {const} */ ({
  summary: 'Install the extension into an editor, and compare what it does with the scenarios.',
  flags: {
    webstorm: { type: 'switch', help: 'Drive an installed WebStorm too.' },
    edition: { type: 'text', value: '<name>', help: 'Drive this edition of VS Code alone, `minimum` or `current`.' },
    only: { type: 'text', value: '<id,id>', help: 'Run only these scenarios.' },
    report: { type: 'text', value: '<path>', help: 'Write the result to this file as Markdown.' },
    keep: { type: 'switch', help: 'Leave the fixture projects in place.' },
    json: COMMANDS.check.flags.json,
  },
}));

/**
 * @param {Line<typeof DECLARED>} line
 * @returns {Promise<{ diagnostics: import('../../cli/diagnostics/types.js').Diagnostic[], parity: string }>}
 */
async function conform(line) {
  const chosen = line.only === undefined ? SCENARIOS : only(line.only.split(','));
  if (chosen.length === 0) throw new Error('--only named no scenario that exists');

  const adapters = [vscode, ...(line.webstorm ? [webstorm] : [])];
  const editions = line.edition === undefined ? undefined : [line.edition];

  const fixture = await build();
  /** @type {AdapterRun[]} */
  const runs = [];
  try {
    for (const adapter of adapters) {
      runs.push(...(await adapter.drive(fixture, chosen, { editions })));
    }
  } finally {
    if (!line.keep) await remove(fixture);
  }

  return {
    diagnostics: [
      info('conformance/fixture', `${String(chosen.length)} scenario(s) over ${String(runs.length)} editor(s)`, {
        group: GROUP,
      }),
      ...findings(runs),
    ],
    parity: parity(runs, chosen),
  };
}

const line = commandLine(import.meta, DECLARED);
if (line !== null) {
  const found = await conform(line);

  if (line.report !== undefined) await writeFile(line.report, found.parity);
  else if (!hasErrors(found.diagnostics)) process.stdout.write(`\n${found.parity}`);

  process.exitCode = report(found.diagnostics, {
    format: outputFormat(line),
    summary: 'Every installed editor answers the scenarios its platform allows.',
  });
}
