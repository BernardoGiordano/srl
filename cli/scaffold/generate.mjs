/**
 * Add to the current project.
 *
 *   srl generate app <name> [--json]
 *   srl generate component <[dir/]tag> [--app <name>] [--styles] [--json]
 *   srl g c <[dir/]tag> ...
 *
 * `srl new` writes a whole project. This command adds one application or one
 * component to a project that exists, and refuses to overwrite anything. ADR-0122.
 */

import { commandLine } from '../commands/index.mjs';
import { error, outputFormat, report } from '../diagnostics/index.mjs';
import { REPO, selectedApp } from '../layout.mjs';
import { emitApplication } from './application.mjs';
import { componentClassName, emitComponent } from './component.mjs';

/** @import { COMMANDS } from '../commands/table.mjs' */
/** @import { Line } from '../commands/types.js' */
/** @import { Diagnostic } from '../diagnostics/types.js' */

/**
 * Run one command line against the project root, and return what it found with the
 * summary to print.
 *
 * @param {Line<typeof COMMANDS['generate']>} line
 * @returns {Promise<{ found: Diagnostic[], summary: string } | { found: Diagnostic[], summary?: undefined }>}
 */
async function generate(line) {
  if (line.command === 'app') {
    return {
      found: await emitApplication(REPO, { name: line.name }),
      summary: `An application. \`npx --no-install srl serve --app ${line.name ?? '<name>'}\` runs it.`,
    };
  }

  /** @type {{ name: string, dir: string }} */
  let app;
  try {
    app = await selectedApp(line.app);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { found: [error('scaffold/no-application', message)] };
  }
  const tag = line.tag?.split('/').pop() ?? '';
  return {
    found: await emitComponent(REPO, { app, path: line.tag, styles: line.styles }),
    summary:
      `A component. A template that names <${tag}> imports \`${componentClassName(tag)}\` ` +
      `and lists it in \`uses\`.`,
  };
}

/* ── As a command ──────────────────────────────────────────────────────────
 *
 * Guarded, so importing this module stays free of output and exit codes.
 */

const line = commandLine(import.meta, 'generate');
if (line !== null) {
  const { found, summary } = await generate(line);
  process.exit(report(found, { format: outputFormat(line), summary }));
}
