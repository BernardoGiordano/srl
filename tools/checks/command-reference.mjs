/**
 * The block of docs/reference/commands.md, from the table `srl` reads its flags from.
 * ADR-0168.
 */

import { entriesOf, synopsis } from '../../cli/commands/help.mjs';
import { COMMANDS } from '../../cli/commands/table.mjs';
import { table } from './generated.mjs';

/** @import { Command, CommandGroup, SrlCommand } from '../../cli/commands/types.js' */

/** @returns {Map<string, string>} */
export function commandSections() {
  const commands = Object.entries(/** @type {Readonly<Record<string, SrlCommand>>} */ (COMMANDS));
  return new Map([['commands', commands.flatMap(([name, command]) => described(2, `srl ${name}`, command)).join('\n\n')]]);
}

/**
 * One command, and under it each command of a group.
 *
 * @param {number} level
 * @param {string} name
 * @param {(Command | CommandGroup) & { alias?: string }} declared
 * @returns {string[]}
 */
function described(level, name, declared) {
  const { alias, summary, about } = declared;
  const short = alias === undefined ? '' : ` The short form is \`${name.replace(/\S+$/u, alias)}\`.`;
  const text = [`${'#'.repeat(level)} \`${name}\``, `${summary}${short}`, ...(about === undefined ? [] : [about])];
  if ('commands' in declared) {
    return [
      ...text,
      ...Object.entries(declared.commands).flatMap(([word, command]) => described(level + 1, `${name} ${word}`, command)),
    ];
  }
  const { arguments: words, flags } = entriesOf(declared);
  return [
    ...text,
    `\`\`\`text\n${synopsis(name, declared)}\n\`\`\``,
    ...(words.length === 0 ? [] : [table(['Argument', 'What it is'], words.map(row))]),
    ...(flags.length === 0 ? [] : [table(['Flag', 'What it does'], flags.map(row))]),
  ];
}

/** A cell holds one line, and a bar in it would end the cell. @param {readonly [string, string]} entry */
function row([spelling, help]) {
  return [`\`${spelling}\``, help].map((cell) => cell.replaceAll('\n', ' ').replaceAll('|', '\\|'));
}
