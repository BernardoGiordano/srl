/**
 * The development server, an adapter over `cli/origin/`. ADR-0075.
 *
 *   node cli/dev/serve.mjs --app example --proxy /api/=http://127.0.0.1:8001
 *
 * It has no dependencies, so `npm start` works on a fresh clone. Only the template
 * announcement wants a parsed project. It imports the model lazily and declines when it
 * can't, which costs a round trip per template.
 *
 *   updates       what changed on disk, as the URL the browser knows it by.
 *                 `cli/dev/updates.mjs` owns the watching, the batching and the
 *                 delivery. Its tag goes into the response and never into the file.
 *   --proxy       forwards a URL prefix to a backend, upgrades included, so an
 *                 application develops on one origin. `cli/origin/forwarding.mjs`
 *                 owns the rule. ADR-0134, ADR-0149.
 *   templates     `app.manifest.json` is announced with `templateFiles`, as a built
 *                 artifact's is. `cli/delivery/source-manifest.mjs`.
 *   styles        an empty `<style type="text/tailwindcss" data-source="src/app.css">`
 *                 is filled with that stylesheet. `cli/dev/tailwind-source.mjs`. ADR-0137.
 *   revalidation  `no-cache` in place of the origin's `no-store` default, so a reload
 *                 gets 304s. ADR-0081.
 *   packages      each installed package the import map names, at `/npm/<package>/`.
 *                 ADR-0172.
 *   reach         127.0.0.1 unless `--host` names another address, with the origin's
 *                 Host admission ahead of every route. `--allowed-host` adds a
 *                 hostname. ADR-0131.
 *
 * `serveApplication` takes an application and its proxies and returns a bound origin, so a
 * test runs it in-process.
 */

import { realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { commandLine } from '../commands/index.mjs';
import { templateAnnouncer } from '../delivery/source-manifest.mjs';
import { printable } from '../diagnostics/index.mjs';
import { inlineTailwindSource } from './tailwind-source.mjs';
import { startUpdateSession } from './updates.mjs';
import { repoPath, selectedApp } from '../layout.mjs';
import { forwarding } from '../origin/forwarding.mjs';
import { reach, serveOrigin } from '../origin/index.mjs';
import { MOUNTS as LIBRARY_MOUNTS, extractImportMap, packageMounts } from '../package/interface.mjs';

/** @import { Upstream } from '../origin/types.js' */

/* ── The server ────────────────────────────────────────────────────────── */

/**
 * Serve one application, with live reload and any number of backends behind it.
 *
 * @param {object} options
 * @param {{ name: string, dir: string }} options.app
 * @param {number} [options.port] 0 for an ephemeral one, which is what a test wants.
 * @param {string | null} [options.host] `127.0.0.1` by default. Null binds every interface.
 * @param {ReadonlyArray<string>} [options.allowedHosts] Hostnames beyond the loopback
 *   names and IP literals that the origin answers for.
 * @param {boolean} [options.watch] Watch the mounts and reload the page.
 * @param {ReadonlyArray<Upstream>} [options.proxies]
 * @param {(format: string, ...values: string[]) => void} [options.log]
 * @returns {Promise<{ url: string, port: number, mounts: Array<[string, string]>, close: () => Promise<void> }>}
 */
export async function serveApplication(options) {
  const { app } = options;
  const watching = options.watch ?? true;
  const proxies = options.proxies ?? [];
  const log = options.log ?? (() => undefined);

  /**
   * URL prefix -> directory. The library mounts come from the package, which is
   * the same table the deployment and the test runner read, so this server cannot
   * serve a layout the other two do not.
   *
   * The application is last because its mount is `/`, which matches everything.
   * `mountPackages` keeps the installed packages between the two.
   *
   * @type {Array<[string, string]>}
   */
  const mounts = [...LIBRARY_MOUNTS, ['/', app.dir]];
  const entryDocument = join(app.dir, 'index.html');

  /**
   * Mount the packages an entry document's import map names, and only those. It runs for
   * every document sent, so a dependency added while serving needs no restart. A map that
   * doesn't parse changes nothing, because the browser reports it.
   *
   * Each target is a real path. The origin resolves a target once, and pnpm points a
   * package's link elsewhere on an update.
   *
   * @param {string} html
   */
  const mountPackages = (html) => {
    try {
      const { imports } = extractImportMap(html, entryDocument);
      const packages = packageMounts(app.dir, imports).map(
        ([prefix, dir]) => /** @type {[string, string]} */ ([prefix, realpathSync(dir)]),
      );
      mounts.splice(LIBRARY_MOUNTS.length, mounts.length - LIBRARY_MOUNTS.length - 1, ...packages);
    } catch {
      return;
    }
  };
  mountPackages(await readFile(entryDocument, 'utf8').catch(() => ''));

  const manifest = templateAnnouncer(app, log);

  /**
   * The watcher, the batching and the two update URLs, over the same mount table the
   * origin resolves forward. Null when not watching, which is what a suite wants,
   * because a recursive watch of the repository is the slowest thing this function
   * can start.
   */
  const updates = watching ? startUpdateSession({ mounts, log }) : null;

  const forwards = forwarding(proxies, { allowedHosts: options.allowedHosts ?? [], log });

  const running = await serveOrigin(
    {
      mounts,
      fallback: entryDocument,
      allowedHosts: options.allowedHosts ?? [],

      /**
       * Revalidation in place of the origin's `no-store`, which would send every module and
       * template whole on each reload. `no-cache` keeps the entry and asks before each use.
       *
       * The validator is built from size and mtime. A checkout that restores an old mtime at an
       * identical size is missed until the file is touched.
       */
      headers: () => ({ 'Cache-Control': 'no-cache' }),

      /**
       * Two documents are not the file on disk. The entry carries the reload
       * client while watching and its Tailwind input filled from `src/app.css`, and
       * the manifest carries the template list the build would have written. Every
       * other byte is streamed.
       */
      transform: async (file) => {
        if (file === manifest.file) return manifest.representation();
        if (file !== entryDocument) return null;
        const source = await readFile(file, 'utf8');
        mountPackages(source);
        const inlined = await inlineTailwindSource(source, app.dir);
        if (updates === null && inlined === null) return null;
        const html = inlined ?? source;
        return { body: Buffer.from(updates === null ? html : updates.inject(html), 'utf8') };
      },

      route: async (request, response, url) => {
        if (updates !== null && (await updates.route(request, response, url))) return true;
        return forwards.route(request, response, url);
      },
    },
    {
      port: options.port ?? 8000,
      host: options.host === undefined ? '127.0.0.1' : options.host,
      failed: (cause, request) => {
        log('  500  %s  %s', printable(request.url ?? '/'), printable(String(cause)));
      },
    },
  );

  // On the same signal as the update session, and for the same reason. Watching
  // means a human is about to load this page, and the model's first build is ~200 ms
  // of importing a compiler. A suite that asks for a server without one is asking
  // for a server rather than for a warm cache.
  if (updates !== null) manifest.warm();

  // Only a proxied prefix upgrades, since nothing on disk speaks a socket.
  running.server.on('upgrade', forwards.upgrade);

  return {
    url: running.url,
    port: running.port,
    mounts,
    // The server must not outlive its watchers. Closing the origin first refuses
    // new connections, and closing the session ends the open event streams, which
    // are the connections that would otherwise never close on their own. A joined
    // socket has left the server's books, so it is ended here.
    close: async () => {
      forwards.close();
      await running.close();
      await updates?.close();
    },
  };
}

/* ── As a command ──────────────────────────────────────────────────────────
 *
 * Guarded, so importing `serveApplication` above costs no argument parsing, no
 * port and no exit codes.
 */

const line = commandLine(import.meta, 'serve');
if (line !== null) {
  const { port, host, 'allowed-host': allowedHosts, proxy: proxies } = line;
  const app = await selectedApp(line.app);
  const watching = !line['no-watch'];

  try {
    await stat(join(app.dir, 'index.html'));
  } catch {
    console.error('\n  %s/index.html does not exist.', app.name);
    console.error('  --app names a directory in the repository root that holds an application.\n');
    process.exit(1);
  }

  const server = await serveApplication({
    app,
    port,
    host,
    allowedHosts,
    watch: watching,
    proxies,
    log: (format, ...values) => {
      console.log(format, ...values);
    },
  });

  const { address, exposed } = reach(host, server.port);
  console.log('\n  %s', address);
  if (exposed) {
    console.log('  listening on %s, so other machines on this network can reach it', host);
  }
  for (const [prefix, dir] of server.mounts) {
    console.log('  %s -> %s', prefix.padEnd(13), repoPath(dir) || '.');
  }
  for (const { prefix, origin } of proxies) {
    console.log('  %s -> %s', `${prefix}/`.padEnd(13), origin.origin);
  }
  console.log('  %s\n', watching ? 'watching for changes' : 'watch disabled');

  if (line.open) {
    const opener =
      process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    void import('node:child_process').then(({ spawn }) => {
      spawn(opener, [address], {
        stdio: 'ignore',
        detached: true,
      }).unref();
    });
  }
}
