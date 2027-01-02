/** Atomically switch one versioned artifact release pointer. */

import { readlink, rename, symlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import { commandLine } from '../commands/index.mjs';
import { verifyPublishedRelease } from './verify-release.mjs';

/**
 * Select a release as current, after proving its bytes match its report. The
 * versioned directory and the shared assets are hashed, so a release that drifted
 * after publication is never the one visitors get.
 *
 * @param {{ root: string, id: string }} options
 */
export async function activateReleasePointer(options) {
  const root = resolve(options.root);
  const id = options.id;
  if (!/^[0-9a-f]{12}-[0-9a-f]{12}$/u.test(id)) {
    throw new Error(`release-activate: invalid release id ${id}`);
  }
  const verified = await verifyPublishedRelease({
    releaseDir: join(root, 'releases', id),
    assetsDir: join(root, 'assets'),
  });
  if (verified.id !== id) {
    throw new Error(`release-activate: ${id} has no matching verified release report.`);
  }

  const current = join(root, 'current');
  let previous = null;
  try {
    const target = resolve(root, await readlink(current));
    const releases = join(root, 'releases');
    if (target !== releases && !target.startsWith(`${releases}${sep}`)) {
      throw new Error('release-activate: current points outside versioned releases.');
    }
    previous = basename(target);
  } catch (cause) {
    if (/** @type {NodeJS.ErrnoException} */ (cause).code !== 'ENOENT') throw cause;
  }

  const temporary = join(root, `.current-${id}-${String(process.pid)}`);
  await symlink(`releases/${id}`, temporary);
  await rename(temporary, current);
  return { current: id, previous };
}

const line = commandLine(import.meta, 'activate');
if (line !== null) {
  try {
    const { 'release-root': root, 'release-id': id } = line;
    process.stdout.write(`${JSON.stringify(await activateReleasePointer({ root, id }))}\n`);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  }
}
