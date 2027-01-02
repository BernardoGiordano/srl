/**
 * What an application declares about its own artifact benchmarks.
 *
 * The delivery workloads walk one application's lazy routes and talk to its backend, so the
 * harness reads both from `<app>/benchmark.json`.
 *
 *   {
 *     "backend": "test/fake-server.js",
 *     "lazyRoutes": [{ "id": "home", "path": "/", "tag": "home-page" }],
 *     "staleReleaseRoute": { "path": "/settings", "tag": "settings-page",
 *                            "module": "<app>/src/pages/settings-page.js" }
 *   }
 *
 * An application that ships no declaration contributes no artifact workloads and gets no
 * fake backend behind its origin.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** @import { ArtifactDeclaration } from './types.js' */

/** The file an application declares its artifact benchmarks in. */
export const DECLARATION_FILE = 'benchmark.json';

/**
 * @param {{ name: string, dir: string }} app
 * @returns {ArtifactDeclaration | null}
 */
export function artifactDeclaration(app) {
  const file = join(app.dir, DECLARATION_FILE);
  if (!existsSync(file)) return null;
  const declared = /** @type {ArtifactDeclaration} */ (JSON.parse(readFileSync(file, 'utf8')));
  return { ...declared, app: app.name };
}
