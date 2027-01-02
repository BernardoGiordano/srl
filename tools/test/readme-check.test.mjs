import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { errors } from '../../cli/diagnostics/index.mjs';
import { REPO } from '../../cli/layout.mjs';
import { checkReadme } from '../checks/readme-check.mjs';

/**
 * The documentation gate.
 *
 * The reference pages state which elements exist, what the template dialect accepts and
 * what each diagnostic code means. Their tables are generated rather than typed. These
 * tests pin the two properties that make that worth doing. The committed pages agree with
 * the source, and a page that stops agreeing fails rather than being quietly out of date.
 *
 * Every case works on a copy in a temporary directory. A test that rewrites the
 * repository's own page to prove it can is a test that leaves the repository dirty.
 */

/** The page the generator writes when `--file` says nothing. */
const TARGET = 'docs/reference/project-index.md';

/** @returns {Promise<string>} a scratch copy of the committed reference page */
async function copyReadme() {
  const dir = await mkdtemp(join(tmpdir(), 'readme-check-'));
  const file = join(dir, 'project-index.md');
  await writeFile(file, await readFile(join(REPO, TARGET), 'utf8'), 'utf8');
  return file;
}

void test('the committed reference pages agree with what generates them', async () => {
  const { diagnostics, drifted } = await checkReadme();
  assert.deepEqual(drifted, [], 'run `npm run docs:write` and commit the result');
  assert.deepEqual(
    errors(diagnostics).map((diagnostic) => diagnostic.code),
    [],
  );
});

void test('a hand-edited generated row is reported as drift', async () => {
  const file = await copyReadme();
  const text = await readFile(file, 'utf8');
  await writeFile(file, text.replace('`ui-table`', '`ui-grid`'), 'utf8');

  const { diagnostics, drifted } = await checkReadme({ file });
  assert.ok(drifted.includes('elements'), `expected the elements table to drift, got ${drifted.join(', ')}`);

  // The finding rather than a count. The page and the section it drifted in are both
  // on the diagnostic, which is what an editor underlines and a CI job reads.
  const [drift] = errors(diagnostics);
  assert.equal(drift?.code, 'docs/generated-drift');
  assert.ok(String(drift?.file).endsWith('project-index.md'));
  assert.match(String(drift?.message), /elements/u);

  // And the file is untouched until --write says otherwise.
  assert.ok((await readFile(file, 'utf8')).includes('`ui-grid`'));
});

void test('--write restores a drifted section and leaves the prose alone', async () => {
  const file = await copyReadme();
  const before = await readFile(file, 'utf8');
  await writeFile(file, before.replace('`ui-table`', '`ui-grid`'), 'utf8');

  await checkReadme({ file, write: true });
  const after = await readFile(file, 'utf8');

  assert.ok(!after.includes('`ui-grid`'));
  assert.deepEqual((await checkReadme({ file })).drifted, []);
  assert.equal(after, before, 'a rewrite of an unmodified document must be a no-op');
});

/** @param {string} file @returns {Promise<string[]>} */
async function codes(file) {
  return errors((await checkReadme({ file })).diagnostics).map((diagnostic) => diagnostic.code);
}

void test('a missing or unknown marker fails instead of being skipped', async () => {
  const file = await copyReadme();
  const text = await readFile(file, 'utf8');

  await writeFile(file, text.replace('<!-- generated:globals -->', '<!-- was here -->'), 'utf8');
  assert.deepEqual(await codes(file), ['docs/missing-marker']);

  await writeFile(file, `${text}\n<!-- generated:routes -->\n<!-- /generated:routes -->\n`, 'utf8');
  assert.deepEqual(await codes(file), ['docs/unknown-section']);

  await writeFile(file, `${text}\n<!-- generated:elements -->\n`, 'utf8');
  assert.deepEqual(await codes(file), ['docs/duplicate-marker']);
});

void test('a broken document is not rewritten, even with --write', async () => {
  const file = await copyReadme();
  const before = await readFile(file, 'utf8');
  await writeFile(file, before.replace('<!-- generated:globals -->', '<!-- was here -->'), 'utf8');
  const broken = await readFile(file, 'utf8');

  const { diagnostics, text } = await checkReadme({ file, write: true });
  assert.equal(text, null, 'there is no correct rewrite of a document missing a marker');
  assert.deepEqual(
    errors(diagnostics).map((diagnostic) => diagnostic.code),
    ['docs/missing-marker'],
  );
  assert.equal(await readFile(file, 'utf8'), broken, 'and nothing was written over it');
});

void test('the template dialect page drifts when a generated row is edited', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'readme-check-'));
  const file = join(dir, 'template-dialect.md');
  const text = await readFile(join(REPO, 'docs/reference/template-dialect.md'), 'utf8');
  await writeFile(file, text.replace('| Arrow function | `(item) => item.id` | no, `templates/expression-syntax` |', '| Arrow function | `(item) => item.id` | yes |'), 'utf8');

  const { drifted } = await checkReadme({ file });
  assert.deepEqual(drifted, ['dialect-expressions']);
});

void test('the CLI README drifts when it names another version than the manifest pins', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'readme-check-'));
  const file = join(dir, 'README.md');
  const text = await readFile(join(REPO, 'cli/README.md'), 'utf8');
  const { dependencies } = JSON.parse(await readFile(join(REPO, 'cli/package.json'), 'utf8'));
  await writeFile(file, text.replace(`Vite ${String(dependencies.vite)}`, 'Vite 8.0.0'), 'utf8');

  assert.deepEqual((await checkReadme({ file })).drifted, ['dependencies']);
});

void test('a page no generator owns is refused by name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'readme-check-'));
  const file = join(dir, 'unknown.md');
  await writeFile(file, '# Unknown\n', 'utf8');
  assert.deepEqual(await codes(file), ['docs/unknown-page']);
});
