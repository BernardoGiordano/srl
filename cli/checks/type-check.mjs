/**
 * The repository's JavaScript, typechecked the way `tsc --noEmit` checks it.
 *
 *   node cli/checks/type-check.mjs [--json]
 *
 * One program over the root tsconfig.json, with that file's own options, so a finding
 * here is a finding `tsc` reports. The template check reads the same file and relaxes
 * the unused-name rules for the code it generates, so the two checks build separate
 * programs.
 *
 * The TypeScript error number becomes the code, as it does for templates, because the
 * number is stable and TypeScript rewords the sentence beside it. ADR-0072.
 */

import ts from 'typescript';

import { commandLine } from '../commands/index.mjs';
import { COMMANDS } from '../commands/table.mjs';
import { error, info, outputFormat, report, warning } from '../diagnostics/index.mjs';
import { readTsconfig } from './tsconfig.mjs';

/** @import { Diagnostic } from '../diagnostics/types.js' */

/**
 * A compiler diagnostic as a finding of this check.
 *
 * @param {ts.Diagnostic} diagnostic
 * @returns {Diagnostic}
 */
function fromCompiler(diagnostic) {
  const make = diagnostic.category === ts.DiagnosticCategory.Error ? error : warning;
  const code = `types/ts${String(diagnostic.code)}`;
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (diagnostic.file === undefined) return make(code, message);
  const where = { file: diagnostic.file.fileName };
  if (diagnostic.start === undefined) return make(code, message, where);
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return make(code, message, { ...where, line: line + 1, column: character + 1 });
}

/**
 * Every type error in the files the root tsconfig.json includes.
 *
 * @returns {Diagnostic[]}
 */
export function checkTypes() {
  let config;
  try {
    config = readTsconfig();
  } catch (cause) {
    return [error('types/no-config', cause instanceof Error ? cause.message : String(cause))];
  }
  if (config.error !== undefined) return [fromCompiler(config.error)];

  const program = ts.createProgram({
    rootNames: config.fileNames,
    options: { ...config.options, noEmit: true },
    configFileParsingDiagnostics: config.errors,
  });
  const found = ts.getPreEmitDiagnostics(program).map(fromCompiler);

  if (!found.some((diagnostic) => diagnostic.severity === 'error')) {
    found.push(
      info('types/checked', `${String(config.fileNames.length)} file(s) typechecked against tsconfig.json`),
    );
  }
  return found;
}

/* ── As a command ──────────────────────────────────────────────────────────
 *
 * Guarded, so importing this module stays free of output and exit codes.
 */

const line = commandLine(import.meta, {
  summary: 'Typecheck what `tsconfig.json` includes.',
  flags: { json: COMMANDS.check.flags.json },
});
if (line !== null) {
  process.exitCode = report(checkTypes(), {
    format: outputFormat(line),
    summary: 'Every file tsconfig.json includes typechecks.',
  });
}
