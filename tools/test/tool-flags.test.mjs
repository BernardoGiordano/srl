import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { limited } from '../../cli/delivery/limit.mjs';
import { REPO, readText, repoPath, walk } from '../../cli/layout.mjs';

/**
 * The repository's own tools read their flags through `cli/commands/`, so a mistyped flag
 * starts none of them. Several run for minutes or write into the checkout. ADR-0168.
 */

const run = promisify(execFile);
const PATIENCE_MS = 60_000;

/** @param {string[]} args */
async function node(...args) {
  try {
    return { code: 0, ...(await run(process.execPath, args, { cwd: REPO, timeout: PATIENCE_MS })) };
  } catch (cause) {
    const { code, stdout, stderr } = /** @type {{ code: number | null, stdout: string, stderr: string }} */ (cause);
    return { code, stdout, stderr };
  }
}

void test('each tool a script runs refuses an unknown flag, and answers --help', async () => {
  const { scripts } = /** @type {{ scripts: Record<string, string> }} */ (
    JSON.parse(await readText(join(REPO, 'package.json')))
  );
  const scripted = new Set(Object.values(scripts).flatMap((script) => script.match(/\btools\/[\w/-]+\.mjs/gu) ?? []));
  /** @type {string[]} */
  const programs = [];
  for (const file of await walk(join(REPO, 'tools'), /\.mjs$/u)) {
    const program = repoPath(file);
    if (program.startsWith('tools/test/')) continue;
    if ((await readText(file)).includes('commandLine(import.meta, ')) programs.push(program);
  }
  const unread = [...scripted].filter((program) => !programs.includes(program));
  assert.deepEqual(unread, [], 'these read their flags some other way');

  const turn = limited(4);
  await Promise.all(
    programs.map((program) =>
      turn(async () => {
        const unknown = await node(program, '--nonesuch');
        assert.deepEqual([unknown.code, unknown.stdout], [1, ''], program);
        assert.match(unknown.stderr, /^node \S+: there is no flag --nonesuch\.\n/u, program);

        const help = await node(program, '--help');
        assert.deepEqual([help.code, help.stderr], [0, ''], program);
        assert.ok(help.stdout.startsWith(`usage: node ${program}`), program);
      }),
    ),
  );
});
