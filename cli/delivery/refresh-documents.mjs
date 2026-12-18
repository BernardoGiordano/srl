/**
 * Render routes of a finished build again, into the directory a server answers from.
 * ADR-0151.
 *
 *   srl prerender --artifact dist/web --out /srv/site --route /blog \
 *     --proxy /api/=http://127.0.0.1:8001
 *
 * A build's prerendered documents are as old as the build. A backend that edits what a
 * page shows runs this for the routes an edit touched, and the next visitor gets the new
 * document without a deploy.
 *
 * The artifact is read and never written, because its report records the hash of every
 * file and a release is named by that report. The documents go to the served directory,
 * which must hold the same build. A document carries the import map of its own build, so
 * one written beside another build's files would pin modules that aren't there.
 *
 * Every route renders before any document is written, so a route that fails changes
 * nothing.
 */

import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parseUpstream } from '../origin/forwarding.mjs';
import { PUBLIC, fallbackDocument, isRemoteReport, publicUrl, readReport } from './artifact-report.mjs';
import { replaceWithin, within } from './output-tree.mjs';
import { renderDocuments } from './prerender.mjs';

/** @import { PrerenderOptions } from './prerender.mjs' */

/**
 * @typedef {{ route: string, file: string }} RefreshedDocument
 */

/**
 * Render `routes` from the artifact at `artifactRoot` and put each document under
 * `servedDir`, where the report's documents already sit.
 *
 * @param {{ artifactRoot: string, servedDir: string, routes: readonly string[] } & PrerenderOptions} options
 * @returns {Promise<RefreshedDocument[]>}
 */
export async function refreshDocuments({ artifactRoot, servedDir, routes, ...options }) {
  const root = resolve(artifactRoot);
  const served = resolve(servedDir);
  const { report } = await readReport(root);
  if (isRemoteReport(report)) {
    throw new Error(`prerender: ${root} is a Remote's artifact, which has no documents.`);
  }
  if ((await realpath(served)) === (await realpath(join(root, PUBLIC)))) {
    throw new Error(
      `prerender: ${served} is the artifact's own ${PUBLIC}/, whose report records the hash of ` +
        'every document. Serve a copy and name that.',
    );
  }

  const fallback = fallbackDocument(report);
  const recorded = report.files.find((file) => file.path === fallback.path)?.sha256;
  const bytes = await readFile(within(root, fallback.path));
  if (createHash('sha256').update(bytes).digest('hex') !== recorded) {
    throw new Error(`prerender: ${fallback.path} in ${root} differs from the hash its report records.`);
  }
  const servedFallback = within(served, publicUrl(fallback.path).slice(1));
  const requireSameBuild = async () => {
    if (!(await readFile(servedFallback)).equals(bytes)) {
      throw new Error(
        `prerender: ${served} serves another build than ${root}, so a document from this one ` +
          'would name files that are not there.',
      );
    }
  };

  await requireSameBuild();
  const documents = await renderDocuments(
    routes,
    { root, fallback, csp: report.security.csp, documents: report.documents },
    options,
  );
  // A deploy can land while Chrome renders.
  await requireSameBuild();

  /** @type {RefreshedDocument[]} */
  const refreshed = [];
  for (const { route, path, html } of documents) {
    const file = publicUrl(path).slice(1);
    await replaceWithin(served, file, html);
    refreshed.push({ route, file: join(served, file) });
  }
  return refreshed;
}

const USAGE =
  'usage: srl prerender --artifact <dir> --out <served directory> --route <route>... ' +
  '[--proxy <prefix>=<origin>]...';

/* Guarded CLI adapter. */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const { values } = parseArgs({
      options: {
        artifact: { type: 'string' },
        out: { type: 'string' },
        route: { type: 'string', multiple: true, default: [] },
        proxy: { type: 'string', multiple: true, default: [] },
      },
    });
    if (values.artifact === undefined || values.out === undefined || values.route.length === 0) {
      throw new Error(USAGE);
    }
    const refreshed = await refreshDocuments({
      artifactRoot: values.artifact,
      servedDir: values.out,
      routes: values.route,
      upstreams: values.proxy.map(parseUpstream),
    });
    for (const { route, file } of refreshed) console.log(`${route} -> ${file}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
