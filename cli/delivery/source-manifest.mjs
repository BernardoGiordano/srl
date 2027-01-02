/**
 * What source delivery announces to the runtime, which is the checked-in
 * `app.manifest.json` plus the list of templates.
 *
 * `templateAnnouncement` in `build.mjs` writes the same `templateFiles` key for an artifact.
 * Here the list comes from `cli/project-model/` over the source on disk. Without it the
 * browser discovers each template from the module that just arrived, one round trip at a
 * time. ADR-0081.
 *
 * A Remote's markup is announced on that Remote's own entry. The router runs the Remote's
 * guard before `prepareRemote`, and a shell that prefetched the markup would spend the
 * request the guard exists to refuse. A template belongs to the Remote whose entry module it
 * sits beside.
 *
 * It returns null, which streams the file on disk unchanged, when the application configured
 * `templateBundle` by hand, when the project model threw on a half-typed module, and when
 * `typescript` is not installed. The model is imported lazily for that last case.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The publication base of one Remote entry, such as `/remotes/billing/`, or null for
 * an entry that names no root-absolute URL.
 *
 * Read off `url` rather than `mount`. `mount` is the route the Remote owns and `url`
 * is where its bytes are, and only the second says anything about where its markup
 * sits. The build enforces that the two agree with `/remotes/<name>/`
 * (`validateRemoteBase`); nothing here needs to, because a Remote served from
 * somewhere else simply claims the templates under wherever that is.
 *
 * @param {unknown} remote
 * @returns {string | null}
 */
function publicationBase(remote) {
  if (typeof remote !== 'object' || remote === null) return null;
  const url = /** @type {{ url?: unknown }} */ (remote).url;
  if (typeof url !== 'string' || !url.startsWith('/')) return null;
  const cut = url.lastIndexOf('/');
  return cut === -1 ? null : url.slice(0, cut + 1);
}

/**
 * The source manifest with `templateFiles` filled in, for the shell and for each
 * Remote.
 *
 * @param {Record<string, unknown>} source
 * @param {string[]} urls Every template URL the project ships, sorted.
 * @returns {Record<string, unknown>}
 */
function announce(source, urls) {
  const remotes = /** @type {unknown[]} */ (Array.isArray(source.remotes) ? source.remotes : []);
  const claimed = remotes.map((remote) => ({ remote, base: publicationBase(remote) }));

  /** @param {string} url */
  const isRemote = (url) => claimed.some(({ base }) => base !== null && url.startsWith(base));

  return {
    ...source,
    ...(claimed.length === 0
      ? {}
      : {
          remotes: claimed.map(({ remote, base }) =>
            base === null
              ? remote
              : {
                  .../** @type {Record<string, unknown>} */ (remote),
                  templateFiles: urls.filter((url) => url.startsWith(base)),
                },
          ),
        }),
    templateFiles: urls.filter((url) => !isRemote(url)),
  };
}

/**
 * The announcer for one application, ready to be an origin's `transform`.
 *
 * `file` is what a caller compares the resolved path against. `representation` is
 * what to send instead of the file's own bytes, or null to send those.
 *
 * It carries an `ETag` hashed from its own bytes, because the origin's is built from the
 * file on disk.
 *
 * The model is rebuilt per request. That costs 5 ms warm, because
 * `cli/project-model/parse.mjs` caches each parse by path, size and mtime. The first build
 * imports the TypeScript compiler, so `warm()` starts it early and a build in flight is
 * shared.
 *
 * @param {{ name: string, dir: string }} app
 * @param {(format: string, ...values: string[]) => void} log
 * @returns {{
 *   file: string,
 *   representation: () => Promise<import('../origin/types.js').Representation | null>,
 *   warm: () => void,
 * }}
 */
export function templateAnnouncer(app, log) {
  const file = join(app.dir, 'app.manifest.json');

  /** @type {Promise<import('../origin/types.js').Representation | null> | null} */
  let building = null;
  /** Reported once per distinct cause: a syntax error mid-edit reloads on every keystroke. */
  let reported = '';

  const build = async () => {
    const source = /** @type {Record<string, unknown>} */ (
      JSON.parse(await readFile(file, 'utf8'))
    );
    // The runtime prefers a bundle over a list, because seeding puts the markup in
    // the cache from bytes already in hand. A list beside one is requests for
    // templates nothing will ever read from the network.
    if (typeof source.templateBundle === 'string') return null;

    const { readProject, shippedTemplates } = await import('../project-model/index.mjs');
    const model = await readProject(app);
    const urls = shippedTemplates(model)
      .map((template) => String(template.url))
      .sort((left, right) => left.localeCompare(right));

    const body = Buffer.from(`${JSON.stringify(announce(source, urls), null, 2)}\n`, 'utf8');
    const digest = createHash('sha256').update(body).digest('hex').slice(0, 16);
    return { body, headers: { ETag: `"${digest}"` } };
  };

  const start = () => {
    building ??= build()
      .catch((cause) => {
        const message = String(cause);
        if (message !== reported) {
          reported = message;
          log('  templates  not announced: %s', message);
        }
        return null;
      })
      .finally(() => {
        building = null;
      });
    return building;
  };

  return {
    file,
    representation: start,
    // Started and not awaited. The cold build is ~200 ms of importing a compiler,
    // and paying it while the developer is still reading the startup banner is
    // better than paying it inside the first manifest request.
    warm: () => {
      void start();
    },
  };
}
