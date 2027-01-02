/**
 * Print the pages an application has. ADR-0167.
 *
 *   srl pages --artifact dist/web --proxy /api/=http://127.0.0.1:8001 --json
 *
 * It asks a finished build, as `srl build --pages` and `srl prerender --pages` do, and
 * writes nothing. An application writes its own sitemap from the answer, because only it
 * knows its public origin and when each page last changed.
 *
 * A list that fails prints no page at all, so nobody takes a part of the list for the whole.
 *
 * Nothing is drawn, so it asks in Node unless told otherwise.
 */

import { resolve } from 'node:path';

import { commandLine } from '../commands/index.mjs';
import { fallbackDocument, isRemoteReport, readReport } from './artifact-report.mjs';
import { wholeLists } from './page-list.mjs';
import { documentRenderer } from './prerender.mjs';

/** @import { ListedPage } from './page-list.mjs' */
/** @import { PrerenderOptions } from './prerender.mjs' */

/**
 * Every page the application in `artifactRoot` lists, each one once, with the pattern of the
 * route that listed it first.
 *
 * @param {{ artifactRoot: string } & Pick<PrerenderOptions, 'upstreams' | 'renderer' | 'timeout'>} options
 * @returns {Promise<Array<ListedPage & { pattern: string }>>}
 */
export async function listPages({ artifactRoot, renderer = 'node', ...options }) {
  const root = resolve(artifactRoot);
  const { report } = await readReport(root);
  if (isRemoteReport(report)) throw new Error(`pages: ${root} is a Remote's artifact, which has no pages.`);
  const asked = documentRenderer({ ...report, root, fallback: fallbackDocument(report) }, { ...options, renderer });
  try {
    /** @type {Map<string, ListedPage & { pattern: string }>} */
    const pages = new Map();
    for (const { pattern, pages: listed } of wholeLists((await asked.list()).lists)) {
      for (const page of listed) if (!pages.has(page.route)) pages.set(page.route, { ...page, pattern });
    }
    return [...pages.values()];
  } finally {
    await asked.close();
  }
}

/* Guarded CLI adapter. */
const line = commandLine(import.meta, 'pages');
if (line !== null) {
  try {
    const { artifact, proxy, renderer } = line;
    const pages = await listPages({ artifactRoot: artifact, upstreams: proxy, renderer });
    if (line.json) console.log(JSON.stringify(pages));
    else for (const { route } of pages) console.log(route);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
