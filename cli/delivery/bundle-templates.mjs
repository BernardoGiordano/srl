/**
 * Collapse every `.html` template one application can reach into one templates.json.
 *
 *   node cli/delivery/bundle-templates.mjs --app example
 *
 * For a deployment with no build step. It turns one request per template into one request,
 * and compiles and minifies nothing, so an application without the file behaves the same.
 * `srl build --templates bundle` makes this trade for a built artifact. ADR-0081.
 *
 * Set `"templateBundle": "/templates.json"` in the application's app.manifest.json, and pin
 * the file in its import map with the digest this prints. Admission refuses a bundle the page
 * doesn't pin, because a bundle can replace any template. ADR-0129.
 *
 * The keys are the URLs the browser will ask for, so each application has its own.
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { commandLine } from '../commands/index.mjs';
import { selectedApp } from '../layout.mjs';
import { readProject, shippedTemplates } from '../project-model/index.mjs';

/**
 * Which templates an application ships is a project fact, not a directory listing:
 * cli/project-model/ owns the rule and the verifier's staleness check reads the same
 * list.
 *
 * Keys are the URLs `new URL('./x.html', import.meta.url)` resolves to once served, which
 * is what seedTemplates resolves against document.baseURI to match. The model builds them
 * with the same mount table the dev server and the deployment use, so a shared
 * component's template is keyed /components/… and not by its path on disk.
 *
 * @param {{ name: string, dir: string }} app
 */
async function writeBundle(app) {
  const model = await readProject(app);

  /** @type {Record<string, string>} */
  const bundle = {};
  let bytes = 0;

  for (const template of shippedTemplates(model)) {
    const url = String(template.url);
    const contents = await readFile(template.path, 'utf8');
    bundle[url] = contents;
    bytes += Buffer.byteLength(contents);
    console.log(
      '  %s %s bytes%s',
      url.padEnd(52),
      String(Buffer.byteLength(contents)).padStart(6),
      template.claimedBy === null ? '  (claimed by no definition)' : '',
    );
  }

  const count = Object.keys(bundle).length;
  if (count === 0) {
    console.error('No .html templates found for %s.', app.name);
    process.exit(1);
  }

  const source = `${JSON.stringify(bundle)}\n`;
  await writeFile(join(app.dir, 'templates.json'), source);
  const pin = `sha384-${createHash('sha384').update(source).digest('base64')}`;
  console.log(
    '\n  %d template(s), %d bytes of markup -> %s/templates.json\n' +
      '  Set "templateBundle": "/templates.json" in %s/app.manifest.json to use it, and pin\n' +
      '  it in the integrity block of %s/index.html\'s import map:\n\n' +
      '    "/templates.json": "%s"',
    count,
    bytes,
    app.name,
    app.name,
    app.name,
    pin,
  );
}

const line = commandLine(import.meta, 'templates');
if (line !== null) await writeBundle(await selectedApp(line.app));
