/**
 * Turn an application's index.html into its production form, on stdout. ADR-0080.
 *
 *   node cli/delivery/production-html.mjs application > staged/index.html
 *
 * A development index.html loads Tailwind as a browser script and keeps the `<link>` to the
 * compiled app.css commented out. This swaps the two. Either one missing exits non-zero,
 * because a page without a stylesheet still answers HTTP 200.
 *
 * The import map is not touched. Its exact text is hashed into the deployed CSP.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { commandLine } from '../commands/index.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** @param {string} app */
function productionHtml(app) {
  let html = readFileSync(join(REPO, app, 'index.html'), 'utf8');

  /**
   * Replace once, and fail if the pattern did not match.
   *
   * @param {RegExp} pattern
   * @param {string} replacement
   * @param {string} what What the caller was trying to do, for the error.
   */
  function edit(pattern, replacement, what) {
    const next = html.replace(pattern, replacement);
    if (next === html) {
      process.stderr.write(
        `production-html: could not ${what} in ${app}/index.html.\n` +
          `    The tag this rewrites has moved or changed shape. Serving the file unedited\n` +
          `    would deploy either the browser JIT or no stylesheet at all, so this stops.\n`,
      );
      process.exit(1);
    }
    html = next;
  }

  // 1. Drop the Tailwind browser JIT. Written across several lines in every
  //    application, hence [\s\S] rather than `.`, and anchored on the src so a
  //    different vendored script on either side of it is left alone.
  edit(
    /^[ \t]*<script\s+src="\/lib\/vendor\/tailwind-browser\.js"[\s\S]*?<\/script>\n/mu,
    '',
    'remove the Tailwind browser script',
  );

  // 2. Link the compiled stylesheet, by uncommenting the line that is already
  //    there. `npm run css` writes it, and has to run before this transform.
  edit(
    /<!--\s*(<link rel="stylesheet" href="\/app\.css"\s*\/>)\s*-->/u,
    '$1',
    'uncomment the app.css stylesheet link',
  );

  /*
   * The <style type="text/tailwindcss"> block is left in place on purpose.
   *
   * Without the JIT loaded no parser claims that type, so the browser ignores it whole
   * and it is inert rather than wrong. Its content is duplicated in src/app.css
   * and therefore already inside the compiled app.css, so removing it would save a
   * couple of kilobytes on the wire and cost a third regex over a hand-edited file.
   * Not a trade worth making for bytes that gzip to nearly nothing.
   */

  return html;
}

const line = commandLine(import.meta, {
  summary: "Print an application's `index.html` in its production form.",
  arguments: { app: { help: 'The application, which is a directory at the project root.' } },
});
if (line !== null) process.stdout.write(productionHtml(line.app));
