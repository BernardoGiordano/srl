import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { hasErrors } from '../diagnostics/index.mjs';
import { emitProject } from '../scaffold/project.mjs';

/**
 * How `srl build` reads its command line.
 *
 * Every case runs the installed command in a committed `srl new` project that builds.
 * A flag the command drops therefore ends in a finished build, which the case sees.
 */

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** The packages whose modules a page runs. A build refuses one from outside its project. */
const SHIPPED = ['lit', 'lit-element', 'lit-html', '@lit', '@preact'];

/** Every flag that takes a value, and what the command says when the value is missing. */
const MISSING = {
  '--app': /usage: --app <name>/u,
  '--out': /usage: npm run build -- --app <app> \[--remote <name>\] \[--out <directory>\]/u,
  '--remote': /usage: npm run build -- --app <app> --remote <name> \[--out <directory>\]/u,
  '--templates': /usage: --templates split\|split-lazy\|bundle/u,
  '--worker': /usage: --worker cache\|retire/u,
  '--base': /usage: --base \/remotes\/<name>\/<version>\//u,
  '--prerender': /usage: --prerender <route>, once per route/u,
  '--proxy': /usage: --proxy <prefix>=<origin>, once per prefix/u,
  '--concurrency': /usage: --concurrency <n>, from 1 to 99/u,
  '--renderer': /usage: --renderer chrome\|node/u,
  '--remote-report': /usage: --remote-report <artifact\.json>/u,
  '--compose-from': /usage: npm run build -- --app <app> --compose-from <shell-artifact> --out <directory>/u,
};

let temporary = '';
let project = '';

before(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), 'srl-build-flags-')));
  assert.equal(hasErrors(await emitProject(temporary, { name: 'my-app' })), false);
  project = join(temporary, 'my-app');

  // A second page, for the cases that prerender more than one. It is on the application's list.
  const routes = join(project, 'web', 'src', 'routes.js');
  const table = await readFile(routes, 'utf8');
  const [home] = /^ {2}\{ path: '',.*$/mu.exec(table) ?? [];
  assert.ok(home !== undefined, 'the new project has a home page');
  await writeFile(routes, table.replace(home, `${home}\n${home.replace("path: ''", "path: 'about', pages: true")}`));

  const modules = join(project, 'node_modules');
  await mkdir(modules);
  for (const name of await readdir(join(REPO, 'node_modules'))) {
    const installed = join(REPO, 'node_modules', name);
    if (SHIPPED.includes(name)) await cp(installed, join(modules, name), { recursive: true });
    else if (name !== '@srljs') await symlink(installed, join(modules, name));
  }
  const published = (/** @type {string} */ path) => !/[\\/](?:test|docs|node_modules)$/u.test(path);
  await cp(join(REPO, 'source'), join(modules, '@srljs', 'core'), { recursive: true, filter: published });
  await cp(join(REPO, 'cli'), join(modules, '@srljs', 'cli'), { recursive: true, filter: published });

  await git('init', '--quiet');
  await git('add', '.');
  await git(
    ...['-c', 'user.name=test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false'],
    ...['commit', '--quiet', '--message', 'A new project'],
  );
});

beforeEach(() => rm(join(project, 'dist'), { recursive: true, force: true }));

after(() => rm(temporary, { recursive: true, force: true }));

/** @param {string[]} args */
async function git(...args) {
  return (await run('git', args, { cwd: project })).stdout;
}

/**
 * Run `srl build` in the project, as its `build` script does.
 *
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
async function build(...args) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env };
  delete env.APP;
  delete env.SRL_ROOT;
  const bin = join(project, 'node_modules', '@srljs', 'cli', 'bin', 'srl.mjs');
  try {
    return { code: 0, ...(await run(process.execPath, [bin, 'build', ...args], { cwd: project, env })) };
  } catch (cause) {
    const failed = /** @type {{ code: number, stdout: string, stderr: string }} */ (cause);
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/** Nothing but the install is in the project beside its commit, so no build wrote there. */
async function assertNothingWritten() {
  assert.equal(await git('status', '--porcelain', '--ignored'), '!! node_modules/\n');
}

/**
 * Run every command at once. Each fails with its message and prints no artifact, and the
 * project holds no new file after them.
 *
 * @param {Array<[args: string[], message: RegExp]>} cases
 */
async function assertRefused(cases) {
  await Promise.all(
    cases.map(async ([args, message]) => {
      const line = `srl build ${args.join(' ')}`;
      const answer = await build(...args);
      assert.match(answer.stderr, message, line);
      assert.equal(answer.code, 1, line);
      assert.equal(answer.stdout, '', line);
    }),
  );
  await assertNothingWritten();
}

void test('srl build refuses a flag it does not know, and names it', async () => {
  await assertRefused([
    [['--prerendr', '/'], /'--prerendr'/u],
    [['--app', 'web', '--prerendr=/'], /'--prerendr'/u],
    [['-x'], /'-x'/u],
    [['--force=yes'], /'--force'/u],
  ]);
});

void test('srl build refuses a stray argument, and names it', async () => {
  await assertRefused([
    [['web'], /'web'/u],
    [['--prerender', '/', '/about'], /'\/about'/u],
  ]);
});

void test('srl build refuses a value flag with no value, and a flag is no value', async () => {
  await assertRefused(Object.entries(MISSING).map(([flag, usage]) => [[flag, '--force'], usage]));
  await assertRefused([
    [['--prerender'], MISSING['--prerender']],
    [['--prerender='], MISSING['--prerender']],
  ]);
});

void test('srl build --help prints every flag it takes, and builds nothing', async () => {
  const [long, short, among] = await Promise.all([
    build('--help'),
    build('-h'),
    build('--app', 'web', '--help'),
  ]);
  assert.equal(long.code, 0);
  assert.equal(long.stderr, '');
  assert.match(long.stdout, /^usage: srl build \[--app <name>\]/u);
  for (const flag of [...Object.keys(MISSING), '--force', '--pages']) {
    assert.ok(long.stdout.includes(`[${flag}`), `the help names ${flag}`);
  }
  assert.deepEqual(short, long);
  assert.deepEqual(among, long);
  await assertNothingWritten();
});

void test('srl build takes --flag value and --flag=value alike', async () => {
  // The command refuses each value by quoting it, which shows that it was read.
  /** @type {Array<[flag: string, value: string, message: RegExp, ...rest: string[]]>} */
  const cases = [
    ['--app', 'nope', /No application "nope"/u],
    ['--templates', 'nope', /template delivery must be one of .*: nope/u],
    ['--worker', 'nope', /--worker must be cache or retire, got nope/u],
    ['--concurrency', 'nope', /--concurrency must be a number from 1 to 99: nope/u],
    ['--renderer', 'nope', /--renderer must be chrome or node: nope/u],
    ['--proxy', '/nope', /--proxy \/nope is not <prefix>=<origin>/u, '--prerender=/'],
    ['--remote', 'nope', /nope/u],
    ['--base', '/nope', /publication base must be .*: \/nope/u, '--remote=nope'],
    ['--remote-report', 'nope.json', /nope\.json/u],
    ['--compose-from', 'nope', /nope/u, `--out=${join(temporary, 'composed')}`],
  ];
  await assertRefused(cases.map(([flag, value, message, ...rest]) => [[flag, value, ...rest], message]));
  await assertRefused(cases.map(([flag, value, message, ...rest]) => [[`${flag}=${value}`, ...rest], message]));
});

void test('srl build ships a rendered page for --prerender=/ and for each route after it', async () => {
  const out = join(temporary, 'built');
  const answer = await build(
    ...['--app=web', `--out=${out}`, '--renderer=node', '--prerender=/', '--prerender', '/about'],
  );
  assert.equal(answer.stderr, '');
  assert.equal(answer.code, 0);

  const empty = /<app-root><\/app-root>/u;
  const read = (/** @type {string} */ path) => readFile(join(out, 'public', path), 'utf8');
  assert.match(await read('index.csr.html'), empty);
  assert.doesNotMatch(await read('index.html'), empty);
  assert.doesNotMatch(await read('about/index.html'), empty);
  await assertNothingWritten();
});

void test('srl build renders the pages an application lists only when --pages asks', async () => {
  const [plain, asked] = await Promise.all([
    build('--app=web', `--out=${join(temporary, 'plain')}`),
    build('--app=web', `--out=${join(temporary, 'listed')}`, '--renderer=node', '--pages'),
  ]);
  assert.deepEqual([plain.code, asked.code], [0, 0], asked.stderr);
  await assert.rejects(readdir(join(temporary, 'plain', 'public', 'about')), { code: 'ENOENT' });
  const about = await readFile(join(temporary, 'listed', 'public', 'about', 'index.html'), 'utf8');
  assert.doesNotMatch(about, /<app-root><\/app-root>/u);
  await assertRefused([
    [['--remote=nope', '--pages'], /--pages belongs to a shell build/u],
    [['--proxy=/api/=http://127.0.0.1:9'], /--proxy .* needs --prerender or --pages/u],
  ]);
});

void test('srl build writes nothing when a route it is given matches no page', async () => {
  const out = join(temporary, 'unmatched');
  const answer = await build(...['--app=web', `--out=${out}`, '--renderer=node', '--prerender=/', '--prerender=/abuot']);
  assert.match(
    answer.stderr,
    /prerender: \/abuot: it answered 404 \(no route matches \/abuot\), so it has no document of its own\./u,
  );
  assert.equal(answer.code, 1);
  await assert.rejects(readdir(out), { code: 'ENOENT' });
});
