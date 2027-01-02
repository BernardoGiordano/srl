import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { serveApplication } from '../dev/serve.mjs';
import { startUpdateSession } from '../dev/updates.mjs';
import { installedPackage, packageMounts, packageUrl, urlToFile } from '../package/interface.mjs';

/**
 * The installed packages a development origin serves. The import map decides which, and
 * every other file under `node_modules` stays without a URL. ADR-0172.
 */

/** @param {Record<string, string>} imports */
function documentWith(imports) {
  return `<!doctype html><html><head><script type="importmap">${JSON.stringify({ imports })}</script></head><body></body></html>\n`;
}

/** @param {string} file @param {string} text */
async function write(file, text) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

/** @param {string} dir @param {string} text The text of the package's one module. */
async function install(dir, text) {
  await write(join(dir, 'package.json'), '{}');
  await write(join(dir, 'dist', 'index.js'), text);
}

/**
 * A project with `web/` as its application and four packages installed. `linked` is a link
 * into a store, the way pnpm installs one.
 *
 * @param {(project: { root: string, app: { name: string, dir: string }, modules: string }) => Promise<void>} run
 */
async function withProject(run) {
  const root = await mkdtemp(join(tmpdir(), 'srl-packages-'));
  const modules = join(root, 'node_modules');
  const app = { name: 'web', dir: join(root, 'web') };
  try {
    await install(join(modules, 'flat'), 'flat');
    await install(join(modules, '@scope', 'name'), 'scoped');
    await install(join(modules, 'unnamed'), 'unnamed');
    await install(join(modules, '.store', 'linked@1'), 'linked 1');
    await install(join(modules, '.store', 'linked@2'), 'linked 2');
    await symlink(join(modules, '.store', 'linked@1'), join(modules, 'linked'), 'dir');
    await write(join(root, 'secret.js'), 'secret');
    await symlink(join(root, 'secret.js'), join(modules, 'flat', 'dist', 'escape.js'));
    await write(
      join(app.dir, 'index.html'),
      documentWith({
        flat: '/npm/flat/dist/index.js',
        '@scope/name': '/npm/@scope/name/dist/index.js',
        linked: '/npm/linked/dist/index.js',
        absent: '/npm/absent/dist/index.js',
      }),
    );
    await run({ root, app, modules });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * @param {{ name: string, dir: string }} app
 * @param {(get: (path: string) => Promise<{ status: number, body: string }>) => Promise<void>} run
 */
async function withServer(app, run) {
  const server = await serveApplication({ app, port: 0, watch: false });
  try {
    await run(async (path) => {
      const response = await fetch(new URL(path, server.url), { headers: { accept: '*/*', 'sec-fetch-mode': 'cors' } });
      return { status: response.status, body: await response.text() };
    });
  } finally {
    await server.close();
  }
}

void test('a URL under /npm/ names a package and a path in it', () => {
  assert.deepEqual(packageUrl('/npm/flat/dist/index.js?v=1'), { name: 'flat', path: 'dist/index.js' });
  assert.deepEqual(packageUrl('/npm/@scope/name/'), { name: '@scope/name', path: '' });
  for (const url of ['/npm/', '/npm/flat', '/npm/@scope/name', '/npm/../flat/x.js', '/npm/.bin/x', '/src/npm/flat/x.js']) {
    assert.equal(packageUrl(url), null, url);
  }
});

void test('the packages the import map names are served, and nothing else installed is', async () => {
  await withProject(async ({ app }) => {
    await withServer(app, async (get) => {
      assert.deepEqual(await get('/npm/flat/dist/index.js'), { status: 200, body: 'flat' });
      assert.deepEqual(await get('/npm/@scope/name/dist/index.js'), { status: 200, body: 'scoped' });
      assert.deepEqual(await get('/npm/linked/dist/index.js'), { status: 200, body: 'linked 1' });

      assert.equal((await get('/npm/unnamed/dist/index.js')).status, 404);
      assert.equal((await get('/npm/absent/dist/index.js')).status, 404);
      assert.equal((await get('/node_modules/flat/dist/index.js')).status, 404);

      // A link inside a package can't carry a request out of it, and neither can a path.
      assert.equal((await get('/npm/flat/dist/escape.js')).status, 403);
      assert.equal((await get('/npm/flat/..%2funnamed/dist/index.js')).status, 403);
    });
  });
});

void test('an edited import map and an updated package need no restart', async () => {
  await withProject(async ({ app, modules }) => {
    await withServer(app, async (get) => {
      const entry = join(app.dir, 'index.html');

      await writeFile(entry, documentWith({ unnamed: '/npm/unnamed/dist/index.js', linked: '/npm/linked/dist/index.js' }));
      await get('/');
      assert.equal((await get('/npm/unnamed/dist/index.js')).status, 200);
      assert.equal((await get('/npm/flat/dist/index.js')).status, 404);

      // Half an edit leaves the table as it was.
      await writeFile(entry, '<script type="importmap">{ "imports": { </script>');
      assert.equal((await get('/')).status, 200);
      assert.equal((await get('/npm/unnamed/dist/index.js')).status, 200);

      await writeFile(entry, documentWith({ linked: '/npm/linked/dist/index.js' }));
      assert.equal((await get('/npm/linked/dist/index.js')).body, 'linked 1');
      await unlink(join(modules, 'linked'));
      await symlink(join(modules, '.store', 'linked@2'), join(modules, 'linked'), 'dir');
      await get('/');
      assert.deepEqual(await get('/npm/linked/dist/index.js'), { status: 200, body: 'linked 2' });
    });
  });
});

void test('a check finds the file the server sends', async () => {
  await withProject(async ({ app, modules }) => {
    assert.equal(urlToFile(app.dir, '/npm/flat/dist/index.js'), join(modules, 'flat', 'dist', 'index.js'));
    assert.equal(installedPackage(app.dir, 'absent'), null);
    assert.equal(urlToFile(app.dir, '/npm/absent/x.js'), join(app.dir, 'npm', 'absent', 'x.js'));

    // The application's own install wins over one above it.
    await install(join(app.dir, 'node_modules', 'flat'), 'nearer');
    assert.deepEqual(packageMounts(app.dir, { flat: '/npm/flat/dist/index.js', 'flat/': '/npm/flat/' }), [
      ['/npm/flat/', join(app.dir, 'node_modules', 'flat')],
    ]);
  });
});

void test('a copy the application keeps is served as it was', async () => {
  await withProject(async ({ app }) => {
    await write(join(app.dir, 'vendor', 'flat.js'), 'a vendored copy');
    await write(join(app.dir, 'npm', 'flat', 'dist', 'index.js'), 'a directory of its own');
    await write(
      join(app.dir, 'index.html'),
      documentWith({ flat: '/vendor/flat.js', own: '/npm/flat/dist/index.js' }),
    );
    await withServer(app, async (get) => {
      assert.deepEqual(await get('/vendor/flat.js'), { status: 200, body: 'a vendored copy' });
      assert.deepEqual(await get('/npm/flat/dist/index.js'), { status: 200, body: 'a directory of its own' });
    });
    assert.equal(urlToFile(app.dir, '/npm/flat/dist/index.js'), join(app.dir, 'npm', 'flat', 'dist', 'index.js'));
  });
});

void test('the update session leaves installed packages alone', async () => {
  await withProject(async ({ app, modules }) => {
    /** @type {string[]} */
    const updates = [];
    const session = startUpdateSession({
      mounts: [
        ['/npm/flat/', join(modules, 'flat')],
        ['/', app.dir],
      ],
      batchMs: 50,
      log: (_format, ...values) => updates.push(...values),
    });
    const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      await pause(200);
      updates.length = 0;
      await writeFile(join(modules, 'flat', 'dist', 'index.js'), 'changed');
      await write(join(app.dir, 'src', 'main.js'), 'changed');
      for (let waited = 0; waited < 5000 && !updates.some((urls) => urls.includes('/src/main.js')); waited += 50) {
        await pause(50);
      }
      assert.ok(updates.some((urls) => urls.includes('/src/main.js')), updates.join(' '));
      assert.ok(!updates.some((urls) => urls.includes('/npm/')), updates.join(' '));
    } finally {
      await session.close();
    }
  });
});
