import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { conflictsOf } from '../commands/help.mjs';
import { readLine } from '../commands/index.mjs';
import { COMMANDS } from '../commands/table.mjs';
import { limited } from '../delivery/limit.mjs';
import { readText, walk } from '../layout.mjs';

/** @import { Command, CommandGroup, Flag, SrlCommand } from '../commands/types.js' */

/**
 * What every command of `srl` does with its command line, whichever command it is.
 *
 * The cases come from the table, so a command that joins it is tested with the others.
 * ADR-0168.
 */

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(CLI, 'bin', 'srl.mjs');

/** A command that started something instead of answering is stopped after this long. */
const PATIENCE_MS = 60_000;

/**
 * Every command that takes flags of its own, with the words that reach it.
 *
 * @type {ReadonlyArray<{ words: string[], command: Command }>}
 */
const EVERY = Object.entries(/** @type {Readonly<Record<string, SrlCommand>>} */ (COMMANDS)).flatMap(([name, declared]) =>
  'commands' in declared
    ? Object.entries(declared.commands).map(([word, command]) => ({ words: [name, word], command }))
    : [{ words: [name], command: declared }],
);

/** An empty directory every command runs in, so a command that writes leaves a trace. */
let root = '';
before(async () => { root = await mkdtemp(join(tmpdir(), 'srl-commands-')); });
after(() => rm(root, { recursive: true, force: true }));

const turn = limited(availableParallelism());

/**
 * @param {readonly string[]} args what Node runs
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function node(args) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, SRL_ROOT: root };
  delete env.APP;
  return turn(async () => {
    try {
      return { code: 0, ...(await run(process.execPath, args, { cwd: root, env, timeout: PATIENCE_MS })) };
    } catch (cause) {
      const { code, stdout, stderr } = /** @type {{ code: number | null, stdout: string, stderr: string }} */ (cause);
      return { code, stdout, stderr };
    }
  });
}

/** @param {string} name @param {Command | CommandGroup} command @param {readonly string[]} args */
function read(name, command, args) {
  const answer = readLine(name, command, args);
  return {
    line: 'line' in answer ? /** @type {Record<string, unknown>} */ (answer.line) : null,
    refusal: 'refusal' in answer ? answer.refusal : null,
  };
}

/** One value a flag takes, which isn't its default, and what the command gets for it. @param {Flag} flag */
function sample(flag) {
  switch (flag.type) {
    case 'switch':
      return { written: null, value: true };
    case 'number':
      return { written: String(flag.range[1]), value: flag.range[1] };
    case 'choice': {
      const written = Object.keys(flag.choices).find((word) => word !== flag.default) ?? '';
      return { written, value: written };
    }
    case 'upstream':
      return { written: '/api/=http://127.0.0.1:9', value: { prefix: '/api', origin: new URL('http://127.0.0.1:9') } };
    default:
      return { written: 'some-value', value: 'some-value' };
  }
}

/**
 * The flags a line needs beside `wanted` before the command takes it.
 *
 * @param {Command} command
 * @param {readonly string[]} wanted
 * @returns {string[]}
 */
function completed({ flags = {}, anyOf = [] }, wanted) {
  const names = new Set(wanted);
  for (const [name, { required }] of Object.entries(flags)) if (required === true) names.add(name);
  if (anyOf.length > 0 && !anyOf.some((name) => names.has(name))) names.add(String(anyOf[0]));
  for (const name of names) {
    const { needs = [] } = /** @type {Flag} */ (flags[name]);
    if (needs.length > 0 && !needs.some((other) => names.has(other))) names.add(String(needs[0]));
  }
  return [...names];
}

/**
 * @param {Command} command
 * @param {readonly string[]} names
 * @param {(name: string, written: string) => string[]} spell
 */
function written({ arguments: words = {}, flags = {} }, names, spell) {
  return [
    ...Object.keys(words).map((word) => `a-${word}`),
    ...names.flatMap((name) => {
      const { written: value } = sample(/** @type {Flag} */ (flags[name]));
      return value === null ? [`--${name}`] : spell(name, value);
    }),
  ];
}

const apart = (/** @type {string} */ name, /** @type {string} */ value) => [`--${name}`, value];
const joined = (/** @type {string} */ name, /** @type {string} */ value) => [`--${name}=${value}`];

void test('srl refuses a flag a command does not know and a word it has no place for, and starts nothing', async () => {
  await Promise.all(EVERY.map(async ({ words, command }) => {
    const name = `srl ${words.join(' ')}`;
    const unknown = await node([BIN, ...words, '--nonesuch']);
    assert.deepEqual([unknown.code, unknown.stdout], [1, ''], name);
    assert.equal(unknown.stderr, `${name}: there is no flag --nonesuch.\n\`${name} --help\` lists what it takes.\n`);

    if (Object.values(command.arguments ?? {}).some(({ repeats }) => repeats === true)) return;
    const given = Object.keys(command.arguments ?? {}).map(() => 'word');
    const stray = await node([BIN, ...words, ...given, 'stray']);
    assert.deepEqual([stray.code, stray.stdout], [1, ''], name);
    assert.match(stray.stderr, /"stray" belongs to no flag/u, name);
  }));
  assert.deepEqual(await readdir(root), []);
});

void test('srl prints what a command takes for --help and for -h, wherever it stands, and starts nothing', async () => {
  await Promise.all(EVERY.map(async ({ words, command }) => {
    const name = `srl ${words.join(' ')}`;
    const [long, short, among] = await Promise.all([
      node([BIN, ...words, '--help']),
      node([BIN, ...words, '-h']),
      node([BIN, ...words, ...written(command, completed(command, []), apart), '--nonesuch', '--help']),
    ]);
    assert.deepEqual([long.code, long.stderr], [0, ''], name);
    assert.ok(long.stdout.startsWith(`usage: ${name}`), name);
    for (const word of Object.keys(command.arguments ?? {})) assert.ok(long.stdout.includes(`\n  <${word}>`), word);
    for (const flag of Object.keys(command.flags ?? {})) assert.ok(long.stdout.includes(`\n  --${flag}`), flag);
    assert.deepEqual(short, long, name);
    assert.deepEqual(among, long, name);
  }));
  assert.deepEqual(await readdir(root), []);
});

void test('each module of cli/ that runs by its path answers as its command does', async () => {
  const modules = (await walk(CLI, /\.mjs$/u)).filter((file) => !/[\\/](?:test|docs|commands|bin)[\\/]/u.test(file));
  /** @type {Map<string, string | null>} */
  const programs = new Map();
  for (const file of modules) {
    const call = /\bcommandLine\(import\.meta, (?:'([a-z-]+)'|\{)/u.exec(await readText(file));
    if (call !== null) programs.set(file, call[1] ?? null);
  }
  for (const [name, { module }] of Object.entries(COMMANDS)) {
    assert.equal(programs.get(join(CLI, module)), name, `${module} reads the command line of srl ${name}`);
  }

  await Promise.all([...programs].map(async ([file, command]) => {
    const unknown = await node([file, '--nonesuch']);
    assert.deepEqual([unknown.code, unknown.stdout], [1, ''], file);
    assert.match(unknown.stderr, /(?:there is no flag --nonesuch|the first word must be)/u, file);
    const help = await node([file, '--help']);
    assert.deepEqual([help.code, help.stderr], [0, ''], file);
    if (command !== null) assert.ok(help.stdout.startsWith(`usage: srl ${command}`), file);
  }));
  assert.deepEqual(await readdir(root), []);
});

void test('a module run through a link answers as it does by its own path', async () => {
  const links = await mkdtemp(join(tmpdir(), 'srl-links-'));
  try {
    // A linked package is what pnpm installs, and a linked file what a project may make.
    await symlink(CLI, join(links, 'cli'), 'junction');
    await symlink(join(CLI, 'layout.mjs'), join(links, 'layout.mjs'));
    for (const args of [['--help'], ['--nonesuch']]) {
      const direct = await node([join(CLI, 'layout.mjs'), ...args]);
      assert.notEqual(direct.stdout + direct.stderr, '');
      for (const file of [join(links, 'cli', 'layout.mjs'), join(links, 'layout.mjs')]) {
        assert.deepEqual(await node([file, ...args]), direct, `${file} ${args.join(' ')}`);
      }
    }
  } finally {
    await rm(links, { recursive: true, force: true });
  }
});

void test('a value follows its flag after a space or an equals sign', () => {
  for (const { words, command } of EVERY) {
    for (const [name, flag] of Object.entries(command.flags ?? {})) {
      const names = completed(command, [name]);
      const at = `srl ${words.join(' ')} --${name}`;
      const first = read(at, command, written(command, names, apart));
      assert.equal(first.refusal, null, at);
      assert.deepEqual(read(at, command, written(command, names, joined)), first, at);
      const { value } = sample(flag);
      assert.deepEqual(first.line?.[name], flag.repeats === true ? [value] : value, at);
    }
  }
});

void test('a flag without its value is refused, and the next flag is no value', () => {
  for (const { words, command } of EVERY) {
    for (const [name, flag] of Object.entries(command.flags ?? {})) {
      const at = `srl ${words.join(' ')} --${name}`;
      if (flag.type === 'switch') {
        assert.match(String(read(at, command, [`--${name}=yes`]).refusal), /takes no value, and it has "yes"/u, at);
        continue;
      }
      for (const args of [[`--${name}`], [`--${name}=`], [`--${name}`, '--help-me'], [`--${name}`, '']]) {
        assert.match(String(read(at, command, args).refusal), new RegExp(`^--${name} needs a value, as in --${name} `, 'u'), at);
      }
    }
  }
});

void test('a repeated flag keeps every value when it repeats, and the last one when it does not', () => {
  const { build } = COMMANDS;
  const { line } = read('srl build', build, ['--prerender', '/', '--out=a', '--prerender=/about', '--out=b']);
  assert.deepEqual([line?.prerender, line?.out], [['/', '/about'], 'b']);
});

void test('every rule between flags holds, from either side', () => {
  for (const { words, command } of EVERY) {
    const { flags = {}, anyOf = [] } = command;
    const at = `srl ${words.join(' ')}`;
    const refusalOf = (/** @type {readonly string[]} */ names) => String(read(at, command, written(command, names, joined)).refusal);

    for (const [name, { needs = [], required }] of Object.entries(flags)) {
      for (const other of [...needs, ...conflictsOf(flags, name)]) assert.ok(Object.hasOwn(flags, other), `${at} has --${other}`);

      const names = completed(command, [name]);
      if (needs.length > 0) {
        assert.match(refusalOf(names.filter((one) => !needs.includes(one))), new RegExp(`--${name} needs`, 'u'), at);
      }
      if (required === true) {
        assert.match(refusalOf(names.filter((one) => one !== name)), new RegExp(`^--${name} .*is missing`, 'u'), at);
      }
      for (const other of conflictsOf(flags, name)) {
        assert.match(refusalOf(completed(command, [name, other])), /can't go with/u, `${at} --${name} --${other}`);
      }
    }
    if (anyOf.length > 0) {
      assert.match(refusalOf(completed(command, []).filter((name) => !anyOf.includes(name))), /^it needs --/u, at);
    }
  }
});

void test('the rules between flags are these', () => {
  const artifact = ['--artifact', 'dist/web'];
  const composed = ['--compose-from', 'dist/web', '--out', 'composed'];
  /** @type {Array<[command: keyof typeof COMMANDS, args: string[], refusal: RegExp]>} */
  const cases = [
    ['build', ['--base', '/remotes/billing/1/'], /^--base needs --remote\.$/u],
    ['build', ['--proxy', '/api/=http://127.0.0.1:9'], /^--proxy needs --prerender or --pages\.$/u],
    ['build', ['--concurrency', '2'], /^--concurrency needs --prerender or --pages\.$/u],
    ['build', ['--renderer', 'node'], /^--renderer needs --prerender or --pages\.$/u],
    ['build', ['--remote', 'billing', '--worker', 'cache'], /^--remote can't go with --worker\.$/u],
    ['build', ['--remote', 'billing', '--remote-report', 'a.json'], /^--remote can't go with --remote-report\.$/u],
    ['build', ['--remote', 'billing', '--prerender', '/'], /^--remote can't go with --prerender\.$/u],
    ['build', ['--remote', 'billing', '--pages'], /^--remote can't go with --pages\.$/u],
    ['build', ['--compose-from', 'dist/web'], /^--compose-from needs --out\.$/u],
    ['build', [...composed, '--remote', 'billing'], /^--compose-from can't go with --remote\.$/u],
    ['build', [...composed, '--templates', 'bundle'], /^--compose-from can't go with --templates\.$/u],
    ['build', [...composed, '--worker', 'retire'], /^--compose-from can't go with --worker\.$/u],
    ['build', [...composed, '--prerender', '/'], /^--compose-from can't go with --prerender\.$/u],
    ['build', [...composed, '--pages'], /^--compose-from can't go with --pages\.$/u],
    ['preview', [], /^--artifact <dir> is missing\.$/u],
    ['prerender', [...artifact, '--out', 'site'], /^it needs --route or --pages\.$/u],
    ['prerender', [...artifact, '--out', 'site', '--pages'], /^--pages needs --record\.$/u],
    ['verify-http', ['dist/web', 'https://example.com', '--pages'], /^--pages needs --refreshed\.$/u],
    ['verify-http', ['dist/web', 'https://example.com', '--renderer', 'node'], /^--renderer needs --pages\.$/u],
    ['verify-http', ['dist/web', 'https://example.com', '--proxy', '/api/=http://a'], /^--proxy needs --pages\.$/u],
    ['check', ['--codes', '--app', 'web'], /^--codes can't go with --app\.$/u],
    ['check', ['--codes', '--write'], /^--codes can't go with --write\.$/u],
    ['model', ['--json', '--element', 'user-card'], /^--json can't go with --element\.$/u],
    ['model', ['--json', '--custom-elements'], /^--json can't go with --custom-elements\.$/u],
    ['layout', [], /^it needs --deploy-pairs or --apps\.$/u],
    ['layout', ['--apps', '--deploy-pairs'], /^--apps can't go with --deploy-pairs\.$/u],
  ];
  for (const [name, args, refusal] of cases) {
    assert.match(String(read(`srl ${name}`, COMMANDS[name], args).refusal), refusal, `srl ${name} ${args.join(' ')}`);
  }
  assert.equal(read('srl build', COMMANDS.build, [...composed, '--remote-report', 'release.json', '--force']).refusal, null);
});

void test('a value has to be one the flag takes', () => {
  /** @type {Array<[command: keyof typeof COMMANDS, args: string[], refusal: RegExp]>} */
  const cases = [
    ['build', ['--templates=nope'], /^--templates must be split, split-lazy or bundle: nope$/u],
    ['build', ['--worker=nope'], /^--worker must be cache or retire: nope$/u],
    ['build', ['--pages', '--renderer=constructor'], /^--renderer must be chrome or node: constructor$/u],
    ['build', ['--pages', '--concurrency=0'], /^--concurrency must be a number from 1 to 99: 0$/u],
    ['build', ['--pages', '--concurrency=100'], /^--concurrency must be a number from 1 to 99: 100$/u],
    ['build', ['--pages', '--proxy=/api'], /^--proxy \/api is not <prefix>=<origin>/u],
    ['serve', ['--port=8000x'], /^--port must be a number from 0 to 65535: 8000x$/u],
    ['preview', ['--artifact=a', '--port=1e3'], /^--port must be a number from 0 to 65535: 1e3$/u],
  ];
  for (const [name, args, refusal] of cases) {
    assert.match(String(read(`srl ${name}`, COMMANDS[name], args).refusal), refusal, `srl ${name} ${args.join(' ')}`);
  }
});

void test('a mistyped name gets the nearest one, and a name that is far from all gets none', async () => {
  const refusal = (/** @type {string[]} */ ...args) => String(read('srl serve', COMMANDS.serve, args).refusal);
  assert.equal(refusal('--prot', '1'), 'there is no flag --prot. Did you mean --port?');
  assert.equal(refusal('--Open'), 'there is no flag --Open. Did you mean --open?');
  assert.equal(refusal('--hepl'), 'there is no flag --hepl. Did you mean --help?');
  assert.equal(refusal('--constructor'), 'there is no flag --constructor.');
  assert.equal(refusal('-p'), 'there is no flag -p.');
  assert.match((await node([BIN, 'biuld'])).stderr, /^srl: unknown command "biuld"\. Did you mean build\?/u);
  assert.match((await node([BIN, 'g', 'compnent'])).stderr, /not "compnent"\. Did you mean component\?/u);
});

void test('a command whose JSON is a list of findings is refused with one', async () => {
  for (const [code, ...args] of [
    ['scaffold/usage', 'new', 'my-app', '--ap', 'web', '--json'],
    ['scaffold/usage', 'generate', 'nope', '--json'],
    ['scaffold/usage', 'generate', '--json'],
    ['scaffold/usage', 'g', 'c', 'user-card', '--json', '--style'],
    ['check/usage', 'check', '--subject', '--json'],
    ['check/usage', 'check', 'types', '--codes', '--json'],
  ]) {
    const answer = await node([BIN, ...args]);
    assert.deepEqual([answer.code, answer.stderr], [1, ''], args.join(' '));
    const { ok, diagnostics } = JSON.parse(answer.stdout);
    assert.deepEqual([ok, diagnostics.map((/** @type {{ code: string }} */ one) => one.code)], [false, [code]], args.join(' '));
  }
  assert.deepEqual(await readdir(root), []);
});

void test('srl --help lists every command, and loads no part of the toolchain', async () => {
  const { code, stdout } = await node([BIN, '--help']);
  assert.equal(code, 0);
  for (const [name, { summary }] of Object.entries(COMMANDS)) {
    assert.match(stdout, new RegExp(`^ {2}${name}(?:, [a-z])? `, 'mu'));
    assert.ok(stdout.replace(/\s+/gu, ' ').includes(summary.replaceAll('`', '')), name);
  }
  assert.deepEqual([(await node([BIN])).code, (await node([BIN, 'help'])).stdout], [1, stdout]);

  for (const file of ['bin/srl.mjs', 'commands/index.mjs', 'commands/help.mjs', 'commands/table.mjs', 'origin/upstream.mjs', 'diagnostics/json.mjs']) {
    const loaded = [...(await readText(join(CLI, file))).matchAll(/^import .* from '([^']+)';$/gmu)].map(([, from]) => String(from));
    for (const from of loaded) assert.match(from, /^(?:node:|\.\.?\/(?:commands\/|origin\/upstream|diagnostics\/json|help|table))/u, `${file} loads ${from}`);
  }
});
