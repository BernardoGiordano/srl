import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

import { PUBLIC_MODULES, buildToolchainTypes } from '../delivery/package-types.mjs';

/**
 * The declarations `@srljs/cli` publishes.
 *
 * `npm run pack:check` installs them and typechecks a strict project against them. This
 * suite holds what that can't see, which is how little of the toolchain they name.
 */

const OUT = await mkdtemp(join(tmpdir(), 'srl-types-'));
after(() => rm(OUT, { force: true, recursive: true }));

const files = await buildToolchainTypes({ into: OUT });

/** @param {string} file */
const declaration = (file) => readFile(join(OUT, 'dist', 'types', file), 'utf8');

/** @param {string} text */
const namedFiles = (text) => [...new Set([...text.matchAll(/from ['"](\.[^'"]+)['"]/gu)].map((match) => match[1]))];

void test('each public module has a declaration', () => {
  for (const module of PUBLIC_MODULES) assert.ok(files.includes(module.replace(/\.mjs$/u, '.d.mts')), module);
});

void test('the server modules name one file of the toolchain', async () => {
  for (const module of ['server/host.d.mts', 'server/renderer.d.mts']) {
    assert.deepEqual(namedFiles(await declaration(module)), ['../origin/types.js'], module);
  }
  assert.deepEqual(namedFiles(await declaration('origin/types.d.ts')), []);
});

void test('an internal export is left out, with the imports only it needed', async () => {
  const host = await declaration('server/host.d.mts');
  assert.match(host, /export function serveArtifact\(/u);
  assert.doesNotMatch(host, /artifactOrigin|ArtifactReport/u);

  const build = await declaration('delivery/build.d.mts');
  assert.match(build, /export function buildArtifact\(/u);
  assert.doesNotMatch(build, /productionHtml|vite/u);
});
