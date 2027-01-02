import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { readLine } from '../commands/index.mjs';
import { COMMANDS } from '../commands/table.mjs';
import { REPO, readText, repoPath, walk } from '../layout.mjs';
import { projectFiles } from '../scaffold/project.mjs';

/** @import { Command, SrlCommand } from '../commands/types.js' */

/**
 * Every command line somebody can copy is one the command takes. ADR-0168.
 *
 * A line in a shell block has to parse as it stands. A command named in a sentence, such as
 * `srl build --prerender`, is a part of a line, so its words and its flags have to exist.
 */

const TABLE = /** @type {Readonly<Record<string, SrlCommand>>} */ (COMMANDS);

/** The upgrade guide shows a line that is refused, and ADR-0126 a command it rejects. */
const NO_COMMAND = new Set(['srl serve --prot 8080', 'srl test']);

/** @typedef {{ where: string, line: string, whole: boolean }} Documented */

/**
 * The command lines in one Markdown page.
 *
 * @param {string} where
 * @param {string} text
 * @returns {Documented[]}
 */
function inMarkdown(where, text) {
  /** @type {Documented[]} */
  const found = [];
  const prose = text.replace(/^ *```(\w*)\n([\s\S]*?)^ *```$/gmu, (_, language, /** @type {string} */ block) => {
    if (language === 'bash') {
      const lines = block.replace(/\\\n\s*/gu, '').split('\n');
      found.push(...lines.map((line) => ({ where, line: line.replace(/(?:^|\s)#.*$/u, '').trim(), whole: true })));
    }
    return '';
  });
  for (const [, span] of prose.matchAll(/`([^`]+)`/gu)) {
    found.push({ where, line: String(span).replace(/\s+/gu, ' '), whole: false });
  }
  return found;
}

/**
 * The words after `srl` that a line stands for, or null when it runs something else. A module
 * of `cli/` stands for its command, and an npm script for the line it runs.
 *
 * @param {string} line
 * @param {Readonly<Record<string, string>>} scripts
 * @returns {string[] | null}
 */
function wordsOf(line, scripts) {
  const bare = line.replace(/^(?:[A-Z_]+=\S+ )+/u, '').replace(/ (?:\||>|&&) .*$/u, '');
  const script = /^npm (?:run )?([\w:-]+)(?: -- (.*))?$/u.exec(bare);
  if (script !== null) {
    const runs = scripts[script[1] ?? ''];
    return runs === undefined || runs.startsWith('npm ') ? null : wordsOf(`${runs} ${script[2] ?? ''}`.trim(), scripts);
  }
  const srl = /^(?:npx (?:--no-install )?)?(?:srl|@srljs\/cli@\S+) (.+)$/u.exec(bare);
  if (srl !== null) return String(srl[1]).split(' ').map((word) => word.replaceAll('"', ''));
  const byPath = /^node (?:node_modules\/@srljs\/)?cli\/(\S+\.mjs)(?: (.*))?$/u.exec(bare);
  const command = Object.keys(TABLE).find((name) => TABLE[name]?.module === byPath?.[1]);
  return command === undefined ? null : [command, ...(byPath?.[2]?.split(' ') ?? [])];
}

/**
 * Why a documented line is wrong, or null.
 *
 * @param {string[]} words
 * @param {boolean} whole
 * @returns {string | null}
 */
function faultOf([first = '', ...args], whole) {
  if (first.startsWith('-') || first === '<command>') return null;
  const [name, declared] = Object.entries(TABLE).find(([known, { alias }]) => known === first || alias === first) ?? [];
  if (name === undefined || declared === undefined) return `there is no command ${first}`;
  if (whole) {
    const read = readLine(`srl ${name}`, declared, args);
    return 'refusal' in read ? read.refusal : null;
  }

  /** @type {Command[]} */
  let commands = 'commands' in declared ? Object.values(declared.commands) : [declared];
  if ('commands' in declared && args[0] !== undefined && !args[0].startsWith('-')) {
    const word = args[0];
    commands = Object.entries(declared.commands).flatMap(([known, one]) => (known === word || one.alias === word ? [one] : []));
    if (commands.length === 0) return `srl ${name} has no ${word}`;
  }
  const known = new Set(['help', ...commands.flatMap(({ flags = {} }) => Object.keys(flags))]);
  const unknown = args.filter((word) => word.startsWith('--')).find((word) => !known.has(word.slice(2).replace(/=.*$/u, '')));
  return unknown === undefined ? null : `there is no flag ${unknown}`;
}

/** @param {readonly Documented[]} documented @param {Readonly<Record<string, string>>} scripts */
function check(documented, scripts) {
  const faults = [];
  let lines = 0;
  for (const { where, line, whole } of documented) {
    const words = NO_COMMAND.has(line) ? null : wordsOf(line, scripts);
    if (words === null) continue;
    if (whole) lines += 1;
    const fault = faultOf(words, whole);
    if (fault !== null) faults.push(`${where}: ${line}: ${fault}`);
  }
  assert.deepEqual(faults, []);
  return lines;
}

/** @param {string} manifest @returns {Record<string, string>} */
function scriptsOf(manifest) {
  return (/** @type {{ scripts: Record<string, string> }} */ (JSON.parse(manifest))).scripts;
}

void test('every command line in the guides and the READMEs is one the command takes', async () => {
  const pages = [
    ...(await walk(join(REPO, 'docs'), /\.md$/u)),
    ...['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'cli/README.md', 'source/README.md'].map((page) => join(REPO, page)),
  ];
  const documented = [];
  for (const page of pages) documented.push(...inMarkdown(repoPath(page), await readText(page)));
  const scripts = scriptsOf(await readText(join(REPO, 'package.json')));
  assert.ok(check(documented, scripts) > 30, 'the pages hold command lines to check');
});

void test('every script and workflow of the repository passes flags its command takes', async () => {
  const scripts = scriptsOf(await readText(join(REPO, 'package.json')));
  const documented = Object.entries(scripts).flatMap(([name, script]) =>
    script.split(' && ').map((line) => ({ where: `npm run ${name}`, line, whole: true })),
  );
  const workflows = await walk(join(REPO, '.github', 'workflows'), /\.yml$/u);
  for (const workflow of workflows) {
    const steps = (await readText(workflow)).replace(/^\s*#.*$/gmu, '');
    for (const [line] of steps.matchAll(/\b(?:npx srl|node cli\/|npm run) ?[^`\n]+/gu)) {
      documented.push({ where: repoPath(workflow), line: line.trim(), whole: !line.startsWith('npm') });
    }
  }
  assert.ok(check(documented, scripts) > 5, 'the scripts run commands to check');
});

void test('every command line a new project is given is one the command takes', () => {
  const files = projectFiles({
    name: 'my-app',
    core: '1.0.0',
    cli: '1.0.0',
    tools: {},
    app: {
      name: 'web',
      importMap: '',
      tailwindUrl: '',
      tailwindIntegrity: '',
      stylesheetUrls: [],
      stylesheetPaths: [],
      manifestSchemaPath: '',
    },
  });
  const scripts = scriptsOf(String(files.get('package.json')));
  const documented = Object.entries(scripts).map(([name, line]) => ({ where: `npm run ${name}`, line, whole: true }));
  for (const [path, text] of files) if (path.endsWith('.md')) documented.push(...inMarkdown(path, text));
  assert.ok(check(documented, scripts) >= 4, 'the scripts run commands to check');
});
