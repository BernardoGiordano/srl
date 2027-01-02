/**
 * The copy of an application's chunks that render threads run. ADR-0165.
 *
 * Node loads a module by its file, so the chunks are written to a temporary directory,
 * once for every thread of a pool. In the copy, `import.meta.url` is the URL a page knows
 * the chunk by, and each dynamic import goes through the thread, which notes the chunk it
 * names for the document's head.
 *
 * The copy goes when its pool closes or its process exits. A process that is killed runs
 * no cleanup, so the next pool removes what it left. The directory's name says whose it is.
 */

import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { within } from '../delivery/output-tree.mjs';

/** @import { ArtifactChunk } from '../delivery/artifact-report.mjs' */

/** The origin the built modules are named under, whichever page asks for them. */
export const MODULE_ORIGIN = 'http://srl.localhost';

/** Where the chunks are in the copy. Beside it, a page that loads its own modules has its own. */
export const APPLICATION = 'application';

/** Names the machine, because two containers can share the directory and number their processes alike. */
const PREFIX = `srl-render-${createHash('sha256').update(hostname()).digest('hex').slice(0, 8)}-`;

/**
 * @param {{ publicDir: string, chunks: ReadonlyArray<Pick<ArtifactChunk, 'path'>> }} application
 */
export function chunkCopy({ publicDir, chunks }) {
  /** Every directory this copy used, the current one last. @type {string[]} */
  const directories = [];
  const paths = new Set(chunks.map(({ path }) => path));
  /** @type {Promise<unknown>} */
  let writing = Promise.resolve();
  let claimed = false;

  const removeNow = () => {
    for (const directory of directories) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        // A thread was writing into it. The next pool removes the rest.
      }
    }
  };

  const write = async () => {
    const current = directories.at(-1);
    if (current !== undefined && (await isWhole(current, chunks))) return current;
    if (!claimed) {
      claimed = true;
      process.once('exit', removeNow);
      await removeAbandoned();
    }

    const directory = await mkdtemp(join(tmpdir(), `${PREFIX}${String(process.pid)}-`));
    directories.push(directory);
    try {
      await writeFile(join(directory, 'package.json'), '{"type":"module"}');
      await Promise.all(
        chunks.map(async ({ path }) => {
          const source = await readFile(within(publicDir, path), 'utf8');
          const file = within(join(directory, APPLICATION), path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, prepared(path, source, paths));
        }),
      );
    } catch (error) {
      directories.pop();
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    return directory;
  };

  return {
    /**
     * The directory that holds the copy. It is written on the first call, and again when a
     * file is gone, because systems clean their temporary directory.
     *
     * @returns {Promise<string>}
     */
    write: () => {
      const written = writing.then(write);
      writing = written.catch(() => undefined);
      return written;
    },

    /** Remove the copy. No thread may still run it. */
    remove: async () => {
      await writing;
      process.off('exit', removeNow);
      await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
      directories.length = 0;
    },
  };
}

/** @param {string} directory @param {ReadonlyArray<{ path: string }>} chunks */
async function isWhole(directory, chunks) {
  const files = [join(directory, 'package.json'), ...chunks.map(({ path }) => within(join(directory, APPLICATION), path))];
  return Promise.all(files.map((file) => access(file))).then(
    () => true,
    () => false,
  );
}

/** Remove the copies of this machine's processes that no longer run. */
async function removeAbandoned() {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) return;
      const pid = /^(\d+)-/u.exec(entry.name.slice(PREFIX.length))?.[1];
      if (pid === undefined || isRunning(Number(pid))) return;
      // Another user's copy stays, because this process may not remove it.
      await rm(join(tmpdir(), entry.name), { recursive: true, force: true }).catch(() => undefined);
    }),
  );
}

/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {{ code?: string }} */ (error).code === 'EPERM';
  }
}

/**
 * A chunk as Node runs it.
 *
 * @param {string} path
 * @param {string} source
 * @param {ReadonlySet<string>} paths Every chunk's path
 */
function prepared(path, source, paths) {
  return source
    .replaceAll('import.meta.url', JSON.stringify(`${MODULE_ORIGIN}/${path}`))
    .replace(/\bimport\(\s*([`'"])(\.{1,2}\/[^`'"]+\.js)\1\s*\)/gu, (whole, _quote, specifier) => {
      const named = new URL(String(specifier), `${MODULE_ORIGIN}/${path}`).pathname.slice(1);
      if (!paths.has(named)) return whole;
      return `globalThis[Symbol.for('srl.imported')](${JSON.stringify(named)},()=>${whole})`;
    });
}
