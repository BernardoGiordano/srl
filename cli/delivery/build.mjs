/**
 * Build one application's experimental production browser artifact.
 *
 * This module owns application selection, source resolution, chunking,
 * minification, template identity, production CSS and HTML, admitted runtime data,
 * deterministic metadata and atomic output replacement. Release transport is
 * separate and consumes only the verified report and bytes.
 *
 * Vite is implementation. Callers get one function and one artifact report, and do
 * not supply Vite configuration or learn its output object.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { brotliCompressSync, gzipSync } from 'node:zlib';

import { parse, parseFragment, serialize } from 'parse5';
import ts from 'typescript';
import { build as viteBuild } from 'vite';

import { scopeStylesheet } from '@srljs/core/lib/core/elements/style-scope.js';
import { PROBE_CONTROL_PIN, PROBE_CONTROL_URL, PROBE_EMPTY_URL, PROBE_PIN, PROBE_SPECIFIER, PROBE_URL } from '@srljs/core/lib/core/foundation/pins.js';
import { admitManifest } from '@srljs/core/lib/core/remotes/manifest-policy.js';
import { checkProject } from '../checks/index.mjs';
import { errors, formatText } from '../diagnostics/index.mjs';
import { REPO, readText, selectedApp, walk } from '../layout.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { ENTRY_SPECIFIERS, extractImportMap, PACKAGE, PROBE_CSP, urlToFile } from '../package/interface.mjs';
import { readProject } from '../project-model/index.mjs';
import {
  FALLBACK,
  PUBLIC,
  REPORT,
  REPORT_VERSION,
  documentPath,
  entryChain,
  entryClosure,
  fallbackDocument,
  freezeReport,
  isRemoteReport,
  parseReport,
  readReport,
  writeReport,
} from './artifact-report.mjs';
import { BUILD_HELP } from './build-help.mjs';
import { styleText, withEntryHints } from './document-head.mjs';
import { developmentMarkers, elementsOf } from './document-reader.mjs';
import { parseConcurrency, parseRenderer, prerenderStage } from './prerender.mjs';
import {
  admitOutput,
  copyWithin,
  embedJson,
  listFiles,
  replaceOutput,
  stageBeside,
  within,
  writeWithin,
} from './output-tree.mjs';
import { WORKER, retiringWorkerSource, serviceWorkerSource } from './service-worker.mjs';
import { startupGroup } from './startup-group.mjs';
import { minifyTemplate } from './template-html.mjs';
import { verifyPublishedRelease } from './verify-release.mjs';

const execFileAsync = promisify(execFile);
const DIST = join(REPO, 'dist');
const TARGET = 'es2022';
const CACHE = {
  immutable: 'public, max-age=31536000, immutable',
  revalidate: 'private, no-cache',
  metadata: null,
};
const HASHED_JAVASCRIPT = /-[A-Za-z0-9_-]{8}\.js$/u;

/** Where Vite writes the entry document. The build moves it to the fallback's file. */
const ENTRY_HTML = documentPath('/');

/**
 * The shell build's documents come from one stage. It runs once the fallback is
 * servable, which is after the import map and the entry hints are written, because
 * the page can't start without them. The stage may write more documents into the
 * artifact, and returns every document it ships with the fallback first. The build adds
 * a copy of the fallback for `/` when the stage wrote none. The checks, the worker, the
 * inventory and the report all read that list. ADR-0148, ADR-0158.
 *
 * `entry`, `chunks` and `security` are the report's, for a stage that writes a head of
 * its own. ADR-0153.
 *
 * @typedef {{ root: string, fallback: FallbackDocument } & HeadFacts} ServableArtifact
 * @typedef {(artifact: ServableArtifact) => Promise<readonly ArtifactDocument[]>} DocumentStage
 */

/**
 * The stage that ships the fallback alone.
 *
 * @type {DocumentStage}
 */
export const fallbackStage = ({ fallback }) => Promise.resolve([fallback]);

/**
 * An artifact directory and the documents its report names. Every step that reads,
 * rewrites or checks the documents takes them together.
 *
 * @typedef {{ root: string, documents: readonly ArtifactDocument[] }} ArtifactSite
 */

/**
 * How a built application's templates reach the browser. All three emit one
 * immutable, hash-named file per template, and differ only in how the browser
 * learns which URLs it needs. That difference is the whole cost. A component names
 * its own template, so a URL is unknowable until that component's module has
 * arrived, and nine components in one chunk are otherwise nine requests in a row.
 *
 *   split       The manifest names every template and startup starts them all, so
 *               discovery is done before the first component module evaluates. The
 *               default, and the wrong trade only at zero latency.
 *   split-lazy  The manifest names none of them and each component fetches its own.
 *               A visitor downloads the markup of the routes they open and nothing
 *               else, and pays a round trip per component to find out what that is.
 *   bundle      Additionally emits the single `templates-<hash>.json` the manifest
 *               points at, seeded at startup. One request and the fewest bytes,
 *               since fifty separately compressed files share no dictionary,
 *               against a cache entry that any one template's change invalidates
 *               whole.
 *
 * ADR-0081.
 */
const TEMPLATE_DELIVERY = new Set(['split', 'split-lazy', 'bundle']);

/** @import { AppManifest } from '@srljs/core/lib/core/remotes/types.js' */
/** @import { ArtifactChunk, ArtifactDocument, ArtifactFile, ArtifactTemplates, CacheClass, FallbackDocument, RemoteArtifactReport, RemoteTransport, ShellArtifactReport } from './artifact-report.mjs' */
/** @import { HeadFacts } from './document-head.mjs' */
/** @import { RemoteReleaseReport } from './remote-release.mjs' */

/**
 * @typedef {{ name: string, dir: string }} BuildApplication
 * @typedef {'split' | 'split-lazy' | 'bundle'} TemplateDelivery
 * @typedef {{ commit?: string | null, sourceDateEpoch?: number | null }} ReleaseInput
 *
 * One retained Remote release, as composition receives it. That is the report
 * written beside the published bytes, plus the directory it was read from.
 * @typedef {RemoteReleaseReport & { root: string }} RetainedRemoteRelease
 *
 * What composition needs from one Remote, and the two documents that carry it. Those
 * are the artifact report `srl build --remote` returns and the retained release
 * report `remote-release.mjs` writes beside a published one. Both name the Remote
 * and carry its transport descriptor. Everything else about it, meaning the mount
 * and what it requires and is granted, comes from the shell's own manifest and is
 * never read from the Remote's own paperwork.
 * @typedef {RemoteArtifactReport | RetainedRemoteRelease} RemoteInput
 *
 * The generated worker. `retire` emits the kill switch in its place, which retires every
 * installed worker at the next navigation. ADR-0129.
 * @typedef {'cache' | 'retire'} WorkerMode
 *
 * `force` replaces an output directory no build wrote. It never replaces one that holds
 * the project or the home directory. ADR-0132.
 *
 * `documents` is the document stage, `fallbackStage` unless given. ADR-0148.
 * @typedef {{ app: BuildApplication, outDir?: string, force?: boolean, release?: ReleaseInput, remotes?: ReadonlyArray<RemoteInput>, templates?: TemplateDelivery, worker?: WorkerMode, documents?: DocumentStage }} BuildOptions
 * @typedef {{ tag: string, module: string, template: string, url: string, path: string, source: string }} TemplateAsset
 */

/**
 * Build minimized, hash-named JavaScript chunks into an atomically replaced output.
 *
 * @param {BuildOptions} options
 * @returns {Promise<ShellArtifactReport>}
 */
export async function buildArtifact({
  app,
  outDir = join(DIST, app.name),
  force = false,
  release = {},
  remotes = [],
  templates: delivery = 'split',
  worker = 'cache',
  documents: documentStage = fallbackStage,
}) {
  validateApp(app);
  validateDelivery(app, delivery);
  if (worker !== 'cache' && worker !== 'retire') {
    throw artifactError(app, 'worker', `--worker must be cache or retire, got ${String(worker)}.`);
  }
  const root = await validateOutput(outDir, app, force);
  const normalizedRelease = normalizeRelease(release, app);
  const model = await readProject(app);

  if (model.entry === null) {
    throw artifactError(app, 'model', 'index.html has no root-absolute module entry.');
  }
  await refuseFindings(app, model);
  const source = await sourceManifest(app);
  const composition = composeRemotes(app, source.admitted, remotes);
  for (const remote of remotes) await verifyDescriptor(app, remote);

  const stage = await stageBeside(root, `${app.name}-artifact`);
  const publicDir = join(stage, PUBLIC);

  try {
    const sharedEntries = await resolveSharedEntries(app, source.imports, composition.shared);
    const resolver = await importMapResolver(app, model.prefixes);
    const templates = templateTransform(app, model, '/');
    const css = await productionCss(app, stage, model.entry);
    const html = productionHtml(app);
    const buildOutput = await viteBuild({
      appType: 'custom',
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      mode: 'production',
      plugins: [resolver, templates.plugin, css.plugin, html],
      publicDir: false,
      root: app.dir,
      build: {
        assetsDir: 'assets',
        assetsInlineLimit: 0,
        copyPublicDir: false,
        emptyOutDir: true,
        license: { fileName: 'THIRD_PARTY_LICENSES.md' },
        minify: 'oxc',
        // One stylesheet, whichever chunk imported an Element's rules, so a lazy route
        // is styled offline and the document links everything it will need. ADR-0119.
        cssCodeSplit: false,
        // The engine's own preloading stays off. It injects hints from the
        // document it is given, and this build hands it one that is still a source
        // file. The hints are written afterwards, from the emitted graph.
        // ADR-0080.
        modulePreload: false,
        outDir: publicDir,
        sourcemap: false,
        target: TARGET,
        rolldownOptions: {
          input: buildInputs(app, sharedEntries),
          // The bundler refuses `strict` beside a group that leaves its dependencies out.
          // An entry shared with remotes still exports everything it did. ADR-0156.
          preserveEntrySignatures: 'allow-extension',
          output: {
            codeSplitting: {
              groups: [startupGroup({ entry: model.entry, owns: (id) => isOwnModule(app, id) })],
            },
            // Minifying drops legal comments unless asked. THIRD_PARTY_LICENSES.md covers
            // installed packages only, so a notice in vendored source would ship nowhere.
            comments: { legal: true },
            assetFileNames: 'assets/[name]-[hash][extname]',
            chunkFileNames: 'assets/[name]-[hash].js',
            entryFileNames: (chunk) =>
              chunk.name === 'index' || chunk.facadeModuleId?.split('?')[0] === model.entry
                ? 'assets/entry-[hash].js'
                : 'assets/shared/[name]-[hash].js',
          },
        },
      },
    });

    const chunks = chunkRelationships(app, buildOutput);
    const shared = sharedOutputs(app, chunks, sharedEntries);
    const entryModule = relative(REPO, model.entry).split(sep).join('/');
    const entry = chunks.find(
      (chunk) =>
        chunk.entry && (chunk.facade === entryModule || chunk.modules.includes(entryModule)),
    )?.path;
    if (entry === undefined) {
      throw artifactError(app, 'verify', 'generated output has no hash-named entry chunk.');
    }
    await rm(css.temporary, { force: true });
    await emitLicenses(stage, publicDir);
    const templateOutput = await emitTemplateFiles(
      app,
      publicDir,
      templates.assets(),
      '/',
      delivery,
    );
    const localeFiles = await emitLocaleFiles(app, publicDir, source.admitted.i18n);
    // The join the manifest needs, which is the chunk that names each template.
    // Both halves have been in scope since `chunkRelationships` ran. ADR-0081.
    const templateGroups =
      templateOutput.delivery === 'split'
        ? groupTemplates(app, templates.assets(), chunks, entry)
        : null;
    // Everything the manifest names is pinned before the manifest is admitted, because
    // admission refuses a URL the page doesn't pin. ADR-0129.
    const pins = await payloadPins(publicDir, templateOutput, localeFiles);
    await emitApplicationManifest(
      app,
      publicDir,
      source.raw,
      templateOutput,
      templateGroups,
      composition.remotes,
      localeFiles,
      {
        ...pins,
        ...Object.fromEntries(composition.assets.map((asset) => [asset.url, asset.integrity])),
      },
    );
    await emitReleaseIdentity(publicDir, normalizedRelease, app);
    await rename(within(stage, ENTRY_HTML), within(stage, FALLBACK.path));
    const servable = { root: stage, documents: [FALLBACK] };
    const { security, integrity } = await emitSecurity(
      app,
      servable,
      chunks,
      shared,
      pins,
      composition.assets,
    );
    // The graph exists now, so the fallback can name it. This is the build's last
    // write to the fallback. It follows the import map, because a modulepreload must
    // come after the map. ADR-0080.
    for (const { path, html } of await readDocuments(servable)) {
      await writeWithin(stage, path, withEntryHints(html, { entry, chunks, security }));
    }
    const documents = await runDocumentStage(app, documentStage, {
      root: stage,
      fallback: FALLBACK,
      entry,
      chunks,
      security,
    });
    const site = { root: stage, documents };
    await verifyImportMap(app, site, security.importMap.source);
    const stylesheet = await verifyBrowserRoot(app, site, templates.stylesheets(), css.collection);
    // Last write into the artifact, and before the inventory. The worker names the
    // document's stylesheet, which the check above proves the document loads, and
    // the worker is itself one more file the build hashes, cache-classes and
    // verifies. A generated file that skipped that would be the one byte in the
    // artifact nothing proved. ADR-0088.
    await writeWithin(
      publicDir,
      WORKER,
      worker === 'retire'
        ? retiringWorkerSource({ app: app.name })
        : serviceWorkerSource({
            app: app.name,
            entry,
            chunks,
            documents,
            templateGroups,
            stylesheet,
            pins: integrity,
          }),
    );
    const files = verifyPayload(
      app,
      await inventory(site),
      templateOutput,
      chunks,
      localeFiles,
      documents,
    );

    const report = /** @type {ShellArtifactReport} */ ({
      version: REPORT_VERSION,
      experimental: true,
      root: '.',
      public: PUBLIC,
      app: app.name,
      release: normalizedRelease,
      target: TARGET,
      cache: CACHE,
      entry,
      chunks,
      chain: entryChain(entry, chunks),
      documents: [...documents],
      shared,
      remotes: composition.remotes,
      security,
      templates: templateOutput,
      files,
      totals: totalsOf(files),
    });

    await writeReport(stage, report);
    await publish(stage, root, app, force);

    return freezeReport({ ...report, root });
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    if (error instanceof Error && error.message.startsWith(`artifact:${app.name}:`)) throw error;
    throw artifactError(app, 'build', error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

/**
 * Recompose one verified shell artifact from independently retained Remote releases.
 * Shell implementation chunks stay byte-identical; only the manifest, integrity import
 * map, CSP metadata, inventory, and artifact report change.
 *
 * @param {{ app: BuildApplication, artifactRoot: string, outDir: string, force?: boolean, remotes: ReadonlyArray<RemoteInput> }} options
 * @returns {Promise<ShellArtifactReport>}
 */
export async function composeArtifact({ app, artifactRoot, outDir, force = false, remotes }) {
  validateApp(app);
  const sourceRoot = resolve(artifactRoot);
  const root = await validateOutput(outDir, app, force);
  if (sourceRoot === root) {
    throw artifactError(app, 'compose', 'composition output must differ from its source artifact.');
  }
  const { report } = await readReport(sourceRoot);
  if (isRemoteReport(report) || report.app !== app.name) {
    throw artifactError(app, 'compose', 'source artifact has an unsupported shell contract.');
  }
  if (report.templates === null) {
    throw artifactError(app, 'compose', 'source artifact emitted no templates.');
  }
  await verifyStoredArtifact(app, sourceRoot, report);
  const releases = await verifyCompositionReleases(app, remotes);

  const stage = await stageBeside(root, `${app.name}-composition`);
  try {
    // The files the inventory just proved, and nothing else in the directory.
    for (const file of report.files) {
      await copyWithin(stage, file.path, within(sourceRoot, file.path));
    }
    const publicDir = join(stage, PUBLIC);
    const { documents } = report;
    const site = { root: stage, documents };
    const fallback = fallbackDocument(report);
    const manifestPath = join(publicDir, 'app.manifest.json');
    const [html, manifestSource] = await Promise.all([
      readFile(within(stage, fallback.path), 'utf8'),
      readFile(manifestPath, 'utf8'),
    ]);
    const currentMap = extractImportMap(html, `${app.name} artifact ${fallback.path}`);
    const currentManifest = admitManifest(JSON.parse(manifestSource), {
      url: `${app.name}/app.manifest.json`,
      base: 'https://artifact.invalid/',
      pins: () => currentMap.integrity,
    });
    const composition = composeRemotes(app, currentManifest, releases);
    const shared = Object.keys(currentMap.imports)
      .filter((specifier) => specifier !== PROBE_SPECIFIER)
      .sort((left, right) => left.localeCompare(right));
    if (JSON.stringify(shared) !== JSON.stringify(composition.shared)) {
      throw artifactError(
        app,
        'compose',
        'retained Remote shared interface differs from shell facade entries.',
      );
    }

    const oldRemoteAssets = new Set(
      currentManifest.remotes.flatMap((remote) => (remote.assets ?? []).map((asset) => asset.url)),
    );
    /** @type {Record<string, string>} */
    const integrity = Object.fromEntries(
      Object.entries(currentMap.integrity).filter(([url]) => !oldRemoteAssets.has(url)),
    );
    for (const remote of composition.assets) {
      if (integrity[remote.url] !== undefined && integrity[remote.url] !== remote.integrity) {
        throw artifactError(app, 'compose', `two assets claim ${remote.url}.`);
      }
      integrity[remote.url] = remote.integrity;
    }
    const nextManifest = { ...JSON.parse(manifestSource), remotes: composition.remotes };
    const nextAdmitted = admitManifest(nextManifest, {
      url: `${app.name}/app.manifest.json`,
      base: 'https://artifact.invalid/',
      pins: () => integrity,
    });
    const importMap = embedJson({ imports: currentMap.imports, integrity });
    const inlineHash = importMapHash(importMap);
    // Every document carries the map, so every document gets the new one. A document
    // left with the old map would fail the CSP the report now states. ADR-0144.
    /** @type {string[]} */
    const styleOrigins = [];
    for (const { path, html } of await readDocuments(site)) {
      styleOrigins.push(...externalStyleOrigins(html));
      await writeWithin(stage, path, replaceImportMap(app, html, importMap));
    }
    await verifyImportMap(app, site, importMap);
    await writeWithin(publicDir, 'app.manifest.json', `${JSON.stringify(nextManifest, null, 2)}\n`);

    const security = {
      importMap: { source: importMap, sha256: inlineHash },
      pins: Object.entries(integrity).map(([path, value]) => ({ path, integrity: value })),
      csp: cspForImportMap(inlineHash, styleOrigins),
    };
    // The stylesheet is the bytes the build already proved carry every Element's scoped
    // rules; recomposing Remotes rewrites the import map and the manifest, not the CSS.
    await verifyBrowserRoot(app, site, [], (await shellFacts(app)).collection);
    const files = verifyPayload(
      app,
      await inventory(site),
      report.templates,
      report.chunks,
      nextAdmitted.i18n.bundleFiles ?? {},
      documents,
    );
    const composed = {
      ...report,
      root: '.',
      remotes: composition.remotes,
      security,
      files,
      totals: totalsOf(files),
    };
    await writeReport(stage, composed);
    await publish(stage, root, app, force);
    return freezeReport({ ...composed, root });
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    if (error instanceof Error && error.message.startsWith(`artifact:${app.name}:`)) throw error;
    throw artifactError(app, 'compose', error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

/**
 * Build one manifest-declared Remote as its own verified, atomically published artifact.
 * Shell policy stays outside this interface; returned transport descriptor is composed
 * into a shell artifact later.
 *
 * @param {{ app: BuildApplication, name: string, outDir?: string, force?: boolean, base?: string, release?: ReleaseInput, templates?: TemplateDelivery }} options
 * @returns {Promise<RemoteArtifactReport>}
 */
export async function buildRemoteArtifact({
  app,
  name,
  outDir,
  force = false,
  base,
  release = {},
  templates: delivery = 'split',
}) {
  validateApp(app);
  validateDelivery(app, delivery);
  const normalizedRelease = normalizeRelease(release, app);
  const version = normalizedRelease.commit ?? 'development';
  const publicationBase = validateRemoteBase(app, name, base ?? `/remotes/${name}/${version}/`);
  const root = await validateOutput(outDir ?? join(DIST, 'remotes', name, version), app, force);
  const source = await sourceManifest(app);
  const policy = source.admitted.remotes.find((remote) => remote.name === name);
  if (policy === undefined) throw artifactError(app, 'remote', `manifest declares no remote ${name}.`);
  const entry = urlToFile(app.dir, policy.url);
  const remoteDir = dirname(entry);
  const insideRemote = relative(join(app.dir, 'remotes'), remoteDir);
  if (insideRemote === '..' || insideRemote.startsWith(`..${sep}`) || insideRemote === '') {
    throw artifactError(app, 'remote', `${policy.url} is not inside ${app.name}/remotes/.`);
  }

  const model = await readProject(app);
  await refuseFindings(app, model);

  const stage = await stageBeside(root, `${name}-remote-artifact`);
  const publicDir = join(stage, PUBLIC);

  try {
    const templates = templateTransform(app, model, publicationBase);
    const css = await productionRemoteCss(app, remoteDir, stage, entry);
    const buildOutput = await viteBuild({
      appType: 'custom',
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      mode: 'production',
      plugins: [remoteImportResolver(app, policy.shared), templates.plugin, css.plugin],
      publicDir: false,
      root: remoteDir,
      build: {
        assetsDir: 'assets',
        assetsInlineLimit: 0,
        copyPublicDir: false,
        emptyOutDir: true,
        license: { fileName: 'THIRD_PARTY_LICENSES.md' },
        minify: 'oxc',
        cssCodeSplit: false,
        // A Remote has no document of its own, because the shell owns the one that
        // carries the hints, so there is nothing here for the engine to inject
        // into. ADR-0080.
        modulePreload: false,
        outDir: publicDir,
        sourcemap: false,
        target: TARGET,
        rolldownOptions: {
          input: entry,
          preserveEntrySignatures: 'strict',
          output: {
            comments: { legal: true },
            assetFileNames: 'assets/[name]-[hash][extname]',
            chunkFileNames: 'assets/[name]-[hash].js',
            entryFileNames: 'assets/remote-entry-[hash].js',
          },
        },
      },
    });

    const chunks = chunkRelationships(app, buildOutput);
    await rm(css.temporary, { force: true });
    await rm(css.input, { force: true });
    await emitLicenses(stage, publicDir);
    const templateAssets = templates.assets();
    const templateOutput =
      templateAssets.length === 0
        ? null
        : await emitTemplateFiles(app, publicDir, templateAssets, publicationBase, delivery);
    const { patterns: locales, files: localeFiles } = await emitRemoteLocales(
      app,
      remoteDir,
      publicDir,
      publicationBase,
      source.admitted.i18n,
      policy.locales,
    );
    await writeWithin(
      publicDir,
      'build.json',
      `${JSON.stringify(
        { version: 1, app: app.name, remote: name, release: normalizedRelease, target: TARGET },
        null,
        2,
      )}\n`,
    );

    const payload = await inventory({ root: stage, documents: [] });
    const remoteCss = await Promise.all(
      payload
        .filter((file) => file.path.endsWith('.css'))
        .map((file) => readFile(within(stage, file.path), 'utf8')),
    );
    verifyScopedRules(app, remoteCss.join('\n'), templates.stylesheets());
    const entryModule = relative(REPO, entry).split(sep).join('/');
    const remoteEntry = chunks.find(
      (chunk) => chunk.entry && chunk.facade === entryModule,
    )?.path;
    if (remoteEntry === undefined) {
      throw artifactError(app, 'remote', `${name} generated no hash-named entry chunk.`);
    }
    const assets = await remoteAssetRecords(
      publicDir,
      publicationBase,
      chunks,
      payload,
      templateOutput,
      localeFiles,
    );
    const remoteTemplates = templateAnnouncement(templateOutput, publicationBase);
    const entryAsset = assets.find(
      (asset) => asset.type === 'module' && asset.url === `${publicationBase}${remoteEntry}`,
    );
    if (entryAsset === undefined) throw artifactError(app, 'remote', `${name} entry has no integrity.`);
    const remote = {
      name,
      url: entryAsset.url,
      integrity: entryAsset.integrity,
      assets,
      shared: [...policy.shared],
      locales,
      // Only a bundle is an asset the shell has to fetch before the remote's first
      // component renders, so it is the only one that becomes a `templates` key.
      // Split templates are fetched by the components themselves, from this
      // remote's own base. Under `split` the descriptor names them anyway, because
      // the URLs are the discovery a component cannot do before its own module has
      // arrived, and the shell starts them alongside the entry module. Empty under
      // the other two, where the markup is either already on its way or
      // deliberately left to be discovered. ADR-0081.
      templateFiles: remoteTemplates.files,
      ...(remoteTemplates.bundle === null ? {} : { templates: remoteTemplates.bundle }),
    };
    const files = verifyRemotePayload(app, name, payload, chunks, remoteEntry, templateOutput);

    const report = /** @type {RemoteArtifactReport} */ ({
      version: REPORT_VERSION,
      kind: 'remote',
      experimental: true,
      root: '.',
      public: PUBLIC,
      base: publicationBase,
      app: app.name,
      name,
      release: normalizedRelease,
      target: TARGET,
      cache: CACHE,
      entry: remoteEntry,
      chunks,
      chain: entryChain(remoteEntry, chunks),
      remote,
      templates: templateOutput,
      files,
      totals: totalsOf(files),
    });
    await writeReport(stage, report);
    await publish(stage, root, app, force);
    return freezeReport({ ...report, root });
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    if (error instanceof Error && error.message.startsWith(`artifact:${app.name}:`)) throw error;
    throw artifactError(app, 'remote', error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

/** @param {BuildApplication} app */
async function sourceManifest(app) {
  try {
    const raw = JSON.parse(await readFile(join(app.dir, 'app.manifest.json'), 'utf8'));
    const html = await readText(join(app.dir, 'index.html'));
    const { imports, integrity } = extractImportMap(html, `${app.name}/index.html`);
    const admitted = admitManifest(raw, {
      url: `${app.name}/app.manifest.json`,
      base: 'https://artifact.invalid/',
      pins: () => integrity,
    });
    return { raw, admitted, imports };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(`artifact:${app.name}:`)) throw error;
    throw artifactError(app, 'manifest', error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

/**
 * Keep access policy in the shell manifest while replacing only each remote's transport
 * facts with one independently verified artifact report.
 *
 * @param {BuildApplication} app
 * @param {import('@srljs/core/lib/core/remotes/types.js').AppManifest} source
 * @param {ReadonlyArray<RemoteInput>} reports
 */
function composeRemotes(app, source, reports) {
  if (source.remotes.length === 0) {
    if (reports.length > 0) throw artifactError(app, 'remotes', 'application declares no remotes.');
    return { remotes: [], shared: [], assets: [] };
  }

  /** @type {Map<string, RemoteTransport>} */
  const byName = new Map();
  for (const report of reports) {
    if (report.kind !== 'remote' || report.app !== app.name) {
      throw artifactError(app, 'remotes', 'remote report belongs to another artifact or application.');
    }
    const remote = report.remote;
    if (byName.has(remote.name)) {
      throw artifactError(app, 'remotes', `duplicate artifact for remote ${remote.name}.`);
    }
    byName.set(remote.name, remote);
  }

  const composed = source.remotes.map((policy) => {
    const transport = byName.get(policy.name);
    if (transport === undefined) {
      throw artifactError(app, 'remotes', `missing independent artifact for remote ${policy.name}.`);
    }
    byName.delete(policy.name);
    const shared = transport.shared;
    if (JSON.stringify(shared) !== JSON.stringify(policy.shared)) {
      throw artifactError(app, 'remotes', `remote ${policy.name} changed its shared dependency interface.`);
    }
    return {
      name: policy.name,
      url: transport.url,
      integrity: transport.integrity,
      assets: transport.assets,
      shared,
      locales: transport.locales,
      templateFiles: transport.templateFiles,
      ...(transport.templates === undefined ? {} : { templates: transport.templates }),
      mount: policy.mount,
      requires: policy.requires,
      grants: policy.grants,
    };
  });
  if (byName.size > 0) {
    throw artifactError(app, 'remotes', `artifact names undeclared remote ${[...byName.keys()].join(', ')}.`);
  }

  const shared = [...new Set(composed.flatMap((remote) => remote.shared))].sort();
  // Every asset a remote publishes enters the shell's pin table, whatever its type, so
  // its loader can fetch it under a pin the manifest can't change. ADR-0129.
  const assets = composed.flatMap((remote) =>
    remote.assets.map((asset) => ({ url: asset.url, integrity: asset.integrity })),
  );
  return { remotes: composed, shared, assets };
}

/**
 * Recompute one stored artifact inventory before using it as composition input.
 *
 * @param {BuildApplication} app
 * @param {string} root
 * @param {ShellArtifactReport} report
 */
async function verifyStoredArtifact(app, root, report) {
  const actual = (await inventory({ root, documents: report.documents })).filter(
    (file) => file.path !== REPORT,
  );
  const expected = report.files;
  if (actual.length !== expected.length) {
    throw artifactError(app, 'compose', 'source artifact inventory differs from disk.');
  }
  const byPath = new Map(expected.map((file) => [file.path, file]));
  for (const file of actual) {
    const record = byPath.get(file.path);
    if (
      record === undefined ||
      record.cache !== file.cache ||
      record.bytes !== file.bytes ||
      record.gzip !== file.gzip ||
      record.brotli !== file.brotli ||
      record.sha256 !== file.sha256
    ) {
      throw artifactError(app, 'compose', `source artifact hash mismatch for ${file.path}.`);
    }
  }
}

/**
 * Composition consumes retained release reports, not unverified transport objects.
 *
 * @param {BuildApplication} app
 * @param {ReadonlyArray<RemoteInput>} reports
 * @returns {Promise<RetainedRemoteRelease[]>}
 */
async function verifyCompositionReleases(app, reports) {
  /** @type {RetainedRemoteRelease[]} */
  const verified = [];
  for (const report of reports) {
    if (
      !isRetainedRelease(report) ||
      report.version !== 1 ||
      report.kind !== 'remote' ||
      report.app !== app.name ||
      report.public.directory !== PUBLIC ||
      !Array.isArray(report.files) ||
      report.root === ''
    ) {
      throw artifactError(app, 'compose', 'Remote input is not a retained release report.');
    }
    const root = report.root;
    await verifyPublishedRelease({ releaseDir: root, assetsDir: join(root, '.unused-assets') });
    await verifyDescriptor(app, report);
    verified.push(report);
  }
  return verified;
}

/**
 * Recompute a Remote's transport descriptor from the bytes it names.
 *
 * Composition copies the descriptor into the shell's manifest and import map, and the
 * report that carries it is the one file a release doesn't hash. So every URL it names
 * must sit below the Remote's base, every asset must be a file it published, and every
 * integrity must be that file's. ADR-0132.
 *
 * @param {BuildApplication} app
 * @param {RemoteInput} input
 */
async function verifyDescriptor(app, input) {
  const retained = isRetainedRelease(input);
  const base = retained ? input.public.base : input.base;
  const directory = retained ? input.public.directory : input.public;
  const published = new Set(
    (retained ? input.files.filter((file) => file.target === 'release') : input.files).map(
      (file) => file.path,
    ),
  );
  const remote = input.remote;
  /** @param {string} detail */
  const refuse = (detail) => artifactError(app, 'remotes', `Remote ${input.name} ${detail}`);
  if (remote.name !== input.name) throw refuse('carries a descriptor for another Remote.');
  /** @param {string} url */
  const pathOf = (url) => {
    if (!url.startsWith(base) || url === base) {
      throw refuse(`names ${JSON.stringify(url)}, which is not below its base ${base}.`);
    }
    return `${directory}/${url.slice(base.length)}`;
  };
  for (const asset of remote.assets) {
    const path = pathOf(asset.url);
    if (!published.has(path)) throw refuse(`names ${asset.url}, which it didn't publish.`);
    if ((await sri384(within(input.root, path))) !== asset.integrity) {
      throw refuse(`pins ${asset.url} to bytes the file doesn't hold.`);
    }
  }
  if (
    !remote.assets.some(
      (asset) =>
        asset.type === 'module' && asset.url === remote.url && asset.integrity === remote.integrity,
    )
  ) {
    throw refuse('names an entry module its assets don\'t pin.');
  }
  const named = [...remote.templateFiles, ...remote.locales];
  if (remote.templates !== undefined) named.push(remote.templates);
  for (const url of named) pathOf(url);
}

/**
 * A retained release report, told apart from a Remote's own artifact report by the
 * one field whose shape differs. An artifact names its browser root with a string,
 * and a release describes where the release went.
 *
 * @param {RemoteInput} report
 * @returns {report is RetainedRemoteRelease}
 */
function isRetainedRelease(report) {
  return typeof report.public === 'object' && report.public !== null;
}

/**
 * @param {BuildApplication} app
 * @param {Record<string, unknown>} imports
 * @param {readonly string[]} shared
 */
async function resolveSharedEntries(app, imports, shared) {
  const orderedPrefixes = Object.entries(imports)
    .filter(([specifier, url]) => specifier.endsWith('/') && String(url).startsWith('/'))
    .sort(([left], [right]) => right.length - left.length);
  const entries = [];
  for (const [index, specifier] of shared.entries()) {
    let url = typeof imports[specifier] === 'string' ? imports[specifier] : undefined;
    if (url === undefined) {
      const prefix = orderedPrefixes.find(([candidate]) => specifier.startsWith(candidate));
      if (prefix !== undefined) url = `${String(prefix[1])}${specifier.slice(prefix[0].length)}`;
    }
    if (url === undefined || !url.startsWith('/')) {
      throw artifactError(app, 'shared', `${specifier} has no same-origin source import-map target.`);
    }
    const file = urlToFile(app.dir, url);
    try {
      await access(file);
    } catch {
      throw artifactError(app, 'shared', `${specifier} resolves to missing ${file}.`);
    }
    entries.push({ specifier, file, name: `shared-${String(index)}` });
  }
  return entries;
}

/**
 * Whether a module belongs to the application, as opposed to the library or another
 * package. An Element's bundled rules count, because they go where its module goes.
 *
 * @param {BuildApplication} app
 * @param {string} id
 */
function isOwnModule(app, id) {
  if (id.startsWith(ELEMENT_STYLESHEET)) return true;
  if (!id.startsWith(`${app.dir}${sep}`)) return false;
  return !id.slice(app.dir.length).includes(`${sep}node_modules${sep}`);
}

/** @param {BuildApplication} app @param {Array<{ name: string, file: string }>} entries */
function buildInputs(app, entries) {
  if (entries.length === 0) return join(app.dir, 'index.html');
  /** @type {Record<string, string>} */
  const inputs = { index: join(app.dir, 'index.html') };
  for (const entry of entries) inputs[entry.name] = entry.file;
  return inputs;
}

/**
 * @param {BuildApplication} app
 * @param {ReturnType<typeof chunkRelationships>} chunks
 * @param {Array<{ specifier: string, file: string }>} entries
 */
function sharedOutputs(app, chunks, entries) {
  return Object.fromEntries(
    entries.map((entry) => {
      const facade = relative(REPO, entry.file).split(sep).join('/');
      const chunk = chunks.find((candidate) => candidate.entry && candidate.facade === facade);
      if (chunk === undefined) {
        throw artifactError(app, 'shared', `${entry.specifier} produced no public facade chunk.`);
      }
      return [entry.specifier, `/${chunk.path}`];
    }),
  );
}

/**
 * What a delivery announces to the runtime, which is a bundle to seed from, a list
 * of files to start, or neither.
 *
 * One function, because the shell's manifest and a Remote's descriptor answer the
 * same question and must not drift. A Remote whose markup the shell never starts,
 * or starts twice, is a difference nothing else in the build would catch. They
 * spell the answer differently, `templateBundle` against a Remote's `templates`, so
 * the naming stays at the two call sites and only the facts are shared.
 *
 * The branch is on `delivery` rather than on whether a bundle URL came back,
 * because the two split modes emit byte-identical artifacts and differ only here.
 * ADR-0081.
 *
 * @param {ArtifactTemplates | null} templates
 * @param {string} [base] Prefix for the emitted paths; a Remote's publication base.
 * @returns {{ bundle: string | null, files: string[] }}
 */
function templateAnnouncement(templates, base = '/') {
  if (templates === null || templates.delivery === 'split-lazy') return { bundle: null, files: [] };
  if (templates.delivery === 'bundle') return { bundle: templates.url, files: [] };
  return { bundle: null, files: templates.files.map((path) => `${base}${path}`) };
}

/**
 * Group the emitted templates by the chunk whose modules name them.
 *
 * Both halves of the join are already in the process. `TemplateAsset.module` is the
 * absolute path of the module that called `defineComponent`, and
 * `chunkRelationships` has already reduced every module of every chunk to the same
 * repository-relative name. Without the join the manifest flattens fifty URLs into
 * one list sorted by tag, and a list with no shape leaves the runtime one move,
 * which is to start all of it at equal priority before any route is known.
 *
 * There are two kinds of group. `entry` is every template named by a module the
 * entry document already preloads, meaning the entry chunk, its static closure, and
 * the chunks it imports dynamically together with theirs. That is exactly the set
 * `entryHints` names, deliberately, because the templates a first paint needs are
 * the ones whose code the document was already fetching. Everything else is one
 * group per chunk, keyed `chunk:<emitted path>`, so a consumer that knows which
 * chunk it is about to fetch can start that chunk's markup beside it rather than an
 * application's worth of markup at boot.
 *
 * `entry` sorts first, so the flattened list a consumer derives from these groups
 * still begins with the templates that matter soonest.
 *
 * A naming module no chunk claims is a build failure. The alternative is a template
 * that belongs to no group and is therefore announced nowhere, which puts ADR-0081's
 * serial chain back on one component and hides it from outside. ADR-0081.
 *
 * @param {BuildApplication} app
 * @param {TemplateAsset[]} assets
 * @param {ArtifactChunk[]} chunks
 * @param {string} entry The emitted path of the entry chunk.
 * @returns {Record<string, string[]>}
 */
function groupTemplates(app, assets, chunks, entry) {
  // The entry closure, by the rule `entryHints` names in the document and the
  // generated worker precaches. That is static imports transitively, plus the
  // dynamic imports the entry chunk itself makes, which is the root module
  // `startApplication` always reaches, plus their static closures. Route chunks are
  // dynamic imports of the root rather than of the entry, so they stay out of it.
  const preloaded = new Set(entryClosure(entry, chunks));
  if (preloaded.size === 0) {
    throw artifactError(app, 'templates', `entry chunk ${entry} is not one of the emitted chunks.`);
  }

  /** @type {Map<string, string>} Repository-relative module to the chunk that holds it. */
  const owner = new Map();
  for (const chunk of chunks) {
    for (const module of chunk.modules) {
      // A module the engine duplicated into more than one chunk is claimed by the
      // first, and `chunks` is sorted by path, so which one that is does not move
      // between builds of the same source.
      if (!owner.has(module)) owner.set(module, chunk.path);
    }
  }

  /** @type {Record<string, string[]>} */
  const groups = {};
  for (const asset of assets) {
    const module = portableModule(app, asset.module);
    const chunk = owner.get(module);
    if (chunk === undefined) {
      throw artifactError(
        app,
        'templates',
        `<${asset.tag}> is defined in ${module}, which no emitted chunk contains.`,
      );
    }
    const name = preloaded.has(chunk) ? 'entry' : `chunk:${chunk}`;
    (groups[name] ??= []).push(`/${asset.path}`);
  }

  return Object.fromEntries(
    Object.entries(groups).sort(([left], [right]) =>
      left === 'entry' ? -1 : right === 'entry' ? 1 : left.localeCompare(right),
    ),
  );
}

/**
 * The runtime manifest, with the remotes this build composed and whichever template
 * key the chosen delivery answers for.
 *
 * At most one of the two keys, and both are replaced rather than passed through.
 * An application that configured `/templates.json` by hand would otherwise ship a
 * manifest naming a file this artifact does not contain, and a startup step that
 * fetches it, misses, and quietly costs a round trip.
 *
 *   bundle      `templateBundle`, the one JSON startup seeds the whole cache from.
 *   split       `templateFiles`, every emitted template named by the URL its
 *               component will ask for, so startup can put them in flight together
 *               instead of the browser learning each one from the module that just
 *               arrived. A list of the files rather than a copy of them.
 *   split-lazy  Neither. The files are there and nothing announces them, so each is
 *               discovered by the component that needs it.
 *
 * The branch is on `delivery` rather than on whether a bundle URL came back,
 * because the two split modes emit byte-identical artifacts and differ only here.
 * ADR-0081.
 *
 * `i18n.bundleFiles` arrives the same way and for the same reason. It names files
 * this build emitted, so a value found in the source document describes some other
 * artifact and is replaced rather than merged. ADR-0083.
 *
 * @param {BuildApplication} app
 * @param {string} publicDir
 * @param {Record<string, unknown>} source
 * @param {ArtifactTemplates} templates
 * @param {Record<string, string[]> | null} groups The chunk-to-template join under
 *   `split` delivery, and null under every other mode.
 * @param {AppManifest['remotes']} remotes
 * @param {Record<string, string>} localeFiles
 * @param {Readonly<Record<string, string>>} pins every payload pin the import map will carry
 */
async function emitApplicationManifest(
  app,
  publicDir,
  source,
  templates,
  groups,
  remotes,
  localeFiles,
  pins,
) {
  const {
    templateBundle: _configured,
    templateFiles: _listed,
    templateGroups: _grouped,
    ...rest
  } = source;
  const { bundleFiles: _emitted, ...i18n } = /** @type {Record<string, unknown>} */ (
    rest.i18n ?? {}
  );
  // An application without `i18n` keeps none, rather than gaining an empty section.
  const localized =
    rest.i18n === undefined && Object.keys(localeFiles).length === 0
      ? rest
      : { ...rest, i18n: { ...i18n, bundleFiles: localeFiles } };
  const announced = templateAnnouncement(templates);
  // Three shapes, one per delivery mode, and the artifact says which by the key it
  // carries. `split` says `templateGroups` and nothing else. A flat list is the same
  // URLs with the shape removed, so emitting both would ship one copy of the truth
  // and one copy of what the runtime is meant to stop doing with it. ADR-0081.
  const manifest =
    announced.bundle !== null
      ? { ...localized, remotes, templateBundle: announced.bundle }
      : groups === null
        ? { ...localized, remotes, templateFiles: announced.files }
        : { ...localized, remotes, templateGroups: groups };
  const admitted = admitManifest(manifest, {
    url: `${app.name}/app.manifest.json`,
    base: 'https://artifact.invalid/',
    pins: () => pins,
  });
  await writeWithin(publicDir, 'app.manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return admitted;
}

/** @param {BuildApplication} app @param {string} name @param {string} base */
function validateRemoteBase(app, name, base) {
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name)) {
    throw artifactError(app, 'remote', `invalid remote name: ${name}`);
  }
  const prefix = `/remotes/${name}/`;
  const parsed = new URL(base, 'https://artifact.invalid/');
  if (
    !base.startsWith(prefix) ||
    base === prefix ||
    !base.endsWith('/') ||
    parsed.pathname !== base ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw artifactError(
      app,
      'remote',
      `publication base must be a versioned root below ${prefix}: ${base}`,
    );
  }
  return base;
}

/** @param {BuildApplication} app @param {readonly string[]} shared */
function remoteImportResolver(app, shared) {
  const allowed = new Set(shared);
  return /** @type {import('vite').Plugin} */ ({
    name: 'remote-shared-dependencies',
    enforce: 'pre',
    resolveId(source) {
      if (source.startsWith('\0')) return null;
      if (source === REPO || source.startsWith(`${REPO}${sep}`)) return source;
      if (allowed.has(source)) return { id: source, external: true };
      if (isBare(source)) {
        throw artifactError(app, 'remote', `bare import is absent from shared interface: ${source}`);
      }
      if (source.startsWith('/')) {
        throw artifactError(app, 'remote', `root-absolute import bypasses remote artifact: ${source}`);
      }
      return null;
    },
  });
}

/**
 * @param {BuildApplication} app
 * @param {string} remoteDir
 * @param {string} publicDir
 * @param {string} base
 * @param {import('@srljs/core/lib/core/localization/types.js').I18nConfig} i18n
 * @param {readonly string[]} patterns
 * @returns {Promise<{ patterns: string[], files: string[] }>} the published patterns, and
 *   the publication path of every file they resolve to, for its asset record
 */
async function emitRemoteLocales(app, remoteDir, publicDir, base, i18n, patterns) {
  const emitted = [];
  /** @type {string[]} */
  const files = [];
  for (const pattern of patterns) {
    const marker = '__ARTIFACT_LOCALE__';
    const patternFile = urlToFile(app.dir, pattern.replaceAll('{locale}', marker));
    const relativePatternFile = relative(remoteDir, patternFile);
    if (
      relativePatternFile === '..' ||
      relativePatternFile.startsWith(`..${sep}`) ||
      relativePatternFile === ''
    ) {
      throw artifactError(app, 'remote', `locale pattern leaves its remote: ${pattern}`);
    }
    let copied = 0;
    for (const locale of i18n.supportedLocales) {
      const source = urlToFile(app.dir, pattern.replaceAll('{locale}', locale));
      if (!(await exists(source))) continue;
      const destination = relative(remoteDir, source).split(sep).join('/');
      const bytes = await readFile(source, 'utf8');
      JSON.parse(bytes);
      await writeWithin(publicDir, destination, bytes);
      files.push(destination);
      copied += 1;
    }
    if (copied === 0) throw artifactError(app, 'remote', `locale pattern has no files: ${pattern}`);
    const relativePattern = relativePatternFile
      .split(sep)
      .join('/')
      .replaceAll(marker, '{locale}');
    emitted.push(`${base}${relativePattern}`);
  }
  return { patterns: emitted, files };
}

/**
 * @param {string} publicDir
 * @param {string} base
 * @param {ReturnType<typeof chunkRelationships>} chunks
 * @param {Awaited<ReturnType<typeof inventory>>} payload
 * @param {ArtifactTemplates | null} templates
 * @param {readonly string[]} localeFiles publication paths of the emitted locale files
 */
async function remoteAssetRecords(publicDir, base, chunks, payload, templates, localeFiles) {
  const records = [];
  for (const chunk of chunks) {
    records.push({
      type: 'module',
      url: `${base}${chunk.path}`,
      integrity: await sri384(within(publicDir, chunk.path)),
    });
  }
  for (const file of payload.filter((candidate) => candidate.path.endsWith('.css'))) {
    const path = file.path.replace(/^public\//u, '');
    records.push({ type: 'style', url: `${base}${path}`, integrity: await sri384(within(publicDir, path)) });
  }
  if (templates !== null && templates.bundle !== null && templates.url !== null) {
    records.push({
      type: 'template',
      url: templates.url,
      integrity: await sri384(within(publicDir, templates.bundle)),
    });
  } else if (templates !== null) {
    // Split templates are fetched one by one, so each needs its own pin. ADR-0129.
    for (const path of templates.files) {
      records.push({
        type: 'template',
        url: `${base}${path}`,
        integrity: await sri384(within(publicDir, path)),
      });
    }
  }
  for (const path of localeFiles) {
    records.push({
      type: 'locale',
      url: `${base}${path}`,
      integrity: await sri384(within(publicDir, path)),
    });
  }
  return records;
}

/**
 * The pins the shell's own payload needs beyond its chunks: every template file, the
 * template bundle and every locale file. Chunks, the stylesheet and the probe are
 * pinned when the import map is written. ADR-0129.
 *
 * @param {string} publicDir
 * @param {ArtifactTemplates} templates
 * @param {Record<string, string>} localeFiles
 * @returns {Promise<Record<string, string>>}
 */
async function payloadPins(publicDir, templates, localeFiles) {
  /** @type {Record<string, string>} */
  const pins = {};
  const paths = [
    ...templates.files,
    ...(templates.bundle === null ? [] : [templates.bundle]),
    ...Object.values(localeFiles).map((url) => url.slice(1)),
  ];
  for (const path of paths) pins[`/${path}`] = await sri384(within(publicDir, path));
  return pins;
}

/** @param {string} path */
async function sri384(path) {
  return `sha384-${createHash('sha384').update(await readFile(path)).digest('base64')}`;
}

/**
 * @param {BuildApplication} app
 * @param {string} name
 * @param {Awaited<ReturnType<typeof inventory>>} files
 * @param {ReturnType<typeof chunkRelationships>} chunks
 * @param {string} entry
 * @param {{ bundle: string | null, files: string[] } | null} templates
 * @returns {ArtifactFile[]} the same inventory, every cache class now admitted
 */
function verifyRemotePayload(app, name, files, chunks, entry, templates) {
  const javascript = files.filter((file) => file.path.endsWith('.js'));
  if (javascript.length === 0 || chunks.length !== javascript.length) {
    throw artifactError(app, 'remote', `${name} has an incomplete JavaScript graph.`);
  }
  if (!chunks.some((chunk) => chunk.path === entry && chunk.entry)) {
    throw artifactError(app, 'remote', `${name} entry is absent from its graph.`);
  }
  for (const file of javascript) {
    if (!HASHED_JAVASCRIPT.test(file.path)) {
      throw artifactError(app, 'remote', `JavaScript chunk is not hash-named: ${file.path}`);
    }
  }
  const forbiddenModules = chunks
    .flatMap((chunk) => chunk.modules)
    .filter(
      (module) =>
        module !== '\0production-artifact.css' &&
        !module.startsWith(ELEMENT_STYLESHEET) &&
        !module.startsWith(`${app.name}/remotes/${name}/`),
    );
  if (forbiddenModules.length > 0) {
    throw artifactError(
      app,
      'remote',
      `${name} bundled modules outside its artifact: ${forbiddenModules.join(', ')}.`,
    );
  }
  if (!files.some((file) => file.path === 'THIRD_PARTY_LICENSES.md')) {
    throw artifactError(app, 'remote', `${name} emitted no license artifact.`);
  }
  if (!files.some((file) => file.path === `${PUBLIC}/build.json`)) {
    throw artifactError(app, 'remote', `${name} emitted no build metadata.`);
  }
  if (
    templates !== null &&
    templates.bundle !== null &&
    !files.some((file) => file.path === `${PUBLIC}/${templates.bundle}`)
  ) {
    throw artifactError(app, 'remote', `${name} template bundle is missing.`);
  }
  for (const template of templates?.files ?? []) {
    if (!files.some((file) => file.path === `${PUBLIC}/${template}`)) {
      throw artifactError(app, 'remote', `${name} template is missing: ${template}`);
    }
  }
  const unknown = files.filter((file) => file.cache === 'unknown').map((file) => file.path);
  if (unknown.length > 0) {
    throw artifactError(app, 'remote', `output is outside the artifact allowlist: ${unknown.join(', ')}`);
  }
  return /** @type {ArtifactFile[]} */ (files);
}

/** @param {ReadonlyArray<ArtifactFile>} files */
function totalsOf(files) {
  return files.reduce(
    (totals, file) => ({
      files: totals.files + 1,
      bytes: totals.bytes + file.bytes,
      gzip: totals.gzip + file.gzip,
      brotli: totals.brotli + file.brotli,
    }),
    { files: 0, bytes: 0, gzip: 0, brotli: 0 },
  );
}

/**
 * Compile the existing application stylesheet with the exact pinned Tailwind CLI, then
 * expose those bytes to Vite as one private CSS module imported by the application entry.
 * The temporary file lives inside the isolated stage and is removed before inventory.
 *
 * @param {BuildApplication} app
 * @param {string} stage
 * @param {string} entry
 */
async function productionCss(app, stage, entry) {
  const temporary = join(stage, '.production.css');
  const shell = await shellFacts(app);
  const compiled = await compileProductionCss(app, join(app.dir, 'src', 'app.css'), temporary, entry, {
    utilities: shell.utilities,
    collection: shell.collection,
  });
  return { ...compiled, collection: shell.collection };
}

/**
 * What the compiled stylesheet is checked against, read from the application's
 * index.html: the utility classes its shell names, and whether it links the
 * collection's stylesheet.
 *
 * The utilities are every plain class token on `<html>` and `<body>`.
 *
 * What the compiled stylesheet is checked against, derived from the application
 * rather than named in this file, because the class one application happens to put
 * on its body is not a fact about the tool. The check exists for the trap in
 * docs/guide/delivery.md. A Tailwind run whose `@source` globs resolved against the
 * wrong directory emits a stylesheet, exits 0, and has scanned nothing, which looks
 * like a build that worked and a site with no styles. The shell's own classes are
 * the ones every page of that application renders, so a stylesheet carrying none of
 * them cannot have read the application.
 *
 * Tokens with a variant or an opacity, such as `sm:flex` or `text-ink/50`, are left
 * out. They are escaped in the emitted selector, and matching them would mean
 * reproducing Tailwind's escaping here to test something the plain tokens beside
 * them already answer.
 *
 * An application that renders none of the collection's elements leaves out its
 * stylesheet, and then the compiled output owes none of the collection's tokens.
 * ADR-0138.
 *
 * @param {BuildApplication} app
 * @returns {Promise<{ utilities: string[], collection: boolean }>}
 */
async function shellFacts(app) {
  const document = parseHtml(await readText(join(app.dir, 'index.html')));
  /** @type {Set<string>} */
  const names = new Set();
  let collection = false;
  visitHtml(document, (node) => {
    if (node.tagName === 'link' && htmlAttribute(node, 'href') === COLLECTION_STYLESHEET) collection = true;
    if (node.tagName !== 'html' && node.tagName !== 'body') return;
    for (const token of (htmlAttribute(node, 'class') ?? '').split(/\s+/u)) {
      if (/^[a-z][a-z0-9-]*$/u.test(token)) names.add(token);
    }
  });
  return { utilities: [...names], collection };
}

/** The collection's component stylesheet, as index.html links it. */
const COLLECTION_STYLESHEET = '/components/style.css';

/**
 * @param {BuildApplication} app
 * @param {string} input
 * @param {string} temporary
 * @param {string} entry
 * @param {{ utilities: ReadonlyArray<string>, collection: boolean, sourceBase?: string }} expected
 *   The utilities that prove the scan read the application, whether the collection's
 *   tokens must be present, and the directory `@source` globs resolve against.
 */
async function compileProductionCss(app, input, temporary, entry, expected) {
  const requiredUtilities = expected.utilities;
  const sourceBase = expected.sourceBase ?? REPO;
  const cli = await requireTailwind(app);
  try {
    await execFileAsync(cli, ['-i', input, '-o', temporary, '--minify', '--cwd', sourceBase], {
      cwd: REPO,
    });
  } catch (error) {
    // The compiler's own message rather than just "it failed". A missing `@import`,
    // an unknown `@source` glob and a syntax error in the application's stylesheet
    // all arrive here, and the useful half is on the child's stderr, which
    // `execFile` puts on the error object and nowhere a caller would look.
    throw artifactError(
      app,
      'css',
      `Tailwind production compilation failed.\n${tailwindOutput(error)}`,
      { cause: error },
    );
  }

  const source = await readFile(temporary, 'utf8');
  // One of them rather than all, because the shell may name a class of its own
  // alongside the utilities and one utility emitted already proves the scan read
  // the application. An empty list means the shell names no plain utility at all,
  // which is a stylesheet this check has nothing to say about rather than a
  // failure. The four checks around it still apply.
  const scanned =
    requiredUtilities.length === 0 ||
    requiredUtilities.some((name) => source.includes(`.${name}`));
  const problems = [
    ...(source.length === 0 ? ['empty'] : []),
    ...(expected.collection && !source.includes('--ui-color-canvas') ? ['shared tokens'] : []),
    ...(scanned ? [] : [`none of the application's own utilities: ${requiredUtilities.join(', ')}`]),
    ...(source.includes('@source') ? ['@source directive'] : []),
    ...(source.includes('tailwind-browser') ? ['browser compiler marker'] : []),
  ];
  if (problems.length > 0) {
    const classes = [...source.matchAll(/\.([a-z][a-z0-9_-]*)/gu)]
      .slice(0, 12)
      .map((match) => match[1])
      .join(', ');
    throw artifactError(
      app,
      'css',
      `compiled stylesheet failed: ${problems.join(', ')}; classes: ${classes || 'none'}.`,
    );
  }

  const virtual = '\0production-artifact.css';
  return {
    temporary,
    plugin: /** @type {import('vite').Plugin} */ ({
      name: 'production-css',
      enforce: 'pre',
      resolveId(id) {
        return id === virtual ? virtual : null;
      },
      load(id) {
        return id === virtual ? source : null;
      },
      transform(code, id) {
        return id.split('?')[0] === entry
          ? { code: `import ${JSON.stringify(virtual)};\n${code}`, map: null }
          : null;
      },
    }),
  };
}

/**
 * Tailwind belongs to the repository being built, not to this package, and these are
 * the four files the build reaches for. Checked together and up front, because the
 * failure otherwise is an ENOENT on a path nobody chose, one stage into a build.
 *
 * Not a dependency of `@srljs/cli` on purpose: the stylesheet being compiled is the
 * application's, written against its config and its version, and a copy pinned here
 * would compile somebody's CSS with a compiler they did not choose.
 *
 * @param {BuildApplication} app
 * @returns {Promise<string>} the CLI's path
 */
async function requireTailwind(app) {
  const cli = join(REPO, 'node_modules', '.bin', 'tailwindcss');
  const pkg = join(REPO, 'node_modules', 'tailwindcss');
  const needed = [
    [cli, '@tailwindcss/cli'],
    [join(pkg, 'index.css'), 'tailwindcss'],
    [join(pkg, 'package.json'), 'tailwindcss'],
    // Read to build THIRD_PARTY_LICENSES.md, which the artifact ships. A build that
    // got this far and then could not write the notice would have to be thrown away.
    [join(pkg, 'LICENSE'), 'tailwindcss'],
  ];

  /** @type {Set<string>} */
  const install = new Set();
  /** @type {string[]} */
  const missing = [];
  for (const [path, from] of needed) {
    if (path === undefined || from === undefined) continue;
    try {
      await access(path);
    } catch {
      missing.push(relative(REPO, path).split(sep).join('/'));
      install.add(from);
    }
  }

  if (missing.length > 0) {
    throw artifactError(
      app,
      'css',
      `the production stylesheet is compiled by this repository's own Tailwind, and ` +
        `${missing.length === 1 ? 'one file it needs is' : `${String(missing.length)} files it needs are`} ` +
        `not there:\n      ${missing.join('\n      ')}\n` +
        `    Run \`npm install --save-dev ${[...install].join(' ')}\`. Tailwind is deliberately ` +
        `not a dependency of @srljs/cli: the stylesheet is yours, written against your config ` +
        `and your version.`,
    );
  }
  return cli;
}

/**
 * The child process's own diagnostics, indented under the failure that reports them.
 *
 * @param {unknown} error
 * @returns {string}
 */
function tailwindOutput(error) {
  const detail = /** @type {{ stderr?: unknown, stdout?: unknown }} */ (error);
  const streams = [detail.stderr, detail.stdout]
    .filter((stream) => typeof stream === 'string')
    .join('\n');
  const text = streams
    // The CLI colours its output, and an escape sequence inside a thrown message is
    // noise in a log file and a lie in a terminal that does not decode it. The rule
    // exists because a control character in a pattern is usually a typo; here it is
    // the thing being matched.
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/gu, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .join('\n      ');
  return text === '' ? '    (the compiler printed nothing)' : `      ${text}`;
}

/**
 * Compile only one remote's class sources. Shared tokens remain available, but shell and
 * sibling application sources cannot leak utilities into this independently released CSS.
 *
 * @param {BuildApplication} app
 * @param {string} remoteDir
 * @param {string} stage
 * @param {string} entry
 */
async function productionRemoteCss(app, remoteDir, stage, entry) {
  const input = join(stage, '.remote-input.css');
  const temporary = join(stage, '.remote-production.css');
  const originalPath = join(app.dir, 'src', 'app.css');
  let source = await readFile(originalPath, 'utf8');
  source = source.replace(/^@source\s+[^;]+;\s*$/gmu, '');
  source = source.replace(/@import\s+(['"])(\.\.?\/[^'"]+)\1/gu, (_match, quote, path) => {
    const target = resolve(dirname(originalPath), String(path));
    let rewritten = relative(dirname(input), target).split(sep).join('/');
    if (!rewritten.startsWith('.')) rewritten = `./${rewritten}`;
    return `@import ${String(quote)}${rewritten}${String(quote)}`;
  });
  let tailwind = relative(
    dirname(input),
    join(REPO, 'node_modules', 'tailwindcss', 'index.css'),
  ).split(sep).join('/');
  if (!tailwind.startsWith('.')) tailwind = `./${tailwind}`;
  source = source.replace(
    /@import\s+(['"])tailwindcss\1/gu,
    (_match, quote) => `@import ${String(quote)}${tailwind}${String(quote)}`,
  );
  const remoteSource = remoteDir.split(sep).join('/');
  source += `\n@source '${remoteSource}';\n`;
  await writeWithin(stage, basename(input), source);
  // Not the shell's classes, because this stylesheet is compiled from one remote's
  // sources alone and the body the shell renders is not among them. What every
  // remote in the collection does draw is muted text.
  const compiled = await compileProductionCss(app, input, temporary, entry, {
    utilities: ['text-muted'],
    collection: true,
    sourceBase: remoteDir,
  });
  return { ...compiled, input };
}

/**
 * Vite extracts JavaScript dependency notices. Tailwind enters through its CLI rather
 * than the JavaScript graph, so its full notice is added from the exact pinned package.
 *
 * @param {string} stage
 * @param {string} publicDir
 */
async function emitLicenses(stage, publicDir) {
  const generated = join(publicDir, 'THIRD_PARTY_LICENSES.md');
  const javascript = (await readFile(generated, 'utf8')).trimEnd();
  const tailwindPackage = JSON.parse(
    await readFile(join(REPO, 'node_modules', 'tailwindcss', 'package.json'), 'utf8'),
  );
  const tailwind = (await readFile(join(REPO, 'node_modules', 'tailwindcss', 'LICENSE'), 'utf8')).trim();
  const source =
    `${javascript}\n\n## tailwindcss - ${String(tailwindPackage.version)} ` +
    `(${String(tailwindPackage.license)})\n\n${tailwind}\n`;
  await writeWithin(stage, 'THIRD_PARTY_LICENSES.md', source);
  await rm(generated);
}

/**
 * Let Vite consume the real application HTML after removing source-delivery-only nodes.
 * parse5 owns HTML syntax; this code owns only which application facts survive production.
 * Shared source-delivery facts are counted exactly, except the default palette, which an
 * application may replace. Application-specific duplicated nodes opt out with
 * `data-artifact="source-only"`, so this module never learns their contents.
 *
 * Subtractive, and only subtractive. `order: 'pre'` runs this before a chunk has been
 * emitted, so nothing here can name one; what the document says about the module graph
 * is written later, from the graph itself, by `document-head.mjs`. ADR-0080.
 *
 * Exported for tests.
 *
 * @internal
 * @param {BuildApplication} app
 * @returns {import('vite').Plugin}
 */
export function productionHtml(app) {
  return {
    name: 'production-html',
    transformIndexHtml: {
      order: 'pre',
      handler(source) {
        const document = parseHtml(source);
        const removed = {
          theme: 0,
          themePalette: 0,
          importMap: 0,
          tailwind: 0,
          tailwindInput: 0,
        };
        let entry = 0;
        let root = 0;
        let noscript = 0;
        let icon = false;

        visitHtml(document, (node) => {
          if (node.tagName === 'script' && htmlAttribute(node, 'type') === 'module') {
            if (htmlAttribute(node, 'src') === '/src/main.js') entry += 1;
          }
          if (node.tagName === 'app-root') root += 1;
          if (node.tagName === 'noscript') noscript += 1;
          if (node.tagName === 'link' && /(?:^|\s)icon(?:\s|$)/u.test(htmlAttribute(node, 'rel') ?? '')) {
            icon = true;
          }
        });
        pruneHtml(document, (node) => {
          if (node.nodeName === '#comment') return true;
          if (htmlAttribute(node, 'data-artifact') === 'source-only') return true;
          if (node.tagName === 'link' && htmlAttribute(node, 'href') === COLLECTION_STYLESHEET) {
            removed.theme += 1;
            return true;
          }
          // The palette is a second link and a second fact. The compiled
          // stylesheet carries both sheets, so an artifact that still asks the
          // origin for one of them makes a request that 404s in the deployed
          // shape. The default palette is optional. An application with its own
          // deletes this link and marks its replacement source-only.
          if (
            node.tagName === 'link' &&
            htmlAttribute(node, 'href') === '/components/theme-default.css'
          ) {
            removed.themePalette += 1;
            return true;
          }
          if (node.tagName === 'script' && htmlAttribute(node, 'type') === 'importmap') {
            removed.importMap += 1;
            return true;
          }
          if (
            node.tagName === 'script' &&
            htmlAttribute(node, 'src') === '/lib/vendor/tailwind-browser.js'
          ) {
            removed.tailwind += 1;
            return true;
          }
          if (node.tagName === 'style' && htmlAttribute(node, 'type') === 'text/tailwindcss') {
            removed.tailwindInput += 1;
            return true;
          }
          return false;
        });

        const facts = { ...removed, entry, root, noscript };
        // The collection's stylesheet and its palette are optional, for an application
        // that renders none of the collection. ADR-0138.
        const drift = Object.entries(facts).filter(
          ([name, count]) => count !== 1 && !((name === 'theme' || name === 'themePalette') && count === 0),
        );
        if (drift.length > 0) {
          throw artifactError(
            app,
            'html',
            `expected one of each production HTML fact; saw ${drift
              .map(([name, count]) => `${name}=${String(count)}`)
              .join(', ')}.`,
          );
        }
        // An empty icon spares the browser a `/favicon.ico` request that would 404,
        // unless the application names its own, which the build emits as an asset.
        return {
          html: serialize(/** @type {never} */ (document)),
          tags: icon
            ? []
            : [
                {
                  tag: 'link',
                  attrs: { rel: 'icon', href: 'data:,' },
                  injectTo: 'head',
                },
              ],
        };
      },
    },
  };
}

/**
 * @typedef {{ nodeName: string, tagName?: string, attrs?: Array<{ name: string, value: string }>, childNodes?: HtmlNode[], value?: string }} HtmlNode
 */

/**
 * @param {HtmlNode} node
 * @param {(node: HtmlNode) => void} visit
 */
function visitHtml(node, visit) {
  visit(node);
  for (const child of node.childNodes ?? []) visitHtml(child, visit);
}

/**
 * @param {HtmlNode} node
 * @param {(node: HtmlNode) => boolean} remove
 */
function pruneHtml(node, remove) {
  if (node.childNodes === undefined) return;
  node.childNodes = node.childNodes.filter((child) => !remove(child));
  for (const child of node.childNodes) pruneHtml(child, remove);
}

/**
 * @param {HtmlNode} node
 * @param {string} name
 */
function htmlAttribute(node, name) {
  return node.attrs?.find((attribute) => attribute.name === name)?.value;
}

/**
 * Emit every locale bundle as an immutable, hash-named file, and return the mapping
 * from the URL the manifest declares to the file that answers for it.
 *
 * Everything under `assets/` is hash-named and served for a year. A locale bundle
 * at a stable URL like `/i18n/en.json` has to be served `private, no-cache`, so
 * every load revalidates it, and it sits in startup step 4, on the critical path,
 * before the first render. This mapping makes locale bundles immutable too, and it
 * goes where the runtime already reads its locales from. ADR-0083.
 *
 * The emitted path mirrors the declared one beneath `assets/`, so `/i18n/en.json`
 * becomes `/assets/i18n/en-<hash>.json`. Uniqueness is inherited from a URL the
 * manifest has already admitted rather than invented here, and the existing
 * `immutable` rule covers the result without a per-asset exception.
 *
 * Every declared bundle must exist. The runtime tolerates a missing one, because a
 * half-translated locale is a normal state while translating, but an artifact that
 * shipped without a file its own manifest names would tolerate it silently,
 * forever. A manifest without `i18n` declares none, and the artifact carries none.
 *
 * @param {BuildApplication} app
 * @param {string} publicDir
 * @param {import('@srljs/core/lib/core/localization/types.js').I18nConfig} i18n
 * @returns {Promise<Record<string, string>>} declared URL to emitted URL
 */
async function emitLocaleFiles(app, publicDir, i18n) {
  /** @type {Record<string, string>} */
  const files = {};
  for (const locale of i18n.supportedLocales) {
    for (const pattern of i18n.bundles) {
      const url = pattern.replaceAll('{locale}', locale);
      if (files[url] !== undefined) continue;
      if (url.includes('?')) {
        throw artifactError(
          app,
          'runtime',
          `locale bundle URL carries a query, and the build maps each URL to one file: ${url}`,
        );
      }
      if (url.startsWith('/assets/')) {
        throw artifactError(
          app,
          'runtime',
          `locale bundle is declared inside /assets/, which the build owns: ${url}`,
        );
      }
      const source = await readFile(urlToFile(app.dir, url), 'utf8');
      JSON.parse(source);
      const path = `assets${hashedName(url, contentHash(source))}`;
      await writeWithin(publicDir, path, source);
      files[url] = `/${path}`;
    }
  }
  return files;
}

/**
 * Emit the release identity every artifact carries, whatever it was built from.
 *
 * @param {string} publicDir
 * @param {{ commit: string | null, sourceDateEpoch: number | null }} release
 * @param {BuildApplication} app
 */
async function emitReleaseIdentity(publicDir, release, app) {
  const build = { version: 1, app: app.name, release, target: TARGET };
  await writeWithin(publicDir, 'build.json', `${JSON.stringify(build, null, 2)}\n`);
}

/**
 * Write the page's pin table and return the exact CSP header that admits it.
 *
 * The import map's integrity block binds every emitted chunk, every payload pin, the
 * local controls, the stylesheet and every remote asset to their bytes. The stylesheet's
 * `<link>` carries its pin too, because browsers read a stylesheet's integrity only
 * from the element. The probe is pinned to `PROBE_PIN`, which its bytes never match.
 * ADR-0129.
 *
 * Remote pins come last. Composition removes and appends them, so a recomposed shell
 * keeps the order of the one it came from, and a rollback restores the same bytes.
 *
 * Every document gets the same map, because the CSP admits it by one hash.
 * ADR-0144.
 *
 * @param {BuildApplication} app
 * @param {ArtifactSite} site
 * @param {ReturnType<typeof chunkRelationships>} chunks
 * @param {Record<string, string>} shared the shared facade entries
 * @param {Readonly<Record<string, string>>} pins from `payloadPins`
 * @param {ReadonlyArray<{ url: string, integrity: string }>} remoteAssets
 */
async function emitSecurity(app, site, chunks, shared, pins, remoteAssets) {
  const publicDir = join(site.root, PUBLIC);
  /** @type {Record<string, string>} */
  const integrity = {};
  for (const chunk of chunks) {
    integrity[`/${chunk.path}`] = await sri384(within(publicDir, chunk.path));
  }
  if (Object.keys(integrity).length === 0) {
    throw artifactError(app, 'security', 'generated module graph is empty.');
  }
  for (const [url, digest] of Object.entries(pins)) {
    if (integrity[url] !== undefined && integrity[url] !== digest) {
      throw artifactError(app, 'security', `two assets claim ${url}.`);
    }
    integrity[url] = digest;
  }

  integrity[PROBE_CONTROL_URL] = PROBE_CONTROL_PIN;
  integrity[PROBE_EMPTY_URL] = PROBE_PIN;
  integrity[PROBE_URL] = PROBE_PIN;
  const imports = { ...shared, [PROBE_SPECIFIER]: PROBE_URL };

  const trees = (await readDocuments(site)).map(({ path, html }) => ({
    path,
    tree: parseHtml(html),
  }));
  /** @type {HtmlNode[]} */
  const stylesheets = [];
  for (const { tree } of trees) {
    visitHtml(tree, (node) => {
      if (node.tagName === 'link' && htmlAttribute(node, 'rel') === 'stylesheet') {
        stylesheets.push(node);
      }
    });
  }
  /** @type {string[]} */
  const styleOrigins = [];
  for (const link of stylesheets) {
    const href = htmlAttribute(link, 'href');
    // Another origin's stylesheet, such as a font service's, carries the author's own
    // pin, which the browser checks. Its bytes never pass through this build. ADR-0139.
    const external = externalStylesheet(link);
    if (external !== null) {
      styleOrigins.push(external);
      continue;
    }
    if (href === undefined || !href.startsWith('/assets/')) {
      throw artifactError(
        app,
        'security',
        `production HTML links a stylesheet outside /assets/, ${String(href)}, which it can't pin. ` +
          'A stylesheet on another https origin passes with its own integrity and crossorigin attributes.',
      );
    }
    const digest = await sri384(within(publicDir, href.slice(1)));
    integrity[href] = digest;
    link.attrs = [
      ...(link.attrs ?? []).filter((attribute) => attribute.name !== 'integrity'),
      { name: 'integrity', value: digest },
    ];
  }
  for (const asset of remoteAssets) {
    if (integrity[asset.url] !== undefined && integrity[asset.url] !== asset.integrity) {
      throw artifactError(app, 'security', `two assets claim ${asset.url}.`);
    }
    integrity[asset.url] = asset.integrity;
  }

  const importMap = embedJson({ imports, integrity });
  const inlineHash = importMapHash(importMap);
  for (const { path, tree } of trees) {
    insertImportMap(app, path, tree, importMap);
    await writeWithin(site.root, path, serialize(/** @type {never} */ (tree)));
  }
  await verifyImportMap(app, site, importMap);

  return {
    security: {
      importMap: { source: importMap, sha256: inlineHash },
      pins: Object.entries(integrity).map(([path, value]) => ({ path, integrity: value })),
      csp: cspForImportMap(inlineHash, styleOrigins),
    },
    integrity,
  };
}

/**
 * Put the import map in one document's head, before its module entry.
 *
 * @param {BuildApplication} app
 * @param {string} path the document's inventory path, for a refusal
 * @param {HtmlNode} tree
 * @param {string} importMap
 */
function insertImportMap(app, path, tree, importMap) {
  /** @type {HtmlNode[]} */
  const heads = [];
  visitHtml(tree, (node) => {
    if (node.tagName === 'head') heads.push(node);
  });
  const head = heads[0];
  if (heads.length !== 1 || head?.childNodes === undefined) {
    throw artifactError(app, 'security', `${path} has ${String(heads.length)} head elements.`);
  }
  const entryIndex = head.childNodes.findIndex(
    (node) => node.tagName === 'script' && htmlAttribute(node, 'type') === 'module',
  );
  if (entryIndex === -1) {
    throw artifactError(app, 'security', `${path} has no module entry for integrity map.`);
  }
  const fragment = /** @type {HtmlNode} */ (
    /** @type {unknown} */ (parseFragment(`<script type="importmap">${importMap}</script>`))
  );
  const script = fragment.childNodes?.[0];
  if (script === undefined) {
    throw artifactError(app, 'security', 'could not construct integrity import map.');
  }
  head.childNodes.splice(entryIndex, 0, script);
}

/**
 * The origin of a stylesheet linked from another https origin with the author's
 * integrity pin, or null for any other link.
 *
 * Both attributes are required. Without `integrity` nothing pins the bytes, and
 * without `crossorigin` the browser cannot check the pin on a response from another
 * origin and refuses the stylesheet.
 *
 * @param {HtmlNode} link
 * @returns {string | null}
 */
function externalStylesheet(link) {
  const href = htmlAttribute(link, 'href');
  if (href === undefined || !/^https:\/\//u.test(href)) return null;
  const integrity = htmlAttribute(link, 'integrity') ?? '';
  if (!/^sha(?:256|384|512)-[A-Za-z0-9+/]+=*$/u.test(integrity)) return null;
  if (htmlAttribute(link, 'crossorigin') === undefined) return null;
  return new URL(href).origin;
}

/**
 * The origins of the document's author-pinned external stylesheets, for its CSP.
 *
 * @param {string} html
 * @returns {string[]}
 */
function externalStyleOrigins(html) {
  const document = parseHtml(html);
  /** @type {string[]} */
  const origins = [];
  visitHtml(document, (node) => {
    if (node.tagName !== 'link' || htmlAttribute(node, 'rel') !== 'stylesheet') return;
    const origin = externalStylesheet(node);
    if (origin !== null) origins.push(origin);
  });
  return origins;
}

/** @param {string} source */
function importMapHash(source) {
  return `sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}`;
}

/**
 * @param {string} inlineHash
 * @param {readonly string[]} [styleOrigins] origins of author-pinned external
 *   stylesheets. What such a stylesheet loads in turn, such as fonts, needs its own
 *   directive, which the build cannot see.
 */
function cspForImportMap(inlineHash, styleOrigins = []) {
  const styles = [...new Set(styleOrigins)].map((origin) => ` ${origin}`).join('');
  return (
    `default-src 'self'; script-src 'self' '${inlineHash}' ${PROBE_CSP}; ` +
    `style-src 'self' 'unsafe-inline'${styles}; img-src 'self' data:; connect-src 'self'; ` +
    `object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; ` +
    `trusted-types lit-html ui-test ui-test-template srl-worker; require-trusted-types-for 'script'`
  );
}

/** @param {BuildApplication} app @param {string} source @param {string} importMap */
function replaceImportMap(app, source, importMap) {
  const document = parseHtml(source);
  /** @type {HtmlNode[]} */
  const scripts = [];
  visitHtml(document, (node) => {
    if (node.tagName === 'script' && htmlAttribute(node, 'type') === 'importmap') {
      scripts.push(node);
    }
  });
  const script = scripts[0];
  const text = script?.childNodes?.[0];
  if (
    scripts.length !== 1 ||
    script?.childNodes?.length !== 1 ||
    text?.nodeName !== '#text' ||
    typeof text.value !== 'string'
  ) {
    throw artifactError(
      app,
      'compose',
      `production HTML has ${String(scripts.length)} writable integrity import maps.`,
    );
  }
  text.value = importMap;
  return serialize(/** @type {never} */ (document));
}

/**
 * Re-read every written document and prove its import map is `source`, whole.
 *
 * A value that ended the script element early would leave the parsed text shorter
 * than `source` and turn the rest into markup. `embedJson` makes that impossible, and
 * this proves it on the bytes that ship. ADR-0132.
 *
 * @param {BuildApplication} app
 * @param {ArtifactSite} site
 * @param {string} source
 */
async function verifyImportMap(app, site, source) {
  for (const { path, html } of await readDocuments(site)) {
    const document = parseHtml(html);
    /** @type {HtmlNode[]} */
    const maps = [];
    visitHtml(document, (node) => {
      if (node.tagName === 'script' && htmlAttribute(node, 'type') === 'importmap') maps.push(node);
    });
    const text = maps[0]?.childNodes?.[0];
    if (maps.length !== 1 || maps[0]?.childNodes?.length !== 1 || text?.value !== source) {
      throw artifactError(app, 'security', `${path} does not carry the import map it was written with.`);
    }
  }
}

/**
 * Prove the emitted document is the production one, and name the stylesheet it
 * loads.
 *
 * The name is returned rather than merely asserted because it has a second reader:
 * the generated service worker precaches it. The rules below already establish that
 * there is exactly one, that it is hash-named and that the document loads it, which
 * is everything a precache entry needs to be true. ADR-0088.
 *
 * Every document passes the same checks. Only the fallback must hold an empty root,
 * because a prerendered document holds its route's render there. A document loads the
 * stylesheet by linking it or by holding its text. ADR-0153.
 *
 * The checks read elements, so a page may write anything in its text. ADR-0159.
 *
 * @param {BuildApplication} app
 * @param {ArtifactSite} site
 * @param {readonly string[]} styled the Elements whose scoped rules the graph imported
 * @param {boolean} collection the application links the collection's stylesheet, so
 *   its tokens must be in the compiled one. ADR-0138.
 * @returns {Promise<string | null>} the stylesheet's URL, or null for a document with none
 */
async function verifyBrowserRoot(app, site, styled, collection) {
  const publicDir = join(site.root, PUBLIC);
  const sources = (await readDocuments(site)).map(({ path, fallback, html }) => ({
    path,
    fallback,
    elements: elementsOf(html),
  }));
  for (const { path, fallback, elements } of sources) {
    const retained = developmentMarkers(elements);
    if (retained.length > 0) {
      throw artifactError(app, 'verify', `${path} retains ${retained.join(', ')}.`);
    }
    const root = elements.find(({ tagName }) => tagName === 'app-root');
    const rooted = root !== undefined && (!fallback || (root.empty && root.attributes.size === 0));
    if (!rooted || !elements.some(({ tagName }) => tagName === 'noscript')) {
      throw artifactError(app, 'verify', `${path} lost root or noscript markup.`);
    }
    const maps = elements.filter(
      ({ tagName, attributes }) => tagName === 'script' && attributes.get('type') === 'importmap',
    );
    if (maps.length !== 1) {
      throw artifactError(app, 'verify', `${path} must contain one integrity import map.`);
    }
  }

  const cssPaths = (await walk(publicDir, /\.css$/u)).sort();
  if (cssPaths.length !== 1) {
    throw artifactError(app, 'verify', `expected one production stylesheet; saw ${String(cssPaths.length)}.`);
  }
  const cssPath = cssPaths[0];
  if (cssPath === undefined) return null;
  const relativeCss = relative(publicDir, cssPath).split(sep).join('/');
  if (!/^assets\/[a-z0-9_-]+-[A-Za-z0-9_-]{8}\.css$/u.test(relativeCss)) {
    throw artifactError(app, 'verify', `production stylesheet is not hash-named: ${relativeCss}`);
  }
  const css = await readFile(cssPath, 'utf8');
  // The parser reads every line ending as a line feed.
  const inlined = styleText(css).replace(/\r\n?/gu, '\n');
  for (const { path, elements } of sources) {
    const styled = elements.some(
      ({ tagName, attributes, text }) =>
        (tagName === 'style' && text === inlined) ||
        (tagName === 'link' &&
          attributes.get('rel') === 'stylesheet' &&
          attributes.get('href') === `/${relativeCss}`),
    );
    if (!styled) {
      throw artifactError(app, 'verify', `${path} does not load ${relativeCss}.`);
    }
  }
  if ((collection && !css.includes('--ui-color-canvas')) || css.includes('@source') || css.includes('@import')) {
    throw artifactError(app, 'verify', 'production stylesheet lost tokens or retains build directives.');
  }
  verifyScopedRules(app, css, styled);
  return `/${relativeCss}`;
}

/**
 * Prove every styled Element the graph bundled has its scoped rules in the stylesheet
 * that shipped. An Element declared `styles: 'bundled'` fetches nothing, so a rule
 * missing here is a component rendered unstyled with no request that failed. ADR-0119.
 *
 * @param {BuildApplication} app
 * @param {string} css
 * @param {readonly string[]} styled
 */
function verifyScopedRules(app, css, styled) {
  const missing = styled.filter((tag) => !new RegExp(`@scope\\s*\\(\\s*${tag}\\s*\\)`, 'u').test(css));
  if (missing.length > 0) {
    throw artifactError(
      app,
      'verify',
      `production stylesheet lacks the scoped rules of ${missing.map((tag) => `<${tag}>`).join(', ')}.`,
    );
  }
}

/** The prefix of the virtual CSS module holding one Element's scoped rules. */
const ELEMENT_STYLESHEET = '\0element-stylesheet:';

/**
 * Inject explicit built template URLs into every bundled `defineComponent` call.
 * Source stays untouched, and only Vite's in-memory module text changes. TypeScript
 * AST ranges make
 * object formatting irrelevant and keep strings or comments containing the same words
 * out of the transform.
 *
 * A styled Element is declared `styles: 'bundled'` instead of `true`, and its module
 * imports a virtual CSS module holding its rules scoped by the same function the browser
 * uses. The stylesheet is therefore part of whichever chunk needs the Element, and
 * `cssCodeSplit: false` folds every chunk's rules into the one stylesheet. ADR-0119.
 *
 * @param {BuildApplication} app
 * @param {import('../project-model/types.js').ProjectModel} model
 * @param {string} base
 */
function templateTransform(app, model, base) {
  /** @type {Map<string, import('../project-model/types.js').ElementRecord[]>} */
  const byModule = new Map();
  for (const record of model.elements.values()) {
    if (record.kind !== 'defineComponent' || record.template === null) continue;
    const records = byModule.get(record.module) ?? [];
    records.push(record);
    byModule.set(record.module, records);
  }

  /** @type {Map<string, TemplateAsset>} */
  const used = new Map();
  /** @type {Map<string, import('../project-model/types.js').ElementRecord>} */
  const styled = new Map();
  /** @type {Set<string>} */
  const scoped = new Set();

  return {
    plugin: /** @type {import('vite').Plugin} */ ({
      name: 'production-template-identity',
      enforce: 'pre',
      resolveId(id) {
        return id.startsWith(ELEMENT_STYLESHEET) ? id : null;
      },
      async load(id) {
        if (!id.startsWith(ELEMENT_STYLESHEET)) return null;
        const tag = id.slice(ELEMENT_STYLESHEET.length, -'.css'.length);
        const record = styled.get(tag);
        if (record === undefined || record.stylesheet === null) {
          throw artifactError(app, 'css', `no bundled Element <${tag}> declares a stylesheet.`);
        }
        const path = relative(REPO, record.stylesheet);
        try {
          const rules = scopeStylesheet(tag, await readFile(record.stylesheet, 'utf8'), path);
          if (rules !== '') scoped.add(tag);
          return rules;
        } catch (cause) {
          throw artifactError(
            app,
            'css',
            cause instanceof Error ? cause.message : `${path}: ${String(cause)}`,
            { cause },
          );
        }
      },
      async transform(code, id) {
        const module = id.split('?')[0] ?? id;
        const records = byModule.get(module);
        if (records === undefined || records.length === 0) return null;

        const tree = ts.createSourceFile(
          module,
          code,
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.JS,
        );
        /** @type {Map<string, ts.ObjectLiteralExpression[]>} */
        const definitions = new Map();

        /** @param {ts.Node} node */
        const visit = (node) => {
          if (ts.isCallExpression(node) && calledName(node.expression) === 'defineComponent') {
            const object = node.arguments[0];
            if (object !== undefined && ts.isObjectLiteralExpression(object)) {
              const tag = literalProperty(object, 'tag');
              if (tag !== null) {
                const found = definitions.get(tag) ?? [];
                found.push(object);
                definitions.set(tag, found);
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(tree);

        /** @type {Array<{ start: number, end: number, text: string }>} */
        const edits = [];
        for (const record of records) {
          const matches = definitions.get(record.tag) ?? [];
          if (matches.length !== 1) {
            throw artifactError(
              app,
              'templates',
              `${relative(REPO, module)} maps <${record.tag}> to ${String(matches.length)} ` +
                'statically readable defineComponent calls; expected exactly one.',
            );
          }
          if (record.templateExists !== true) {
            throw artifactError(
              app,
              'templates',
              `<${record.tag}> names missing template ${relative(REPO, record.template ?? '')}.`,
            );
          }

          const asset = await templateAsset(app, record, base);
          const definition = matches[0];
          if (definition === undefined) continue;
          const existing = propertyAssignment(definition, 'template');
          if (existing === null) {
            edits.push({
              start: definition.getStart(tree) + 1,
              end: definition.getStart(tree) + 1,
              text: `template: ${JSON.stringify(asset.url)}, `,
            });
          } else {
            edits.push({
              start: existing.initializer.getStart(tree),
              end: existing.initializer.getEnd(),
              text: JSON.stringify(asset.url),
            });
          }

          if (record.stylesheet !== null) {
            if (record.stylesheetExists !== true) {
              throw artifactError(
                app,
                'css',
                `<${record.tag}> declares missing stylesheet ${relative(REPO, record.stylesheet)}.`,
              );
            }
            const styles = propertyAssignment(definition, 'styles');
            if (styles !== null) {
              edits.push({
                start: styles.initializer.getStart(tree),
                end: styles.initializer.getEnd(),
                text: "'bundled'",
              });
            }
            edits.push({
              start: 0,
              end: 0,
              text: `import ${JSON.stringify(`${ELEMENT_STYLESHEET}${record.tag}.css`)};\n`,
            });
            styled.set(record.tag, record);
          }

          const collision = used.get(asset.url);
          if (collision !== undefined && collision.source !== asset.source) {
            throw artifactError(
              app,
              'templates',
              `${asset.url} maps both <${collision.tag}> and <${asset.tag}> to different bytes.`,
            );
          }
          used.set(asset.url, asset);
        }

        let transformed = code;
        for (const edit of edits.sort((left, right) => right.start - left.start)) {
          transformed = transformed.slice(0, edit.start) + edit.text + transformed.slice(edit.end);
        }
        return { code: transformed, map: null };
      },
    }),
    assets: () => [...used.values()].sort((left, right) => left.url.localeCompare(right.url)),
    /** The Elements whose non-empty scoped rules the graph imported. */
    stylesheets: () => [...scoped].sort(),
  };
}

/**
 * One template, minified, named after the bytes that will actually be served.
 *
 * The hash is of the emitted markup rather than of the authored file, because the
 * name is a cache key for what the browser receives. Hashing the source would hold
 * a URL still while its bytes changed the day the minifier did. `minifyTemplate`
 * proves the two parse to the same tree (ADR-0070).
 *
 * @param {BuildApplication} app
 * @param {import('../project-model/types.js').ElementRecord} record
 * @param {string} base
 * @returns {Promise<TemplateAsset>}
 */
async function templateAsset(app, record, base) {
  const template = String(record.template);
  const authored = await readFile(template, 'utf8');
  let source;
  try {
    source = minifyTemplate(authored);
  } catch (cause) {
    throw artifactError(
      app,
      'templates',
      `<${record.tag}> (${relative(REPO, template)}): ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
  }
  const hash = contentHash(source);
  const path = `assets/templates/${record.tag}-${hash}.html`;
  return { tag: record.tag, module: record.module, template, url: `${base}${path}`, path, source };
}

/**
 * Emit one immutable file per template, plus, under `bundle` delivery, the single
 * JSON keyed by those final URLs that the runtime manifest points at. Reading the
 * emitted bytes back before publication makes stale or malformed markup a build
 * failure rather than a blank route.
 *
 * The per-template files are the delivery under every mode rather than a fallback.
 * A component names its own template URL and fetches it when its chunk loads. What
 * the three modes decide is who says those URLs out loud and when, which is what
 * `emitApplicationManifest` reads this `delivery` back out for. ADR-0081.
 *
 * @param {BuildApplication} app
 * @param {string} stage
 * @param {TemplateAsset[]} assets
 * @param {string} base
 * @param {TemplateDelivery} delivery
 */
async function emitTemplateFiles(app, stage, assets, base, delivery) {
  if (assets.length === 0) {
    throw artifactError(app, 'templates', 'bundled graph contains no component templates.');
  }

  for (const asset of assets) await writeWithin(stage, asset.path, asset.source);
  for (const asset of assets) {
    if ((await readFile(within(stage, asset.path), 'utf8')) !== asset.source) {
      throw artifactError(app, 'templates', `template bytes drifted for <${asset.tag}>.`);
    }
  }

  const files = assets.map((asset) => asset.path);
  const bytes = assets.reduce((total, asset) => total + Buffer.byteLength(asset.source), 0);
  // Both split modes emit exactly this and nothing more. They diverge in the
  // manifest rather than in the artifact, so the same fifty files either way,
  // announced or not.
  if (delivery !== 'bundle') {
    return { delivery, bundle: null, url: null, count: assets.length, bytes, files };
  }

  /** @type {Record<string, string>} */
  const bundle = {};
  for (const asset of assets) bundle[asset.url] = asset.source;

  const bundleSource = `${JSON.stringify(bundle)}\n`;
  const bundleHash = contentHash(bundleSource);
  const bundlePath = `assets/templates-${bundleHash}.json`;
  await writeWithin(stage, bundlePath, bundleSource);

  const emitted = JSON.parse(await readFile(within(stage, bundlePath), 'utf8'));
  for (const asset of assets) {
    if (emitted[asset.url] !== asset.source) {
      throw artifactError(app, 'templates', `template bundle bytes drifted for <${asset.tag}>.`);
    }
  }
  if (Object.keys(emitted).length !== assets.length) {
    throw artifactError(
      app,
      'templates',
      `template bundle has ${String(Object.keys(emitted).length)} keys for ` +
        `${String(assets.length)} transformed definitions.`,
    );
  }

  return {
    delivery,
    bundle: bundlePath,
    url: `${base}${bundlePath}`,
    count: assets.length,
    bytes,
    files,
  };
}

/**
 * @param {BuildApplication} app
 * @param {string} delivery
 * @returns {asserts delivery is TemplateDelivery}
 */
function validateDelivery(app, delivery) {
  if (!TEMPLATE_DELIVERY.has(delivery)) {
    throw artifactError(
      app,
      'templates',
      `template delivery must be one of ${[...TEMPLATE_DELIVERY].join(', ')}: ${delivery}`,
    );
  }
}

/**
 * @param {ts.LeftHandSideExpression} expression
 * @returns {string | null}
 */
function calledName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const owner = calledName(expression.expression);
    return owner === null ? expression.name.text : `${owner}.${expression.name.text}`;
  }
  return null;
}

/**
 * @param {ts.ObjectLiteralExpression} object
 * @param {string} name
 */
function propertyAssignment(object, name) {
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const propertyName = ts.isIdentifier(property.name)
      ? property.name.text
      : ts.isStringLiteralLike(property.name)
        ? property.name.text
        : null;
    if (propertyName === name) return property;
  }
  return null;
}

/**
 * @param {ts.ObjectLiteralExpression} object
 * @param {string} name
 */
function literalProperty(object, name) {
  const property = propertyAssignment(object, name);
  return property !== null && ts.isStringLiteralLike(property.initializer)
    ? property.initializer.text.toLowerCase()
    : null;
}

/**
 * Resolve source prefixes from the application import map and admit only bare imports
 * already declared there. Bare dependencies then resolve from the exact local npm
 * versions; no build-time network resolver exists.
 *
 * @param {BuildApplication} app
 * @param {Record<string, string>} prefixes
 * @returns {Promise<import('vite').Plugin>}
 */
async function importMapResolver(app, prefixes) {
  const html = await readText(join(app.dir, 'index.html'));
  const { imports } = extractImportMap(html, `${app.name}/index.html`);
  const bare = new Set(
    Object.keys(imports).filter((specifier) => !specifier.startsWith('/') && !specifier.endsWith('/')),
  );
  const orderedPrefixes = Object.entries(prefixes).sort(
    ([left], [right]) => right.length - left.length,
  );

  return {
    name: 'repository-import-map',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source.startsWith('\0')) return null;
      if (source === REPO || source.startsWith(`${REPO}${sep}`)) return source;
      if (isDependency(importer)) return null;
      if (/^(?:https?:)?\/\//u.test(source)) {
        throw artifactError(app, 'resolve', `network module is forbidden: ${source}`);
      }
      for (const [prefix, directory] of orderedPrefixes) {
        if (source.startsWith(prefix)) return join(directory, source.slice(prefix.length));
      }
      // A library entry such as `@srljs/core` resolves through the map to the source
      // entry, which shares its modules with the deep paths. Through `exports` it would
      // reach the bundle, a second copy of every module. ADR-0124.
      const mapped = imports[source];
      if (mapped !== undefined && ENTRY_SPECIFIERS[source] === mapped) return urlToFile(app.dir, mapped);
      if (source.startsWith('/')) return urlToFile(app.dir, source);
      if (isBare(source) && !bare.has(source)) {
        throw artifactError(
          app,
          'resolve',
          `bare import is absent from ${app.name}/index.html: ${source}`,
        );
      }
      return null;
    },
  };
}

/** @param {string} specifier */
function isBare(specifier) {
  return !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('\0');
}

/**
 * Whether a module doing the importing is a third-party dependency resolving its own
 * internals, which the import map has nothing to say about and Vite resolves the
 * ordinary way.
 *
 * Living under node_modules is the signal, and the library is the exception. When
 * the package was installed from the registry rather than checked out beside the
 * application, every module of it sits under node_modules and every one of them
 * imports `@core/`, the prefixes only the import map resolves. Excluding it here on
 * the strength of its path would leave the framework's own imports to a resolver
 * that cannot see the map, which fails the build on the first `@core/` it meets.
 *
 * @param {string | undefined} importer
 * @returns {boolean}
 */
function isDependency(importer) {
  if (importer === undefined || !importer.includes(`${sep}node_modules${sep}`)) return false;
  return !importer.startsWith(`${PACKAGE}${sep}`);
}

/**
 * @param {BuildApplication} app
 */
function validateApp(app) {
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(app.name)) {
    throw artifactError(app, 'input', `invalid application name: ${app.name}`);
  }
  const inside = relative(REPO, resolve(app.dir));
  if (inside.startsWith(`..${sep}`) || inside === '..' || inside === '') {
    throw artifactError(app, 'input', 'application directory must be inside repository root.');
  }
}

/**
 * Repository output is allowed only below dist/. Output outside the repository is
 * admitted by `admitOutput`, which replaces only a directory a build wrote. ADR-0132.
 *
 * @param {string} outDir
 * @param {BuildApplication} app
 * @param {boolean} force
 */
async function validateOutput(outDir, app, force) {
  const output = resolve(outDir);
  const insideRepo = relative(REPO, output);
  const insideDist = relative(DIST, output);
  const inRepository = insideRepo !== '..' && !insideRepo.startsWith(`..${sep}`);
  const belowDist = insideDist !== '' && insideDist !== '..' && !insideDist.startsWith(`..${sep}`);

  if (inRepository && !belowDist) {
    throw artifactError(
      app,
      'output',
      `${output} is inside repository source; use dist/<app> or an external temporary directory.`,
    );
  }
  try {
    return await admitOutput(output, { force });
  } catch (cause) {
    throw artifactError(app, 'output', outputDetail(cause), { cause });
  }
}

/**
 * @param {ReleaseInput} release
 * @param {BuildApplication} app
 */
function normalizeRelease(release, app) {
  const commit = release.commit ?? null;
  const sourceDateEpoch = release.sourceDateEpoch ?? null;
  if (commit !== null && !/^[0-9a-f]{7,64}$/u.test(commit)) {
    throw artifactError(app, 'release', `invalid git commit: ${commit}`);
  }
  if (sourceDateEpoch !== null && (!Number.isSafeInteger(sourceDateEpoch) || sourceDateEpoch < 0)) {
    throw artifactError(
      app,
      'release',
      `SOURCE_DATE_EPOCH must be a non-negative integer: ${String(sourceDateEpoch)}`,
    );
  }
  return { commit, sourceDateEpoch };
}

/**
 * Reduce the engine's output graph to stable artifact facts. Absolute module paths are
 * converted to repository-relative names before they cross the build interface.
 *
 * @param {BuildApplication} app
 * @param {Awaited<ReturnType<typeof viteBuild>>} output
 */
function chunkRelationships(app, output) {
  const builds = Array.isArray(output) ? output : [output];
  const chunks = [];

  for (const build of builds) {
    if (!('output' in build)) {
      throw artifactError(app, 'verify', 'build engine returned a watcher instead of output.');
    }
    for (const item of build.output) {
      if (item.type !== 'chunk') continue;
      chunks.push({
        path: item.fileName,
        entry: item.isEntry,
        dynamicEntry: item.isDynamicEntry,
        facade:
          item.facadeModuleId === null ? null : portableModule(app, item.facadeModuleId),
        imports: [...item.imports].sort((left, right) => left.localeCompare(right)),
        dynamicImports: [...item.dynamicImports].sort((left, right) => left.localeCompare(right)),
        modules: Object.keys(item.modules)
          .map((module) => portableModule(app, module))
          .sort((left, right) => left.localeCompare(right)),
      });
    }
  }

  return chunks.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * @param {BuildApplication} app
 * @param {string} module
 */
function portableModule(app, module) {
  if (module.startsWith('\0')) return module;
  const clean = module.split('?')[0] ?? module;
  const path = relative(REPO, clean);
  if (path === '..' || path.startsWith(`..${sep}`)) {
    throw artifactError(app, 'verify', `generated chunk contains module outside repository: ${module}`);
  }
  return path.split(sep).join('/');
}

/**
 * Run the document stage and admit what it returns, with a document for `/`. ADR-0148.
 *
 * A host answers `/` from `index.html` through its directory index, before any rewrite
 * rule runs. A stage that rendered no home page therefore leaves `/` to a copy of the
 * fallback. ADR-0158.
 *
 * @param {BuildApplication} app
 * @param {DocumentStage} stage
 * @param {ServableArtifact} artifact
 * @returns {Promise<readonly ArtifactDocument[]>}
 */
async function runDocumentStage(app, stage, artifact) {
  /** @type {readonly ArtifactDocument[]} */
  let documents;
  try {
    documents = await stage(artifact);
  } catch (cause) {
    throw artifactError(app, 'documents', cause instanceof Error ? cause.message : String(cause), {
      cause,
    });
  }
  const [first, ...rest] = documents;
  if (
    first?.path !== artifact.fallback.path ||
    !first.fallback ||
    rest.some((document) => document.fallback)
  ) {
    throw artifactError(app, 'documents', 'the document stage must return the fallback first, and only once.');
  }
  if (rest.some((document) => document.route === '/')) return documents;
  const home = { path: documentPath('/'), route: '/', fallback: /** @type {const} */ (false) };
  await copyWithin(artifact.root, home.path, within(artifact.root, artifact.fallback.path));
  return [first, home, ...rest];
}

/**
 * Read every document of `site`, in report order.
 *
 * @param {ArtifactSite} site
 * @returns {Promise<Array<ArtifactDocument & { html: string }>>}
 */
async function readDocuments(site) {
  return Promise.all(
    site.documents.map(async (document) => ({
      ...document,
      html: await readFile(within(site.root, document.path), 'utf8'),
    })),
  );
}

/**
 * Parse a whole HTML document into the tree shape this build walks.
 *
 * @param {string} source
 * @returns {HtmlNode}
 */
function parseHtml(source) {
  return /** @type {HtmlNode} */ (/** @type {unknown} */ (parse(source)));
}

/**
 * @param {ArtifactSite} site
 */
async function inventory(site) {
  const documentPaths = new Set(site.documents.map((document) => document.path));
  return Promise.all(
    (await listFiles(site.root)).map(async (path) => {
      const bytes = await readFile(within(site.root, path));
      return {
        path,
        cache: cacheClass(path, documentPaths),
        bytes: bytes.byteLength,
        gzip: gzipSync(bytes, { level: 9 }).byteLength,
        brotli: brotliCompressSync(bytes).byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    }),
  );
}

/**
 * How long one emitted file may be cached, decided by where it sits and how it is
 * named. Two rules and an allowlist cover it. Anything hash-named under `assets/` is
 * immutable because its URL changes with its bytes. The report's documents, the two
 * small JSON files startup reads and the service worker are revalidated because
 * their URLs never change. Everything else is `unknown`, which `verifyPayload`
 * refuses.
 *
 * `sw.js` is in the second group for the reason it cannot be in the first. A
 * registration names one URL for the lifetime of an origin, so the worker is the one
 * script here whose name may not move with its bytes. ADR-0088.
 *
 * The `i18n/` clause is a Remote's rather than an application's. A shell emits its
 * locale bundles hash-named under `assets/` (ADR-0083), while a Remote's are
 * published under a base that already carries its release, so the file inside its
 * artifact keeps the URL its descriptor declares.
 *
 * @param {string} path
 * @param {ReadonlySet<string>} documentPaths the inventory paths of the report's documents
 * @returns {CacheClass | 'unknown'}
 */
function cacheClass(path, documentPaths) {
  if (path === 'THIRD_PARTY_LICENSES.md') return 'metadata';
  if (/^public\/assets\/(?:[^/]+\/)*[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/u.test(path)) {
    return 'immutable';
  }
  if (
    documentPaths.has(path) ||
    path === 'public/app.manifest.json' ||
    path === 'public/build.json' ||
    path === `public/${WORKER}` ||
    /^public\/i18n\/[a-z0-9-]+\.json$/u.test(path)
  ) {
    return 'revalidate';
  }
  return 'unknown';
}

/**
 * @param {BuildApplication} app
 * @param {Awaited<ReturnType<typeof inventory>>} files
 * @param {ArtifactTemplates} templates
 * @param {ArtifactChunk[]} chunks
 * @param {Record<string, string>} localeFiles what the manifest says answers each bundle URL
 * @param {readonly ArtifactDocument[]} documents
 * @returns {ArtifactFile[]} the same inventory, every cache class now admitted
 */
function verifyPayload(app, files, templates, chunks, localeFiles, documents) {
  // Every `.js` in the artifact is a chunk the engine emitted and the report
  // describes, with one exception this build writes itself. The service worker is a
  // classic script at a fixed URL, in no import map and in no module graph, so the
  // hash-naming and one-file-per-chunk rules below are not true of it and must not
  // be asked of it. It is checked instead by being required output. ADR-0088.
  const javascript = files.filter(
    (file) =>
      file.path.endsWith('.js') && file.path !== `${PUBLIC}/${WORKER}`,
  );
  if (javascript.length < 2) {
    throw artifactError(app, 'verify', 'expected entry and lazy JavaScript chunks.');
  }
  for (const file of javascript) {
    if (!HASHED_JAVASCRIPT.test(file.path)) {
      throw artifactError(app, 'verify', `JavaScript chunk is not hash-named: ${file.path}`);
    }
  }
  if (files.some((file) => file.path.endsWith('.map'))) {
    throw artifactError(app, 'verify', 'public source map emitted.');
  }
  if (!files.some((file) => file.path === 'THIRD_PARTY_LICENSES.md')) {
    throw artifactError(app, 'verify', 'THIRD_PARTY_LICENSES.md was not emitted.');
  }
  const javascriptPaths = new Set(
    javascript.map((file) => file.path.replace(/^public\//u, '')),
  );
  if (chunks.length !== javascript.length) {
    throw artifactError(
      app,
      'verify',
      `build graph has ${String(chunks.length)} chunks for ${String(javascript.length)} JavaScript files.`,
    );
  }
  for (const chunk of chunks) {
    if (!javascriptPaths.has(chunk.path)) {
      throw artifactError(app, 'verify', `build graph names missing chunk: ${chunk.path}`);
    }
    for (const imported of [...chunk.imports, ...chunk.dynamicImports]) {
      if (!javascriptPaths.has(imported)) {
        throw artifactError(app, 'verify', `${chunk.path} imports unreported chunk ${imported}.`);
      }
    }
    const forbiddenModules = chunk.modules.filter((module) => forbiddenSourceModule(app, module));
    if (forbiddenModules.length > 0) {
      throw artifactError(
        app,
        'verify',
        `${chunk.path} includes forbidden production module ${forbiddenModules.join(', ')}.`,
      );
    }
  }
  const fileByPath = new Map(files.map((file) => [file.path, file]));
  if (templates.bundle !== null) {
    if (!/assets\/templates-[0-9a-f]{16}\.json$/u.test(templates.bundle)) {
      throw artifactError(app, 'verify', `template bundle is not hash-named: ${templates.bundle}`);
    }
    verifyHexHash(
      app,
      fileByPath,
      `${PUBLIC}/${templates.bundle}`,
      /templates-([0-9a-f]{16})\.json$/u,
    );
  }
  for (const template of templates.files) {
    if (!/^assets\/templates\/[a-z0-9-]+-[0-9a-f]{16}\.html$/u.test(template)) {
      throw artifactError(app, 'verify', `template is not hash-named: ${template}`);
    }
    verifyHexHash(app, fileByPath, `${PUBLIC}/${template}`, /-([0-9a-f]{16})\.html$/u);
  }
  // A mapping is a promise the runtime keeps, because it fetches what this says and
  // nothing else. A URL here that names no file, or names one whose bytes moved out
  // from under its hash, is a locale that silently loads empty behind a year-long
  // cache.
  for (const [declared, emitted] of Object.entries(localeFiles)) {
    if (!/^\/assets\/(?:[^/]+\/)*[^/]+-[0-9a-f]{16}\.[a-z0-9]+$/u.test(emitted)) {
      throw artifactError(app, 'verify', `locale bundle is not hash-named: ${emitted}`);
    }
    const path = `${PUBLIC}${emitted}`;
    if (!fileByPath.has(path)) {
      throw artifactError(app, 'verify', `manifest maps ${declared} to missing file ${emitted}.`);
    }
    verifyHexHash(app, fileByPath, path, /-([0-9a-f]{16})\.[a-z0-9]+$/u);
  }

  const unknown = files.filter((file) => file.cache === 'unknown').map((file) => file.path);
  if (unknown.length > 0) {
    throw artifactError(app, 'verify', `output is outside the artifact allowlist: ${unknown.join(', ')}`);
  }
  const forbiddenFiles = files
    .map((file) => file.path)
    .filter((path) =>
      /(?:^|\/)(?:test|server|data|import|\.private)(?:\/|$)|\.(?:db|sqlite|map)$/u.test(path),
    );
  if (forbiddenFiles.length > 0) {
    throw artifactError(app, 'verify', `output contains forbidden path: ${forbiddenFiles.join(', ')}`);
  }
  const required = [
    'THIRD_PARTY_LICENSES.md',
    ...documents.map((document) => document.path),
    `${PUBLIC}/app.manifest.json`,
    `${PUBLIC}/build.json`,
    `${PUBLIC}/${WORKER}`,
  ];
  for (const path of required) {
    if (!fileByPath.has(path)) throw artifactError(app, 'verify', `required output is missing: ${path}`);
  }
  return /** @type {ArtifactFile[]} */ (files);
}

/** @param {BuildApplication} app @param {string} module */
function forbiddenSourceModule(app, module) {
  if (/(?:^|\/)(?:test|\.private)(?:\/|$)/u.test(module)) return true;
  return ['server', 'data', 'import'].some(
    (directory) =>
      module === `${app.name}/${directory}` || module.startsWith(`${app.name}/${directory}/`),
  );
}

/**
 * The digest an immutable file is named after. Sixteen hex characters of SHA-256 of
 * the exact bytes emitted, which is what `verifyHexHash` reads back off the inventory
 * to prove a name and its contents did not drift apart.
 *
 * @param {string} source
 */
function contentHash(source) {
  return createHash('sha256').update(source, 'utf8').digest('hex').slice(0, 16);
}

/**
 * The same URL with the digest in its final path segment, so `/i18n/en.json` and a
 * hash give `/i18n/en-<hash>.json`. The directory structure is kept, so a name is
 * unique for the reason the URL it came from was.
 *
 * @param {string} url
 * @param {string} hash
 */
function hashedName(url, hash) {
  const slash = url.lastIndexOf('/');
  const dot = url.lastIndexOf('.');
  return dot > slash + 1
    ? `${url.slice(0, dot)}-${hash}${url.slice(dot)}`
    : `${url}-${hash}`;
}

/**
 * @param {BuildApplication} app
 * @param {Map<string, Awaited<ReturnType<typeof inventory>>[number]>} files
 * @param {string} path
 * @param {RegExp} pattern
 */
function verifyHexHash(app, files, path, pattern) {
  const file = files.get(path);
  const named = pattern.exec(path)?.[1];
  if (file === undefined || named === undefined || !file.sha256.startsWith(named)) {
    throw artifactError(app, 'verify', `content hash does not match emitted bytes: ${path}`);
  }
}

/**
 * Rename verified output into place. Existing output moves aside until publication
 * succeeds, so build failure cannot erase its last valid artifact.
 *
 * @param {string} stage
 * @param {string} output
 * @param {BuildApplication} app
 * @param {boolean} force
 */
async function publish(stage, output, app, force) {
  try {
    await replaceOutput(stage, output, { force });
  } catch (cause) {
    throw artifactError(app, 'publish', outputDetail(cause), { cause });
  }
}

/** @param {unknown} cause */
function outputDetail(cause) {
  return (cause instanceof Error ? cause.message : String(cause)).replace(/^output: /u, '');
}

/** @param {string} path */
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {BuildApplication} app
 * @param {string} phase
 * @param {string} detail
 * @param {ErrorOptions} [options]
 */
function artifactError(app, phase, detail, options) {
  return new Error(`artifact:${app.name}:${phase}: ${detail}`, options);
}

/**
 * The `srl check` subjects a build runs before it writes anything.
 *
 * A finding in the project model or in a template ships a page that renders wrong, and
 * the bundler would not notice either. Types, the import map and messages stay with
 * `srl check`, which a repository runs before it builds.
 */
const BUILD_CHECKS = /** @type {const} */ (['project', 'templates']);

/**
 * Refuse the build when a build check finds an error, naming every error.
 *
 * @param {BuildApplication} app
 * @param {import('../project-model/types.js').ProjectModel} model
 */
async function refuseFindings(app, model) {
  const found = errors(
    await checkProject({
      subjects: BUILD_CHECKS,
      apps: [app],
      readModel: () => Promise.resolve(model),
    }),
  );
  if (found.length > 0) throw artifactError(app, 'check', formatText(found).err.trim());
}

/** @param {BuildApplication} app @returns {Promise<ReleaseInput>} */
async function releaseFromEnvironment(app) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: REPO }));
  } catch (cause) {
    throw artifactError(
      app,
      'release',
      'no Git commit identifies these source bytes. Initialize the repository and commit ' +
        'the application before building.',
      { cause },
    );
  }
  const rawEpoch = process.env.SOURCE_DATE_EPOCH;
  if (rawEpoch !== undefined && !/^\d+$/u.test(rawEpoch)) {
    throw new Error(`SOURCE_DATE_EPOCH must be a non-negative integer: ${rawEpoch}`);
  }
  return {
    commit: stdout.trim(),
    sourceDateEpoch: rawEpoch === undefined ? null : Number(rawEpoch),
  };
}

/** What the command says when a flag that takes a value has none. */
const VALUE_USAGE = {
  app: 'usage: --app <name>',
  out: 'usage: npm run build -- --app <app> [--remote <name>] [--out <directory>]',
  remote: 'usage: npm run build -- --app <app> --remote <name> [--out <directory>]',
  templates: 'usage: --templates split|split-lazy|bundle',
  worker: 'usage: --worker cache|retire',
  base: 'usage: --base /remotes/<name>/<version>/',
  prerender: 'usage: --prerender <route>, once per route',
  proxy: 'usage: --proxy <prefix>=<origin>, once per prefix',
  concurrency: 'usage: --concurrency <n>, from 1 to 99',
  renderer: 'usage: --renderer chrome|node',
  'remote-report': `usage: --remote-report <${REPORT}>`,
  'compose-from':
    'usage: npm run build -- --app <app> --compose-from <shell-artifact> --out <directory> --remote-report <release.json> ...',
};

/**
 * The command line's flags. An unknown flag, a stray argument or a missing value throws.
 *
 * `parseArgs` has its own words for a missing value, so the tokens are read first and
 * each flag answers with its usage. A next argument that starts with `-` is a flag.
 *
 * @param {string[]} args
 */
function readFlags(args) {
  const options = /** @satisfies {import('node:util').ParseArgsOptionsConfig} */ ({
    app: { type: 'string' },
    out: { type: 'string' },
    force: { type: 'boolean', default: false },
    remote: { type: 'string' },
    templates: { type: 'string' },
    worker: { type: 'string' },
    base: { type: 'string' },
    prerender: { type: 'string', multiple: true, default: [] },
    pages: { type: 'boolean', default: false },
    proxy: { type: 'string', multiple: true, default: [] },
    concurrency: { type: 'string' },
    renderer: { type: 'string' },
    'remote-report': { type: 'string', multiple: true, default: [] },
    'compose-from': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  });
  for (const token of parseArgs({ args, options, strict: false, tokens: true }).tokens) {
    if (token.kind !== 'option' || !Object.hasOwn(VALUE_USAGE, token.name)) continue;
    const { value = '', inlineValue } = token;
    if (value === '' || (inlineValue !== true && value.startsWith('-'))) {
      throw new Error(VALUE_USAGE[/** @type {keyof typeof VALUE_USAGE} */ (token.name)]);
    }
  }
  return parseArgs({ args, options }).values;
}

/* Guarded CLI adapter. Shell and Remote builds cross separate interfaces. */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const flags = readFlags(process.argv.slice(2));
    if (flags.help) {
      process.stdout.write(`usage: srl ${BUILD_HELP}\n`);
      process.exit(0);
    }
    const { out: output, remote: remoteName, base, force, prerender, pages, proxy: proxies } = flags;
    const prerenders = prerender.length > 0 || pages;
    const { templates: delivery, worker, 'compose-from': composeFrom } = flags;
    const app = await selectedApp(flags.app);
    const release = await releaseFromEnvironment(app);
    if (proxies.length > 0 && !prerenders) {
      throw new Error("--proxy forwards a prerender's reads, so it needs --prerender or --pages.");
    }
    const upstreams = proxies.map(parseUpstream);
    const concurrency = parseConcurrency(flags.concurrency);
    const renderer = parseRenderer(flags.renderer);
    const remoteReports = [];
    for (const path of flags['remote-report']) {
      const source = resolve(path);
      const report = parseReport(await readFile(source), source);
      if (!isRemoteReport(report)) {
        throw new Error(`--remote-report expects a Remote's report, not a shell's: ${source}`);
      }
      remoteReports.push({ ...report, root: dirname(source) });
    }
    if (composeFrom !== undefined && output === undefined) {
      throw new Error(VALUE_USAGE['compose-from']);
    }
    if (composeFrom !== undefined && remoteName !== undefined) {
      throw new Error('--compose-from cannot be combined with --remote.');
    }
    if (prerenders && (composeFrom !== undefined || remoteName !== undefined)) {
      const flag = pages ? '--pages' : '--prerender';
      throw new Error(`${flag} belongs to a shell build, so it cannot be combined with --remote or --compose-from.`);
    }
    const report =
      composeFrom !== undefined
        ? await composeArtifact({
            app,
            artifactRoot: composeFrom,
            outDir: String(output),
            force,
            remotes: remoteReports,
          })
        : remoteName === undefined
        ? await buildArtifact({
            app,
            outDir: output,
            force,
            release,
            remotes: remoteReports,
            templates: /** @type {TemplateDelivery | undefined} */ (delivery),
            worker: /** @type {WorkerMode | undefined} */ (worker),
            documents:
              !prerenders
                ? fallbackStage
                : prerenderStage(prerender, {
                    pages,
                    upstreams,
                    ...(concurrency === undefined ? {} : { concurrency }),
                    ...(renderer === undefined ? {} : { renderer }),
                  }),
          })
        : await buildRemoteArtifact({
            app,
            name: remoteName,
            outDir: output,
            force,
            base,
            release,
            templates: /** @type {TemplateDelivery | undefined} */ (delivery),
          });
    const totals = report.totals;
    console.log(
      `${app.name}${remoteName === undefined ? '' : `/${remoteName}`}: ` +
        `${String(totals.files)} payload files, ${String(totals.bytes)} B raw, ` +
        `${String(totals.gzip)} B gzip, ${String(totals.brotli)} B Brotli -> ${report.root}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
