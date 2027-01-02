import assert from 'node:assert/strict';
import test from 'node:test';

import { LARGE_MODULE, STARTUP_CHUNK, startupGroup, startupModules } from '../delivery/startup-group.mjs';

/**
 * A module graph from each module's static imports. A name starting with `lib/` is the
 * library's, and a name in `large` is over the limit.
 *
 * @param {Record<string, string[]>} imports
 * @param {readonly string[]} [large]
 */
function graph(imports, large = []) {
  return {
    entry: 'main',
    owns: (/** @type {string} */ id) => !id.startsWith('lib/'),
    read: (/** @type {string} */ id) => {
      const importedIds = imports[id];
      if (importedIds === undefined) return null;
      return { importedIds, code: ' '.repeat(large.includes(id) ? LARGE_MODULE + 1 : LARGE_MODULE) };
    },
  };
}

/** @param {ReturnType<typeof graph>} facts */
const grouped = (facts) => [...startupModules(facts)].sort();

void test('the group holds the small application modules the entry reaches', () => {
  const facts = graph({
    main: ['service', 'lib/core'],
    service: ['format', 'lib/core'],
    format: [],
    page: ['format'],
    'lib/core': ['lib/signals'],
    'lib/signals': [],
  });
  assert.deepEqual(grouped(facts), ['format', 'service']);
});

void test('a large module and everything it imports keep their own chunks', () => {
  const facts = graph(
    { main: ['service'], service: ['icons', 'format'], icons: ['values'], values: [], format: [] },
    ['icons'],
  );
  assert.deepEqual(grouped(facts), ['format', 'service']);
});

void test('a module the library imports stays out of the group', () => {
  const facts = graph({
    main: ['service', 'lib/core'],
    service: ['lib/core'],
    'lib/core': ['vendored'],
    vendored: [],
  });
  assert.deepEqual(grouped(facts), ['service']);
});

void test('an import loop ends the walk', () => {
  const facts = graph({ main: ['left'], left: ['right'], right: ['left'] });
  assert.deepEqual(grouped(facts), ['left', 'right']);
});

void test('the bundler gets a chunk name for a grouped module and null for any other', () => {
  const { entry, owns, read } = graph({ main: ['service'], service: [], page: ['service'] });
  const { name } = startupGroup({ entry, owns });
  const context = { getModuleInfo: read };
  assert.equal(name('service', context), STARTUP_CHUNK);
  assert.equal(name('main', context), null);
  assert.equal(name('page', context), null);
});
