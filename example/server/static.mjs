/**
 * The static half of this application's server, an adapter over `cli/origin/`. ADR-0075.
 *
 *   /             example/            this application
 *   /lib/         source/lib/         the framework
 *   /components/  source/components/  the shared collection
 *
 *   templates     `app.manifest.json` announced with `templateFiles`, as a built
 *                 artifact's is. ADR-0081.
 *   revalidation  `no-cache`, so a reload gets 304s for every file the developer did
 *                 not touch.
 *   updates       the development update session `npm start` runs, over this
 *                 application's own mounts. `cli/dev/updates.mjs`.
 *
 * The API, the auth cookie and the event stream must be same-origin with the page.
 * `SameSite=Strict` on the session cookie, `grants.api` comparing a remote's request against
 * a pathname, and `EventSource` inheriting the cookie all stop working once the API is on a
 * second port.
 *
 * `--api-only` never imports this module, so a deployment where nginx serves the files can
 * omit `cli/`.
 */

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { templateAnnouncer } from '../../cli/delivery/source-manifest.mjs';
import { startUpdateSession } from '../../cli/dev/updates.mjs';
import { createOrigin } from '../../cli/origin/index.mjs';
import { MOUNTS } from '../../cli/package/interface.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */

/**
 * The static handler for one application directory, and the call that stops what it
 * started.
 *
 * A factory rather than a per-request function, because the announcer holds a
 * model build across requests and the first one is worth starting before the
 * server is listening rather than inside the page's second request. It hands back a
 * `close` for the same reason the dev server does. An update session holds recursive
 * watches and open event streams, and a process that ends without releasing them waits
 * for a subscriber that will never disconnect on its own.
 *
 * @param {string} directory
 * @param {{ watch?: boolean }} [options]
 * @returns {{ handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>, close: () => Promise<void> }}
 */
export function staticOrigin(directory, options = {}) {
  // `resolve` rather than the argument as given, because server.mjs builds it from a
  // URL so it arrives with a trailing separator, and the project model compares
  // directory prefixes to decide which URL a template file is served at. `<dir>/` plus
  // `/` is a prefix nothing matches, which silently announces only the mounted
  // library's templates and none of the application's own.
  const appDir = resolve(directory);

  const manifest = templateAnnouncer({ name: 'example', dir: appDir }, (format, ...values) => {
    console.warn(`[example]${format}`, ...values);
  });
  manifest.warm();

  const mounts = /** @type {Array<[string, string]>} */ ([...MOUNTS, ['/', appDir]]);
  const entryDocument = join(appDir, 'index.html');

  const updates = (options.watch ?? true)
    ? startUpdateSession({
        mounts,
        log: (format, ...values) => {
          console.log(`[example]${format}`, ...values);
        },
      })
    : null;

  const { handle } = createOrigin({
    mounts,
    fallback: entryDocument,
    headers: () => ({ 'Cache-Control': 'no-cache' }),
    transform: async (file) => {
      if (file === manifest.file) return manifest.representation();
      if (updates === null || file !== entryDocument) return null;
      return { body: Buffer.from(updates.inject(await readFile(file, 'utf8')), 'utf8') };
    },
    route: (request, response, url) =>
      updates === null ? false : updates.route(request, response, url),
  });

  return { handle, close: async () => updates?.close() };
}
