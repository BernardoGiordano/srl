import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { buildPackageBundles } from '../../tools/delivery/package-bundle.mjs';
import { hasErrors } from '../diagnostics/index.mjs';
import { emitProject } from '../scaffold/project.mjs';

/**
 * What `srl build` does with its command line.
 *
 * Every case runs the installed command in a committed `srl new` project that builds.
 * A flag the command drops therefore ends in a finished build, which the case sees.
 * `commands.test.mjs` holds the rules every command shares.
 */

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** The packages whose modules a page runs. A build refuses one from outside its project. */
const SHIPPED = ['lit', 'lit-element', 'lit-html', '@lit', '@preact'];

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
  const published = (/** @type {string} */ path) => !/[\\/](?:test|docs|dist|node_modules)$/u.test(path);
  await cp(join(REPO, 'source'), join(modules, '@srljs', 'core'), { recursive: true, filter: published });
  await cp(join(REPO, 'cli'), join(modules, '@srljs', 'cli'), { recursive: true, filter: published });

  // The project's types resolve into `dist/`, which a clone doesn't have.
  await buildPackageBundles({ into: join(modules, '@srljs', 'core', 'dist') });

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

void test('srl build refuses what it does not take before it builds anything', async () => {
  const composed = ['--compose-from=dist/web', `--out=${join(temporary, 'composed')}`];
  await assertRefused([
    [['--prerendr', '/'], /there is no flag --prerendr\. Did you mean --prerender\?/u],
    [['--app', 'web', '--prerendr=/'], /there is no flag --prerendr/u],
    [['--force=yes'], /--force takes no value/u],
    [['web'], /"web" belongs to no flag/u],
    [['--prerender', '/', '/about'], /"\/about" belongs to no flag/u],
    [['--prerender'], /--prerender needs a value, as in --prerender <route>/u],
    [['--out', '--force'], /--out needs a value, as in --out <dir>/u],
    [['--base=/remotes/nope/1/'], /--base needs --remote/u],
    [['--remote=nope', '--worker=cache'], /--remote can't go with --worker/u],
    [['--remote=nope', '--remote-report=nope.json'], /--remote can't go with --remote-report/u],
    [['--remote=nope', '--pages'], /--remote can't go with --pages/u],
    [['--concurrency=2'], /--concurrency needs --prerender or --pages/u],
    [['--renderer=node'], /--renderer needs --prerender or --pages/u],
    [['--proxy=/api/=http://127.0.0.1:9'], /--proxy needs --prerender or --pages/u],
    [[...composed, '--templates=bundle'], /--compose-from can't go with --templates/u],
    [[...composed, '--worker=retire'], /--compose-from can't go with --worker/u],
  ]);
});

void test('srl build passes each value on to what reads it', async () => {
  // Each value is refused by the part of the build that reads it, which quotes it.
  await assertRefused([
    [['--app=nope'], /No application "nope"/u],
    [['--remote=nope'], /nope/u],
    [['--base=/nope', '--remote=nope'], /publication base must be .*: \/nope/u],
    [['--remote-report=nope.json'], /nope\.json/u],
    [['--compose-from=nope', `--out=${join(temporary, 'composed')}`], /nope/u],
  ]);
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
