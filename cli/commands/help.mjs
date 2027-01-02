/**
 * What a declaration looks like to a reader, in a terminal and in
 * `docs/reference/commands.md`. ADR-0168.
 */

/** @import { Argument, Command, CommandGroup, Flag, SrlCommand } from './types.js' */

/** Where the help of a flag starts, and where a line ends. */
const COLUMN = 26;
const WIDTH = 88;

/** `chrome or node`, `a, b or c`. @param {readonly string[]} words */
export function listed(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${String(words.at(-1))}`;
}

/** `--out <dir>`, as somebody writes it. @param {string} name @param {Flag} flag */
export function spelling(name, flag) {
  switch (flag.type) {
    case 'switch':
      return `--${name}`;
    case 'choice':
      return `--${name} ${Object.keys(flag.choices).join('|')}`;
    case 'upstream':
      return `--${name} <prefix>=<origin>`;
    default:
      return `--${name} ${flag.value}`;
  }
}

/**
 * The flags that can't go with one flag, whichever side declares it.
 *
 * @param {Readonly<Record<string, Flag>>} flags
 * @param {string} name
 */
export function conflictsOf(flags, name) {
  return Object.keys(flags).filter(
    (other) => flags[name]?.excludes?.includes(other) === true || flags[other]?.excludes?.includes(name) === true,
  );
}

/**
 * The command line in one line, with every part that has to be there.
 *
 * @param {string} name
 * @param {Command | CommandGroup} declared
 */
export function synopsis(name, declared) {
  if ('commands' in declared) return `${name} <${Object.keys(declared.commands).join(' | ')}> [options]`;
  const { flags = {}, anyOf = [] } = declared;
  const each = (/** @type {string} */ flag) => {
    const found = /** @type {Flag} */ (flags[flag]);
    return `${spelling(flag, found)}${found.repeats === true ? '...' : ''}`;
  };
  const words = Object.entries(declared.arguments ?? {}).map(([word, { optional, repeats }]) => {
    const written = `<${word}>${repeats === true ? '...' : ''}`;
    return optional === true ? `[${written}]` : written;
  });
  const required = Object.keys(flags).filter((flag) => flags[flag]?.required === true);
  return [
    name,
    ...words,
    ...required.map(each),
    ...(anyOf.length > 0 ? [`(${anyOf.map(each).join(' | ')})`] : []),
    ...(Object.keys(flags).length > required.length + anyOf.length ? ['[options]'] : []),
  ].join(' ');
}

/**
 * Each argument and flag of a command as it is written, with everything there is to say
 * about it. The text is Markdown, and each word a value may be has a line of its own.
 *
 * @param {Command} command
 * @returns {{ arguments: Array<[spelling: string, help: string]>, flags: Array<[spelling: string, help: string]> }}
 */
export function entriesOf({ arguments: words = {}, flags = {} }) {
  return {
    arguments: Object.entries(words).map(([name, argument]) => [`<${name}>`, sentences(argument)]),
    flags: Object.entries(flags).map(([name, flag]) => [
      spelling(name, flag),
      sentences(flag, conflictsOf(flags, name)),
    ]),
  };
}

/** @param {Flag | Argument} declared @param {readonly string[]} [conflicts] */
function sentences(declared, conflicts = []) {
  const choices = 'choices' in declared ? Object.entries(declared.choices ?? {}) : [];
  const fallback = 'default' in declared ? declared.default : undefined;
  const flags = (/** @type {readonly string[]} */ names) => listed(names.map((name) => `\`--${name}\``));
  const facts = [
    declared.help,
    ...(fallback === undefined ? [] : [`The default is \`${String(fallback)}\`.`]),
    ...(declared.repeats === true ? ['It repeats.'] : []),
    ...('needs' in declared && declared.needs !== undefined ? [`It needs ${flags(declared.needs)}.`] : []),
    ...(conflicts.length > 0 ? [`It can't go with ${flags(conflicts)}.`] : []),
  ];
  return [facts.join(' '), ...choices.map(([word, help]) => `\`${word}\` ${help}.`)].join('\n');
}

/**
 * What `--help` prints.
 *
 * @param {string} name
 * @param {Command | CommandGroup} declared
 */
export function helpText(name, declared) {
  const about = [declared.summary, ...(declared.about ?? '').split('\n\n').filter((text) => text !== '')];
  const parts = [`usage: ${synopsis(name, declared)}`, ...about.map((text) => wrapped(text))];
  if ('commands' in declared) {
    parts.push(section('Commands', Object.entries(declared.commands).map(([word, one]) => [named(word, one), one.summary])));
    parts.push(`\`${name} <command> --help\` lists what one of them takes.`);
  } else {
    const entries = entriesOf(declared);
    if (entries.arguments.length > 0) parts.push(section('Arguments', entries.arguments));
    parts.push(section('Options', [...entries.flags, ['-h, --help', 'Print this help, and do nothing else.']]));
  }
  return `${plain(parts.join('\n\n'))}\n`;
}

/**
 * What `srl --help` prints.
 *
 * @param {Readonly<Record<string, SrlCommand>>} commands
 */
export function overview(commands) {
  const topics = new Set(Object.values(commands).map(({ topic }) => topic));
  const parts = ['usage: srl <command> [options]'];
  for (const topic of topics) {
    const members = Object.entries(commands).filter(([, command]) => command.topic === topic);
    parts.push(section(topic, members.map(([name, command]) => [named(name, command), command.summary])));
  }
  parts.push(
    section('Options', [
      ['-h, --help', 'Print this list. After a command it prints what that command takes.'],
      ['-v, --version', 'Print the installed version.'],
    ]),
    wrapped(
      'The project is the working directory, or the one `SRL_ROOT` names. A command that works on one ' +
        'application takes `--app <name>` or reads `APP`. With one application in the project it needs ' +
        'neither, and with two it asks for one.',
    ),
    'Each command is a module that also runs by its path.\n  node node_modules/@srljs/cli/delivery/build.mjs --app web',
  );
  return `${plain(parts.join('\n\n'))}\n`;
}

/** @param {string} name @param {{ alias?: string }} declared */
function named(name, { alias }) {
  return alias === undefined ? name : `${name}, ${alias}`;
}

/** @param {string} title @param {ReadonlyArray<readonly [string, string]>} entries */
function section(title, entries) {
  const lines = entries.map(([left, help]) => {
    const text = wrapped(help, COLUMN);
    const start = `  ${left}`;
    return start.length < COLUMN - 1 ? start.padEnd(COLUMN) + text.trimStart() : `${start}\n${text}`;
  });
  return [title, ...lines].join('\n');
}

/** @param {string} text @param {number} [indent] */
function wrapped(text, indent = 0) {
  const margin = ' '.repeat(indent);
  return text
    .split('\n')
    .flatMap((line) => {
      const lines = [''];
      for (const word of line.split(' ')) {
        const longer = `${String(lines.at(-1))} ${word}`.trimStart();
        if (longer === word || plain(longer).length <= WIDTH - indent) lines[lines.length - 1] = longer;
        else lines.push(word);
      }
      return lines.map((one) => margin + one);
    })
    .join('\n');
}

/** A terminal shows no Markdown. @param {string} text */
function plain(text) {
  return text.replaceAll('`', '');
}
