/**
 * Reads a command line against what the command declares. ADR-0168.
 *
 *   const line = commandLine(import.meta, 'build');
 *   if (line !== null) await build(line);
 *
 * It is the one reader of `process.argv`. A module that is a command of `srl` names itself,
 * and `table.mjs` holds its declaration. A module that runs only by its path hands over a
 * declaration of its own, which keeps it off `srl --help`.
 *
 * A command line is refused whole. An unknown flag, a stray word, a missing or a wrong value
 * and a rule between flags each end it before the command does anything.
 */

import { realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { formatJson } from '../diagnostics/json.mjs';
import { parseUpstream } from '../origin/upstream.mjs';
import { conflictsOf, helpText, listed, spelling } from './help.mjs';
import { COMMANDS } from './table.mjs';

/** @import { Argument, Command, CommandGroup, Flag, LineOf, Reading } from './types.js' */

/** @typedef {typeof COMMANDS} Commands */

/**
 * What the running program was asked, or null when there is nothing to run. That is so when
 * `meta` is a module something imported, when the command line asked for help, and when it
 * was refused. The last two are answered here, and a refusal sets the exit code.
 *
 * `srl` calls it too, with the module it is about to load, so a refusal loads no compiler
 * and no bundler.
 *
 * @template {keyof Commands | Command | CommandGroup} const C
 * @param {{ filename: string }} meta
 * @param {C} command a command of `srl`, or the declaration of a program that isn't one
 * @returns {LineOf<Commands, C> | null}
 */
export function commandLine(meta, command) {
  const [, program, ...args] = process.argv;
  if (program === undefined || !names(program, meta.filename)) return null;

  /** @type {Command | CommandGroup} */
  const declared = typeof command === 'string' ? COMMANDS[/** @type {keyof Commands} */ (command)] : command;
  const name = typeof command === 'string' ? `srl ${command}` : `node ${relative(process.cwd(), meta.filename)}`;
  const read = readLine(name, declared, args);
  if ('line' in read) return /** @type {any} */ (read.line);

  if ('help' in read) {
    process.stdout.write(read.help);
  } else {
    refuse(read, declared, args);
    process.exitCode = 1;
  }
  return null;
}

/**
 * Whether the path Node was given is this module's file. Node resolves the links in a
 * module's own path and leaves `process.argv[1]` as it was written, and pnpm installs a
 * package behind a link.
 *
 * @param {string} program
 * @param {string} filename
 */
function names(program, filename) {
  const path = resolve(program);
  if (path === filename) return true;
  try {
    return realpathSync(path) === filename;
  } catch {
    // Node started without a file, such as from `node -`.
    return false;
  }
}

/**
 * Say why a command line was refused. A command whose JSON is a list of findings gives one,
 * so a script that reads the findings reads this too.
 *
 * @param {{ name: string, refusal: string }} read
 * @param {Command | CommandGroup} declared
 * @param {readonly string[]} args
 */
function refuse({ name, refusal }, { refusalCode }, args) {
  const message = `${name}: ${refusal}\n\`${name} --help\` lists what it takes.`;
  if (refusalCode === undefined || !args.includes('--json')) {
    process.stderr.write(`${message}\n`);
    return;
  }
  const nowhere = { group: null, file: null, line: null, column: null };
  process.stdout.write(formatJson([{ severity: 'error', code: refusalCode, message, ...nowhere }]));
}

/**
 * Read one command line. It prints nothing.
 *
 * @template {Command | CommandGroup} const C
 * @param {string} name what the help and the messages call the command
 * @param {C} declared
 * @param {readonly string[]} args
 * @returns {Reading<C>}
 */
export function readLine(name, declared, args) {
  return /** @type {any} */ ('commands' in declared ? readGroup(name, declared, args) : readCommand(name, declared, args));
}

/**
 * The first word names the command of the group. A flag may stand before it.
 *
 * @param {string} name
 * @param {CommandGroup} group
 * @param {readonly string[]} args
 * @returns {Reading<CommandGroup>}
 */
function readGroup(name, group, args) {
  const commands = Object.entries(group.commands);
  const known = Object.keys(group.commands);
  const flags = Object.assign({}, ...commands.map(([, command]) => command.flags));
  const word = tokensOf(args, flags).find((token) => token.kind === 'positional');
  const found = commands.find(([one, { alias }]) => word !== undefined && (one === word.value || alias === word.value));
  if (word === undefined || found === undefined) {
    if (asksForHelp(args)) return { help: helpText(name, group) };
    const written = word === undefined ? '.' : `, not "${word.value}".${suggestion(word.value, known)}`;
    return { name, refusal: `the first word must be ${listed(known)}${written}` };
  }
  const [command, declared] = found;
  const read = readCommand(`${name} ${command}`, declared, args.toSpliced(word.index, 1));
  return 'line' in read ? { line: { command, .../** @type {object} */ (read.line) } } : read;
}

/**
 * @param {string} name
 * @param {Command} command
 * @param {readonly string[]} args
 * @returns {Reading<Command>}
 */
function readCommand(name, command, args) {
  if (asksForHelp(args)) return { help: helpText(name, command) };
  try {
    const { given, words } = collect(command.flags ?? {}, args);
    const line = { ...argumentValues(command.arguments ?? {}, words), ...flagValues(command.flags ?? {}, given) };
    requireRules(command, given);
    return { line };
  } catch (cause) {
    if (cause instanceof Refusal) return { name, refusal: cause.message };
    throw cause;
  }
}

class Refusal extends Error {}

/** No value after a space may start with a dash, so either word is always the flag. @param {readonly string[]} args */
function asksForHelp(args) {
  return args.some((word) => /^(?:-h|--help(?:=.*)?)$/u.test(word));
}

/** @param {readonly string[]} args @param {Readonly<Record<string, Flag>>} flags */
function tokensOf(args, flags) {
  const options = Object.fromEntries(
    Object.entries(flags).map(([name, { type }]) => [
      name,
      { type: type === 'switch' ? /** @type {const} */ ('boolean') : /** @type {const} */ ('string') },
    ]),
  );
  return parseArgs({ args: [...args], options, strict: false, tokens: true }).tokens;
}

/**
 * The values of every flag that is there, and the words that belong to none.
 *
 * @param {Readonly<Record<string, Flag>>} flags
 * @param {readonly string[]} args
 */
function collect(flags, args) {
  /** @type {Map<string, unknown[]>} */
  const given = new Map();
  /** @type {string[]} */
  const words = [];
  for (const token of tokensOf(args, flags)) {
    if (token.kind === 'positional') words.push(token.value);
    if (token.kind !== 'option') continue;

    const flag = Object.hasOwn(flags, token.name) ? flags[token.name] : undefined;
    if (flag === undefined || !token.rawName.startsWith('--')) {
      const known = [...Object.keys(flags), 'help'].map((name) => `--${name}`);
      throw new Refusal(`there is no flag ${token.rawName}.${suggestion(token.rawName, known)}`);
    }
    given.set(token.name, [...(given.get(token.name) ?? []), valueOf(token.name, flag, token)]);
  }
  return { given, words };
}

/**
 * One flag's value. A next argument that starts with a dash is a flag, so it is no value.
 *
 * @param {string} name
 * @param {Flag} flag
 * @param {{ value?: string | undefined, inlineValue?: boolean | undefined }} token
 */
function valueOf(name, flag, { value, inlineValue }) {
  if (flag.type === 'switch') {
    if (value !== undefined) throw new Refusal(`--${name} takes no value, and it has "${value}".`);
    return true;
  }
  if (value === undefined || value === '' || (inlineValue !== true && value.startsWith('-'))) {
    throw new Refusal(`--${name} needs a value, as in ${spelling(name, flag)}.`);
  }
  switch (flag.type) {
    case 'number': {
      const [least, most] = flag.range;
      const number = Number(value);
      if (!/^\d+$/u.test(value) || number < least || number > most) {
        throw new Refusal(`--${name} must be a number from ${String(least)} to ${String(most)}: ${value}`);
      }
      return number;
    }
    case 'choice':
      if (!Object.hasOwn(flag.choices, value)) {
        throw new Refusal(`--${name} must be ${listed(Object.keys(flag.choices))}: ${value}`);
      }
      return value;
    case 'upstream':
      try {
        return parseUpstream(value);
      } catch (cause) {
        throw new Refusal(cause instanceof Error ? cause.message : String(cause));
      }
    default:
      return value;
  }
}

/**
 * @param {Readonly<Record<string, Argument>>} declared
 * @param {readonly string[]} words
 */
function argumentValues(declared, words) {
  const left = [...words];
  /** @type {Record<string, string | string[] | undefined>} */
  const values = {};
  for (const [name, argument] of Object.entries(declared)) {
    const taken = left.splice(0, argument.repeats === true ? left.length : 1);
    values[name] = argument.repeats === true ? taken : taken[0];
    if (argument.reported === true) continue;
    if (taken.length === 0 && argument.optional !== true) throw new Refusal(`<${name}> is missing.`);
  }
  if (left.length > 0) throw new Refusal(`"${String(left[0])}" belongs to no flag, and there is no argument for it.`);
  return values;
}

/**
 * @param {Readonly<Record<string, Flag>>} flags
 * @param {ReadonlyMap<string, unknown[]>} given
 */
function flagValues(flags, given) {
  return Object.fromEntries(
    Object.entries(flags).map(([name, flag]) => {
      const values = given.get(name) ?? [];
      if (flag.repeats === true) return [name, values];
      if (flag.type === 'switch') return [name, values.length > 0];
      return [name, values.at(-1) ?? ('default' in flag ? flag.default : undefined)];
    }),
  );
}

/**
 * Hold the flags that are there to the rules between them.
 *
 * @param {Command} command
 * @param {ReadonlyMap<string, unknown>} given
 */
function requireRules({ flags = {}, anyOf = [] }, given) {
  for (const [name, flag] of Object.entries(flags)) {
    if (flag.required === true && !given.has(name)) throw new Refusal(`${spelling(name, flag)} is missing.`);
  }
  if (anyOf.length > 0 && !anyOf.some((name) => given.has(name))) {
    throw new Refusal(`it needs ${listed(anyOf.map((name) => `--${name}`))}.`);
  }
  for (const name of given.keys()) {
    const { needs = [] } = /** @type {Flag} */ (flags[name]);
    if (needs.length > 0 && !needs.some((other) => given.has(other))) {
      throw new Refusal(`--${name} needs ${listed(needs.map((other) => `--${other}`))}.`);
    }
    const conflict = conflictsOf(flags, name).find((other) => given.has(other));
    if (conflict !== undefined) throw new Refusal(`--${name} can't go with --${conflict}.`);
  }
}

/**
 * ` Did you mean --prerender?`, or nothing when no known word is close.
 *
 * @param {string} written
 * @param {readonly string[]} known
 */
export function suggestion(written, known) {
  const [nearest] = known
    .map((word) => ({ word, distance: editsBetween(written, word) }))
    .filter(({ word, distance }) => distance <= 2 && distance < word.replace(/^--/u, '').length / 2)
    .sort((a, b) => a.distance - b.distance);
  return nearest === undefined ? '' : ` Did you mean ${nearest.word}?`;
}

/**
 * How many letters to add, drop, change or swap with the next one to turn `from` into `to`.
 *
 * @param {string} from
 * @param {string} to
 */
function editsBetween(from, to) {
  /** `edits[row][column]` is the answer for the first `row` and `column` letters. @type {number[][]} */
  const edits = [Array.from({ length: to.length + 1 }, (_, column) => column)];
  const at = (/** @type {number} */ row, /** @type {number} */ column) => edits[row]?.[column] ?? Infinity;
  for (let row = 1; row <= from.length; row += 1) {
    edits.push([row]);
    for (let column = 1; column <= to.length; column += 1) {
      const swapped = from[row - 1] === to[column - 2] && from[row - 2] === to[column - 1];
      edits[row]?.push(
        Math.min(
          at(row - 1, column) + 1,
          at(row, column - 1) + 1,
          at(row - 1, column - 1) + (from[row - 1] === to[column - 1] ? 0 : 1),
          swapped ? at(row - 2, column - 2) + 1 : Infinity,
        ),
      );
    }
  }
  return at(from.length, to.length);
}
