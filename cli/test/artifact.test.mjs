import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PROBE_CONTROL_PIN, PROBE_CONTROL_URL, PROBE_EMPTY_URL, PROBE_PIN, PROBE_SPECIFIER, PROBE_URL } from '@srljs/core/lib/core/foundation/pins.js';

import { REPORT, readReport } from '../delivery/artifact-report.mjs';
import { buildArtifact, buildRemoteArtifact, composeArtifact, productionHtml } from '../delivery/build.mjs';
import { entryHints } from '../delivery/document-head.mjs';
import { minifyTemplate } from '../delivery/template-html.mjs';
import { prepareRemoteRelease } from '../delivery/remote-release.mjs';
import { REPO, apps, walk } from '../layout.mjs';

/** @import { ArtifactFile, RemoteArtifactReport } from '../delivery/artifact-report.mjs' */
/** @import { RemoteReleaseReport } from '../delivery/remote-release.mjs' */

const RELEASE = {
  commit: '0000000000000000000000000000000000000000',
  sourceDateEpoch: 0,
};

/** @returns {Promise<{ name: string, dir: string }>} */
async function example() {
  const app = (await apps()).find((candidate) => candidate.name === 'example');
  assert.ok(app !== undefined, 'example is the application with runtime Remotes');
  return app;
}

/** @param {{ files: ArtifactFile[] }} report @returns {ReadonlyArray<ArtifactFile>} */
function filesOf(report) {
  return report.files;
}

void test('example composes independently verified Remote artifacts', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'example-independent-remotes-'));
  try {
    const app = await example();
    const [billing, analytics] = await Promise.all([
      buildRemoteArtifact({
        app,
        name: 'billing',
        outDir: join(temporary, 'billing'),
        release: RELEASE,
      }),
      buildRemoteArtifact({
        app,
        name: 'analytics',
        outDir: join(temporary, 'analytics'),
        release: RELEASE,
      }),
    ]);
    assert.equal(billing.kind, 'remote');
    assert.equal(analytics.kind, 'remote');
    assert.notEqual(billing.root, analytics.root);
    const billingTransport = billing.remote;
    const analyticsTransport = analytics.remote;
    assert.equal(billingTransport.name, 'billing');
    assert.equal(analyticsTransport.name, 'analytics');
    assert.match(billingTransport.url, /^\/remotes\/billing\/0+\/assets\/remote-entry-[A-Za-z0-9_-]{8}\.js$/u);
    assert.match(analyticsTransport.url, /^\/remotes\/analytics\/0+\/assets\/remote-entry-[A-Za-z0-9_-]{8}\.js$/u);
    assert.ok(billingTransport.assets.some((asset) => asset.type === 'style'));
    // Split delivery is the default, so a Remote's templates are files its own
    // components fetch and there is nothing for the shell to preload. ADR-0081.
    // Each one still carries an asset record, so composition can pin it in the
    // shell's import map. ADR-0129.
    const billingTemplates = billingTransport.assets
      .filter((asset) => asset.type === 'template')
      .map((asset) => asset.url);
    assert.ok(billingTransport.templateFiles.length > 0);
    assert.deepEqual([...billingTemplates].sort(), [...billingTransport.templateFiles].sort());
    assert.ok(billingTransport.assets.some((asset) => asset.type === 'locale'));
    assert.ok(
      billingTransport.templateFiles.every((url) => url.startsWith(String(billing.base))),
      'a Remote named a template outside its own publication base',
    );
    assert.ok(analyticsTransport.assets.some((asset) => asset.type === 'style'));
    assert.deepEqual(analyticsTransport.shared, []);
    assert.ok(billingTransport.shared.includes('@core/foundation/reactive.js'));
    assert.equal(billingTransport.templates, undefined);
    assert.deepEqual(billingTransport.locales, [
      '/remotes/billing/0000000000000000000000000000000000000000/i18n/{locale}.json',
    ]);

    const billingCode = await readFile(
      join(String(billing.root), 'public', String(billing.entry)),
      'utf8',
    );
    assert.match(billingCode, /from"@core\/|from"@components\//u);
    assert.doesNotMatch(billingCode, /source\/lib|source\/components/u);
    const billingChunks = /** @type {Array<{ modules: string[] }>} */ (billing.chunks);
    assert.ok(
      billingChunks.flatMap((chunk) => chunk.modules).every(
        (module) => module.startsWith('example/remotes/billing/') || module.startsWith('\0'),
      ),
      'Billing artifact bundled shell-owned modules',
    );

    const shell = await buildArtifact({
      app,
      outDir: join(temporary, 'shell'),
      release: RELEASE,
      remotes: [billing, analytics],
    });
    const composed = shell.remotes;
    assert.deepEqual(composed.map((remote) => remote.name), ['billing', 'analytics']);
    assert.equal(composed[0]?.url, billingTransport.url);
    assert.equal(composed[0]?.mount, '/billing');
    assert.equal(composed[1]?.url, analyticsTransport.url);

    const shellChunks = /** @type {Array<{ path: string, modules: string[] }>} */ (shell.chunks);
    assert.ok(
      shellChunks
        .flatMap((chunk) => chunk.modules)
        .every((module) => !module.startsWith('example/remotes/')),
      'shell artifact bundled a Remote implementation',
    );

    // The application's small startup modules share one chunk. The root module is
    // outside it, because startup evaluates it last. ADR-0156.
    const startup = shellChunks.filter((chunk) => chunk.path.startsWith('assets/startup-'));
    assert.equal(startup.length, 1);
    const startupModules = startup[0]?.modules ?? [];
    assert.ok(startupModules.includes('example/src/services/sales-service.js'));
    assert.ok(startupModules.every((module) => module.startsWith('example/src/')));
    assert.ok(!startupModules.includes('example/src/app-root.js'));
    assert.ok(!startupModules.includes('example/src/main.js'));

    const shared = /** @type {Record<string, string>} */ (shell.shared);
    assert.deepEqual(Object.keys(shared), [...billingTransport.shared].sort());
    assert.ok(Object.values(shared).every((url) => /^\/assets\/shared\//u.test(url)));

    const publicRoot = join(String(shell.root), 'public');
    const manifest = JSON.parse(await readFile(join(publicRoot, 'app.manifest.json'), 'utf8'));
    assert.deepEqual(manifest.remotes, composed);

    // Lit is vendored inside the library, so THIRD_PARTY_LICENSES.md attributes it to
    // the library's package. Its own notices ship only as legal comments in the chunks.
    const shellCode = await Promise.all(
      (await walk(publicRoot, /\.js$/u)).map((path) => readFile(path, 'utf8')),
    );
    assert.ok(
      shellCode.some((source) => source.includes('SPDX-License-Identifier: BSD-3-Clause')),
      'minification dropped the vendored Lit notices',
    );

    // Under split delivery the manifest names every template and no bundle, which
    // lets startup put them in flight instead of the browser learning each URL from
    // the component module that just arrived. It names them grouped by the chunk that
    // holds each naming module, so the entry closure can go first. ADR-0081.
    const shellTemplates = /** @type {{ files: string[] }} */ (
      /** @type {Record<string, unknown>} */ (shell).templates
    );
    assert.equal(manifest.templateBundle, undefined);
    assert.equal(manifest.templateFiles, undefined, 'split emitted the flat list as well');
    const groups = /** @type {Record<string, string[]>} */ (manifest.templateGroups);
    assert.deepEqual(
      Object.values(groups).flat().sort(),
      shellTemplates.files.map((path) => `/${path}`).sort(),
    );
    // `entry` first, and a real group rather than an empty ceremonial one. Startup
    // step 3 starts exactly this, so a build that grouped everything under a route
    // chunk would leave the first paint discovering its own markup.
    assert.equal(Object.keys(groups)[0], 'entry');
    assert.ok((groups.entry ?? []).length > 0, 'the entry group is empty');
    assert.ok(
      Object.keys(groups).every((name) => name === 'entry' || name.startsWith('chunk:')),
      'a template group is named neither `entry` nor `chunk:<path>`',
    );
    // Every `chunk:` key names a chunk the artifact actually emitted. A key that
    // named nothing would be a group no consumer could ever ask for.
    const emittedChunks = new Set(shellChunks.map((chunk) => chunk.path));
    assert.ok(
      Object.keys(groups)
        .filter((name) => name !== 'entry')
        .every((name) => emittedChunks.has(name.slice('chunk:'.length))),
      'a template group names a chunk the artifact does not emit',
    );
    // Every locale bundle is emitted hash-named under `assets/`, so it is served
    // immutable like everything else there, and the manifest says which file each
    // declared URL is served from. A hash cannot live in a `{locale}` pattern, and
    // startup step 4 is on the critical path. ADR-0083.
    const bundleFiles = /** @type {Record<string, string>} */ (manifest.i18n.bundleFiles);
    assert.deepEqual(
      Object.keys(bundleFiles).sort(),
      ['/i18n/ar.json', '/i18n/en.json', '/i18n/it.json'],
    );
    for (const [declared, emitted] of Object.entries(bundleFiles)) {
      assert.match(emitted, /^\/assets\/i18n\/[a-z-]+-[0-9a-f]{16}\.json$/u);
      const file = filesOf(shell).find((candidate) => candidate.path === `public${emitted}`);
      assert.ok(file !== undefined, `${emitted} is not in the payload`);
      assert.equal(file.cache, 'immutable');
      assert.equal(
        await readFile(join(publicRoot, emitted.slice(1)), 'utf8'),
        await readFile(join(app.dir, declared.slice(1)), 'utf8'),
        `${emitted} is not the bytes ${declared} declares`,
      );
    }
    assert.ok(
      filesOf(shell).every((file) => !/^public\/i18n\//u.test(file.path)),
      'a locale bundle was also emitted at its declared URL',
    );

    const html = await readFile(join(publicRoot, 'index.html'), 'utf8');
    const importMapSource = /<script type="importmap">([^<]+)<\/script>/u.exec(html)?.[1];
    assert.ok(importMapSource !== undefined);
    const importMap = JSON.parse(importMapSource);
    const { [PROBE_SPECIFIER]: probe, ...facades } = importMap.imports;
    assert.deepEqual(facades, shared);

    // The import map is the page's one pin table. Every template, locale file and
    // remote asset the manifest names carries a pin there, the stylesheet's link
    // repeats its own, and the probe is pinned to bytes it never has. ADR-0129.
    assert.equal(probe, PROBE_URL);
    assert.equal(importMap.integrity[PROBE_CONTROL_URL], PROBE_CONTROL_PIN);
    assert.equal(importMap.integrity[PROBE_EMPTY_URL], PROBE_PIN);
    assert.equal(importMap.integrity[String(probe)], PROBE_PIN);
    for (const url of [
      ...Object.values(groups).flat(),
      ...Object.values(bundleFiles),
      ...[billingTransport, analyticsTransport].flatMap((transport) =>
        transport.assets.map((asset) => asset.url),
      ),
    ]) {
      assert.match(String(importMap.integrity[url]), /^sha384-/u, `${url} is not pinned`);
    }
    const stylesheet = /<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/u.exec(html);
    assert.ok(stylesheet !== null, 'the document links no stylesheet');
    assert.ok(
      stylesheet[0].includes(`integrity="${String(importMap.integrity[String(stylesheet[1])])}"`),
      'the stylesheet link does not carry its pin',
    );
    assert.match(shell.security.csp, /form-action 'self'/u);

    // The document names the graph the report holds, and names it with the digests
    // the map above pins, so a hint and the module request it is for are one
    // transfer rather than two. ADR-0080.
    const hinted = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"[^>]*>/gu)];
    assert.deepEqual(
      hinted.map(([, href]) => href).sort(),
      [...new Set(entryHints(shell).flatMap((hint) => (hint.rel === 'modulepreload' ? [hint.href] : [])))].sort(),
    );
    for (const [tag, href] of hinted) {
      assert.ok(
        String(tag).includes(`integrity="${String(importMap.integrity[String(href)])}"`),
        `${String(href)} is hinted under a digest the import map does not pin`,
      );
    }
    assert.ok(!html.includes(`rel="modulepreload" href="/${String(shell.entry)}"`));
    assert.ok(html.includes('<link rel="preload" href="/app.manifest.json" as="fetch" crossorigin="">'));
    for (const transport of [billingTransport, analyticsTransport]) {
      for (const asset of transport.assets) {
        assert.equal(importMap.integrity[asset.url], asset.integrity);
      }
    }

    /**
     * @param {RemoteArtifactReport} report
     * @param {string} label
     * @returns {Promise<RemoteReleaseReport & { root: string }>}
     */
    const retain = async (report, label) => {
      const prepared = join(temporary, `prepared-${label}`);
      await prepareRemoteRelease({
        artifactRoot: report.root,
        outDir: prepared,
        allowExperimental: true,
      });
      const root = join(prepared, 'release');
      const release = /** @type {RemoteReleaseReport} */ (
        /** @type {unknown} */ (JSON.parse(await readFile(join(root, 'release.json'), 'utf8')))
      );
      return { ...release, root };
    };
    const [billingRelease, analyticsRelease] = await Promise.all([
      retain(billing, 'billing'),
      retain(analytics, 'analytics'),
    ]);
    const newerBilling = await buildRemoteArtifact({
      app,
      name: 'billing',
      outDir: join(temporary, 'billing-new'),
      base: `/remotes/billing/${'1'.repeat(40)}/`,
      release: { commit: '1'.repeat(40), sourceDateEpoch: 1 },
    });
    const newerBillingRelease = await retain(newerBilling, 'billing-new');
    const recomposed = await composeArtifact({
      app,
      artifactRoot: String(shell.root),
      outDir: join(temporary, 'shell-new-billing'),
      remotes: [newerBillingRelease, analyticsRelease],
    });
    assert.match(
      recomposed.remotes.find((remote) => remote.name === 'billing')?.url ?? '',
      new RegExp(`/remotes/billing/${'1'.repeat(40)}/`, 'u'),
    );
    assert.equal(
      recomposed.remotes.find((remote) => remote.name === 'analytics')?.url,
      analyticsTransport.url,
    );
    const mutableCompositionPaths = new Set(['public/app.manifest.json', 'public/index.csr.html', 'public/index.html']);
    /** @param {{ files: ArtifactFile[] }} report */
    const implementationFiles = (report) =>
      filesOf(report).filter((file) => !mutableCompositionPaths.has(file.path));
    assert.deepEqual(
      implementationFiles(recomposed),
      implementationFiles(shell),
      'Remote-only composition changed shell implementation bytes',
    );
    const recomposedHtml = await readFile(
      join(String(recomposed.root), 'public', 'index.html'),
      'utf8',
    );
    const recomposedImportMapSource = /<script type="importmap">([^<]+)<\/script>/u.exec(
      recomposedHtml,
    )?.[1];
    const recomposedSecurity = /** @type {{ importMap: { source: string, sha256: string }, csp: string }} */ (
      recomposed.security
    );
    assert.equal(recomposedImportMapSource, recomposedSecurity.importMap.source);
    assert.ok(recomposedSecurity.csp.includes(`'${recomposedSecurity.importMap.sha256}'`));

    // A release srl 1.2 published carries an artifact.json of version 1. Composition reads
    // release.json, so a shell can still go back to it.
    const oldReport = join(billingRelease.root, REPORT);
    const oldSource = (await readFile(oldReport, 'utf8')).replace(/"version": \d+/u, '"version": 1');
    await writeFile(oldReport, oldSource);
    const { root: billingRoot, ...published } = billingRelease;
    const files = published.files.map((file) =>
      file.path === REPORT
        ? { ...file, bytes: Buffer.byteLength(oldSource), sha256: createHash('sha256').update(oldSource).digest('hex') }
        : file,
    );
    await writeFile(join(billingRoot, 'release.json'), JSON.stringify({ ...published, files }));
    await assert.rejects(readReport(billingRoot), /report version 1 is too old.*build this Remote again/u);

    const rolledBack = await composeArtifact({
      app,
      artifactRoot: String(recomposed.root),
      outDir: join(temporary, 'shell-rolled-back'),
      remotes: [{ ...billingRelease, files }, analyticsRelease],
    });
    assert.deepEqual(
      filesOf(rolledBack),
      filesOf(shell),
      'Remote-only rollback did not restore original shell payload bytes',
    );

    // The descriptor is the one part of a release that release.json doesn't hash, so
    // composition recomputes it from the published bytes. ADR-0132.
    const descriptor = newerBillingRelease.remote;
    const [firstAsset] = descriptor.assets;
    const [otherAsset] = analyticsRelease.remote.assets;
    assert.ok(firstAsset !== undefined && otherAsset !== undefined);
    const injected = {
      ...newerBillingRelease,
      remote: {
        ...descriptor,
        assets: [
          ...descriptor.assets,
          {
            type: /** @type {const} */ ('module'),
            url: `${newerBillingRelease.public.base}x</script><script>alert(1)</script>.js`,
            integrity: firstAsset.integrity,
          },
        ],
      },
    };
    const repinned = {
      ...newerBillingRelease,
      remote: {
        ...descriptor,
        assets: [{ ...firstAsset, integrity: otherAsset.integrity }, ...descriptor.assets.slice(1)],
      },
    };
    for (const [remote, refusal] of /** @type {const} */ ([
      [injected, /Remote billing names .*<\/script>.*, which it didn't publish/u],
      [repinned, /Remote billing pins .* to bytes the file doesn't hold/u],
    ])) {
      await assert.rejects(
        composeArtifact({
          app,
          artifactRoot: shell.root,
          outDir: join(temporary, 'shell-descriptor'),
          remotes: [remote, analyticsRelease],
        }),
        refusal,
      );
    }

    const tamperedRelease = /** @type {{ files: Array<{ target: string, path: string }> }} */ (
      /** @type {unknown} */ (newerBillingRelease)
    );
    const tamperedModule = tamperedRelease.files.find(
      (file) => file.target === 'release' && file.path.endsWith('.js'),
    );
    assert.ok(tamperedModule !== undefined);
    await rm(join(newerBillingRelease.root, tamperedModule.path));
    await assert.rejects(
      composeArtifact({
        app,
        artifactRoot: shell.root,
        outDir: join(temporary, 'shell-tampered'),
        remotes: [newerBillingRelease, analyticsRelease],
      }),
      /ENOENT|hash mismatch/u,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('example shell refuses an incomplete Remote composition', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'example-missing-remote-'));
  try {
    await assert.rejects(
      buildArtifact({ app: await example(), outDir: join(temporary, 'output'), release: RELEASE }),
      /artifact:example:remotes: missing independent artifact for remote billing/u,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('failed build leaves previous verified output untouched', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-atomic-'));
  const output = join(temporary, 'current');

  try {
    // The application has runtime Remotes, so a shell build needs their reports first;
    // what this test is about starts at the second build.
    const app = await example();
    const remotes = await Promise.all(
      ['billing', 'analytics'].map((name) =>
        buildRemoteArtifact({ app, name, outDir: join(temporary, name), release: RELEASE }),
      ),
    );
    await buildArtifact({ app, outDir: output, release: RELEASE, remotes });
    const before = await readFile(join(output, 'artifact.json'), 'utf8');
    const broken = {
      name: 'artifact-broken',
      dir: join(REPO, 'cli/test/fixtures/artifact-broken'),
    };

    await assert.rejects(
      buildArtifact({ app: broken, outDir: output, release: RELEASE }),
      /artifact:artifact-broken:/u,
    );
    assert.equal(await readFile(join(output, 'artifact.json'), 'utf8'), before);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('output cleanup cannot target repository source', async () => {
  await assert.rejects(
    buildArtifact({ app: await example(), outDir: join(REPO, 'example'), release: RELEASE }),
    /inside repository source/u,
  );
});

void test('a build replaces only a directory a build wrote', async () => {
  // `--out ..` once replaced the project's parent, and `--out ~/Documents` the folder.
  // ADR-0132.
  const app = await example();
  for (const outDir of [join(REPO, '..'), homedir()]) {
    await assert.rejects(
      buildArtifact({ app, outDir, force: true, release: RELEASE }),
      /artifact:example:output: .* holds the (?:project|home directory)/u,
    );
  }
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-owned-'));
  try {
    await writeFile(join(temporary, 'notes.txt'), 'mine');
    await assert.rejects(
      buildArtifact({ app, outDir: temporary, release: RELEASE }),
      /artifact:example:output: .* holds no artifact\.json/u,
    );
    assert.equal(await readFile(join(temporary, 'notes.txt'), 'utf8'), 'mine');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('dynamic component definition fails before an incomplete template artifact exists', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-dynamic-'));
  try {
    await assert.rejects(
      buildArtifact({
        app: {
          name: 'artifact-dynamic',
          dir: join(REPO, 'cli/test/fixtures/artifact-dynamic'),
        },
        outDir: join(temporary, 'output'),
        release: RELEASE,
      }),
      /something other than an object literal/u,
    );
    assert.equal((await walk(temporary, /./u)).length, 0);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

/**
 * The source document a production build starts from, with the facts it counts.
 *
 * @param {string} palette the palette links, as the application writes them
 */
function sourceDocument(palette) {
  return `<!doctype html>
<html lang="en">
  <head>
    <link rel="stylesheet" href="/components/style.css" />
${palette}
    <script type="importmap">{ "imports": {} }</script>
    <script src="/lib/vendor/tailwind-browser.js"></script>
    <style type="text/tailwindcss"></style>
    <script type="module" src="/src/main.js"></script>
  </head>
  <body>
    <app-root></app-root>
    <noscript>This application needs JavaScript.</noscript>
  </body>
</html>`;
}

/** @param {string} source @returns {string} */
function productionDocument(source) {
  const transform = /** @type {{ handler: (source: string) => { html: string } }} */ (
    /** @type {unknown} */ (productionHtml({ name: 'palette', dir: REPO }).transformIndexHtml)
  );
  return transform.handler(source).html;
}

void test('the default palette is optional, and an application palette is source-only', () => {
  const linked = productionDocument(
    sourceDocument('    <link rel="stylesheet" href="/components/theme-default.css" />'),
  );
  assert.doesNotMatch(linked, /theme-default\.css/u);

  // An application that supplies its own palette deletes the default link and marks
  // its replacement source-only, because src/app.css already compiles it in.
  const replaced = productionDocument(
    sourceDocument('    <link rel="stylesheet" href="/src/palette.css" data-artifact="source-only" />'),
  );
  assert.doesNotMatch(replaced, /palette\.css/u);

  assert.throws(
    () =>
      productionDocument(
        sourceDocument(
          [
            '    <link rel="stylesheet" href="/components/theme-default.css" />',
            '    <link rel="stylesheet" href="/components/theme-default.css" />',
          ].join('\n'),
        ),
      ),
    /artifact:palette:html: .*themePalette=2/u,
  );
});

void test('the collection stylesheet is optional, and an application icon is kept', () => {
  const plain = productionDocument(
    sourceDocument('    <link rel="icon" href="/favicon.ico" />').replace(
      '    <link rel="stylesheet" href="/components/style.css" />\n',
      '',
    ),
  );
  assert.match(plain, /<link rel="icon" href="\/favicon\.ico">/u);

  const transform = /** @type {{ handler: (source: string) => { tags: unknown[] } }} */ (
    /** @type {unknown} */ (productionHtml({ name: 'palette', dir: REPO }).transformIndexHtml)
  );
  assert.equal(transform.handler(sourceDocument('    <link rel="icon" href="/favicon.ico" />')).tags.length, 0);
  // Without an icon of its own the page gets an empty one, so no request 404s.
  assert.equal(transform.handler(sourceDocument('')).tags.length, 1);
});

void test('an application without the collection, locales or a local font builds', async () => {
  // A build refuses modules under a test directory, so the fixture is built from a copy.
  const dir = await mkdtemp(join(REPO, '.artifact-plain-'));
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-plain-'));
  try {
    await cp(join(REPO, 'cli/test/fixtures/artifact-plain'), dir, { recursive: true });
    const outDir = join(temporary, 'output');
    const report = await buildArtifact({ app: { name: 'artifact-plain', dir }, outDir, release: RELEASE });

    const html = await readFile(join(outDir, 'public', 'index.html'), 'utf8');
    assert.match(html, /<link rel="icon" href="\/assets\/favicon-[A-Za-z0-9_-]{8}\.ico">/u);
    assert.match(html, /href="https:\/\/fonts\.example\.test\/css\?family=Plain" integrity="sha384-/u);
    assert.doesNotMatch(html, /rel="icon" href="data:,"/u);

    const manifest = JSON.parse(await readFile(join(outDir, 'public', 'app.manifest.json'), 'utf8'));
    assert.equal(manifest.i18n, undefined);
    assert.match(report.security.csp, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.example\.test;/u);

    // The same stylesheet without its pin is bytes nothing checks.
    const unpinned = (await readFile(join(dir, 'index.html'), 'utf8')).replace(/\s+integrity="[^"]*"/u, '');
    await writeFile(join(dir, 'index.html'), unpinned);
    await assert.rejects(
      buildArtifact({ app: { name: 'artifact-plain', dir }, outDir: join(temporary, 'refused'), release: RELEASE }),
      /links a stylesheet outside \/assets\/, https:\/\/fonts\.example\.test\/css\?family=Plain, which it can't pin/u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('the manifest announces templates the way the delivery says to', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-delivery-'));
  try {
    const app = await example();
    // The Remotes are built once and composed into all three shells. A shell's
    // delivery governs its own markup; a Remote publishes independently and carries
    // its own answer, which is why the two flags are separate builds in the first
    // place.
    const remotes = await Promise.all(
      ['billing', 'analytics'].map((name) =>
        buildRemoteArtifact({ app, name, outDir: join(temporary, name), release: RELEASE }),
      ),
    );

    /** @param {'split' | 'split-lazy' | 'bundle'} delivery */
    const manifestFor = async (delivery) => {
      const shell = await buildArtifact({
        app,
        outDir: join(temporary, delivery),
        release: RELEASE,
        remotes,
        templates: delivery,
      });
      const publicDir = join(String(shell.root), String(shell.public));
      return {
        shell,
        manifest: JSON.parse(await readFile(join(publicDir, 'app.manifest.json'), 'utf8')),
      };
    };

    const eager = await manifestFor('split');
    const lazy = await manifestFor('split-lazy');
    const bundled = await manifestFor('bundle');

    const emitted = /** @type {{ files: string[] }} */ (
      /** @type {Record<string, unknown>} */ (eager.shell).templates
    ).files.map((path) => `/${path}`);

    // `split` names every template, grouped by the chunk that holds each naming
    // module, so startup can put the entry closure's in flight before the first
    // component module evaluates and leave the rest to follow. ADR-0081.
    assert.equal(eager.manifest.templateBundle, undefined);
    assert.equal(eager.manifest.templateFiles, undefined);
    assert.deepEqual(
      Object.values(/** @type {Record<string, string[]>} */ (eager.manifest.templateGroups))
        .flat()
        .sort(),
      [...emitted].sort(),
    );

    // `split-lazy` names none of them. The key is present and empty rather than
    // absent, so the document says "this artifact announces nothing" out loud
    // instead of leaving it indistinguishable from a manifest built before the key
    // existed.
    assert.equal(lazy.manifest.templateBundle, undefined);
    assert.deepEqual(lazy.manifest.templateFiles, []);
    assert.equal(lazy.manifest.templateGroups, undefined);

    // `bundle` names the one JSON and no list. Seeding fills the cache from bytes
    // already in hand, so a prefetch beside it would request markup nothing reads.
    assert.equal(lazy.manifest.templateFiles.length, 0);
    assert.equal(bundled.manifest.templateFiles, undefined);
    assert.equal(bundled.manifest.templateGroups, undefined);
    assert.match(String(bundled.manifest.templateBundle), /^\/assets\/templates-[0-9a-f]{16}\.json$/u);

    // And the artifacts the two split modes emit are the same bytes. The mode is a
    // statement about the manifest, not about what is on disk.
    const filesOfMode = (/** @type {{ shell: unknown }} */ mode) =>
      /** @type {{ files: string[] }} */ (
        /** @type {Record<string, unknown>} */ (mode.shell).templates
      ).files;
    assert.deepEqual(filesOfMode(lazy), filesOfMode(eager));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('a template is one immutable file, and a bundle only when asked for', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'artifact-templates-'));
  try {
    const app = await example();
    const [split, lazy, bundled] = await Promise.all([
      buildRemoteArtifact({
        app,
        name: 'billing',
        outDir: join(temporary, 'split'),
        release: RELEASE,
      }),
      buildRemoteArtifact({
        app,
        name: 'billing',
        outDir: join(temporary, 'lazy'),
        release: RELEASE,
        templates: 'split-lazy',
      }),
      buildRemoteArtifact({
        app,
        name: 'billing',
        outDir: join(temporary, 'bundled'),
        release: RELEASE,
        templates: 'bundle',
      }),
    ]);

    /** @param {Readonly<Record<string, unknown>>} report */
    const templatesOf = (report) =>
      /** @type {{ delivery: string, bundle: string | null, url: string | null, count: number, files: string[] }} */ (
        report.templates
      );
    const splitTemplates = templatesOf(split);
    const lazyTemplates = templatesOf(lazy);
    const bundledTemplates = templatesOf(bundled);

    assert.equal(splitTemplates.delivery, 'split');
    assert.equal(splitTemplates.bundle, null);
    assert.equal(splitTemplates.url, null);
    assert.ok(splitTemplates.count > 0);
    assert.deepEqual(splitTemplates.files, bundledTemplates.files);

    // The two split modes emit byte-identical artifacts. Everything that separates
    // them is in what the descriptor announces, which is the assertion below. If they
    // ever diverge here, one of them is emitting a file the other is not.
    assert.equal(lazyTemplates.delivery, 'split-lazy');
    assert.equal(lazyTemplates.bundle, null);
    assert.equal(lazyTemplates.url, null);
    assert.deepEqual(lazyTemplates.files, splitTemplates.files);
    for (const path of lazyTemplates.files) {
      assert.equal(
        await readFile(join(String(lazy.root), 'public', path), 'utf8'),
        await readFile(join(String(split.root), 'public', path), 'utf8'),
        `${path} differs between the split modes`,
      );
    }
    assert.ok(
      filesOf(split).every((file) => !/templates-[0-9a-f]{16}\.json$/u.test(file.path)),
      'split delivery emitted a bundle',
    );

    // Every template is a file of its own either way, hash-named after the bytes
    // served and so cacheable forever.
    for (const path of splitTemplates.files) {
      const file = filesOf(split).find((candidate) => candidate.path === `public/${path}`);
      assert.ok(file !== undefined, `${path} is not in the payload`);
      assert.equal(file.cache, 'immutable');
    }

    // The descriptor names them, which is the whole difference between markup a
    // component discovers when its own module lands and markup the shell starts
    // beside the Remote's entry. Empty under bundle delivery, where the bytes
    // themselves are already on their way. ADR-0081.
    const splitRemote = /** @type {{ templateFiles: string[], templates?: string }} */ (
      /** @type {Record<string, unknown>} */ (split).remote
    );
    const bundledRemote = /** @type {{ templateFiles: string[], templates?: string }} */ (
      /** @type {Record<string, unknown>} */ (bundled).remote
    );
    const lazyRemote = /** @type {{ templateFiles: string[], templates?: string }} */ (
      /** @type {Record<string, unknown>} */ (lazy).remote
    );
    assert.deepEqual(
      [...splitRemote.templateFiles].sort(),
      splitTemplates.files.map((path) => `${String(split.base)}${path}`).sort(),
    );
    assert.equal(splitRemote.templates, undefined);
    // `split-lazy` announces nothing at all, with no bundle to seed from and no list
    // to start, so every template is discovered by the component that needs it. That
    // is why the mode exists. ADR-0081.
    assert.deepEqual(lazyRemote.templateFiles, []);
    assert.equal(lazyRemote.templates, undefined);
    assert.deepEqual(bundledRemote.templateFiles, []);
    assert.equal(bundledRemote.templates, bundledTemplates.url);

    assert.equal(bundledTemplates.delivery, 'bundle');
    assert.match(String(bundledTemplates.bundle), /^assets\/templates-[0-9a-f]{16}\.json$/u);
    const bundle = JSON.parse(
      await readFile(join(String(bundled.root), 'public', String(bundledTemplates.bundle)), 'utf8'),
    );
    assert.equal(Object.keys(bundle).length, bundledTemplates.count);
    for (const [url, markup] of Object.entries(bundle)) {
      const path = url.slice(String(bundled.base).length);
      assert.equal(
        await readFile(join(String(bundled.root), 'public', path), 'utf8'),
        markup,
        `${url} disagrees with the file it keys`,
      );
    }

    // The bytes are minified, and the proof is that minifying them again changes
    // nothing: authored markup, with its indentation, is never its own output.
    for (const path of splitTemplates.files) {
      const markup = await readFile(join(String(split.root), 'public', path), 'utf8');
      assert.equal(minifyTemplate(markup), markup, `${path} was served unminified`);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
