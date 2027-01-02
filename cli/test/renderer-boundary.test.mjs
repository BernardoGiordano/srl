import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';

import { REPO } from '../layout.mjs';

/**
 * Chrome and Node are two adapters of one interface. What both must follow is in
 * `page-render.mjs`, and neither knows the other. ADR-0166.
 */

const CLI = join(REPO, 'cli');
const CHROME = 'delivery/chrome-renderer.mjs';
const NODE = ['server/pool.mjs', 'server/worker.mjs', 'server/page.mjs', 'server/renderer.mjs', 'server/host.mjs'];

/** A module without its comments. @param {string} file */
async function sourceOf(file) {
  return (await readFile(join(CLI, file), 'utf8')).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
}

/**
 * The modules each module of the toolchain loads, by their path under `cli/`. A worker
 * thread's module counts, and so does one loaded on demand.
 *
 * @returns {Promise<Map<string, string[]>>}
 */
async function loads() {
  const files = (await readdir(CLI, { recursive: true })).filter(
    (file) => file.endsWith('.mjs') && !file.startsWith('test/') && !file.includes('node_modules'),
  );
  return new Map(
    await Promise.all(
      files.map(async (file) => {
        const source = await sourceOf(file);
        const named = source.matchAll(/(?:\bfrom|\bimport\s*\(?|\bnew URL\()\s*'(\.[^']+\.mjs)'/gu);
        return /** @type {const} */ ([
          file,
          [...named].map(([, path]) => relative(CLI, join(CLI, dirname(file), String(path)))),
        ]);
      }),
    ),
  );
}

/** @param {ReadonlyMap<string, readonly string[]>} graph @param {string} from @returns {Set<string>} */
function reachable(graph, from) {
  const found = new Set([from]);
  for (const file of found) for (const next of graph.get(file) ?? []) found.add(next);
  return found;
}

void test('neither renderer loads the other', async () => {
  const graph = await loads();
  for (const file of NODE) {
    assert.ok(graph.has(file), file);
    const found = reachable(graph, file);
    assert.ok(found.has('delivery/page-render.mjs'), `${file} follows the shared rules`);
    assert.ok(!found.has(CHROME), `${file} leads to ${CHROME}`);
    assert.ok(!found.has('delivery/prerender.mjs'), `${file} leads to the prerender stage`);
  }
  const chrome = [...reachable(graph, CHROME)];
  assert.ok(chrome.includes('delivery/page-render.mjs'));
  assert.deepEqual(chrome.filter((file) => file.startsWith('server/')), []);
});

void test('a server loads parse5 and the library, and no other package', async () => {
  const graph = await loads();
  /** @param {string} from */
  const packages = async (from) => {
    const sources = await Promise.all([...reachable(graph, from)].map((file) => sourceOf(file)));
    const named = sources.flatMap((source) => [...source.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*'((?:@[\w-]+\/)?[\w-]+)(?:\/[\w./-]+)?'/gu)]);
    return [...new Set(named.map(([, name]) => String(name)))].sort();
  };
  for (const file of NODE) assert.deepEqual((await packages(file)).filter((name) => !['@srljs/core', 'parse5'].includes(name)), [], file);

  // `srl prerender` loads Chrome's two packages only when it drives Chrome.
  assert.deepEqual(await packages('delivery/refresh-documents.mjs'), ['@srljs/core', 'chrome-launcher', 'parse5', 'puppeteer-core']);
});

void test('no module of the toolchain loads itself through another', async () => {
  const graph = await loads();
  const loops = [...graph].filter(([file, next]) => next.some((one) => reachable(graph, one).has(file)));
  assert.deepEqual(loops.map(([file]) => file), []);
});
