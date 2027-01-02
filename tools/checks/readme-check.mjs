/**
 * The generated blocks of the documentation, checked against what they are generated from.
 *
 *   node tools/checks/readme-check.mjs            fail if a generated section drifted
 *   node tools/checks/readme-check.mjs --write    rewrite the generated sections
 *   node tools/checks/readme-check.mjs --file X   operate on X, a copy of one page
 *
 * Six pages carry generated blocks. Five are in docs/reference/.
 *
 *   project-index.md     tags, modules, templates and `uses`, from the project model
 *   components.md        each published element's inputs, events and projection names
 *   template-dialect.md  the template dialect, from source/lib/core/template/
 *   diagnostic-codes.md  every `srl check` code, from cli/diagnostics/catalog.mjs
 *   commands.md          every command of `srl` and its flags, from cli/commands/table.mjs
 *   cli/README.md        what the CLI depends on, from cli/package.json
 *
 * One file is generated whole. `app.manifest.schema.json` comes from the manifest
 * admission policy, through `manifest-schema.mjs`.
 *
 * Restating those facts by hand is how a manual starts lying, because an element renamed
 * in one commit stays right in the source and wrong in the document nobody re-read. Every
 * fact in a generated block comes from the module the runtime or the toolchain reads, so
 * the document cannot hold a second opinion. These pages ship inside both packages, so a
 * drifted table would mislead a consumer at the installed version.
 *
 * `--file` picks the generator by the file name, so a copy of a page elsewhere is checked
 * as that page.
 *
 * Prose stays hand-written. Only the blocks between the markers are owned here.
 *
 *   <!-- generated:elements -->  … <!-- /generated:elements -->
 *
 * The marker grammar, and what it refuses, belong to `generated.mjs`. This file owns the
 * tables rather than the mechanics of a page that carries them.
 *
 * No network and no npm install. It reads source and writes one file.
 */

import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { commandLine } from '../../cli/commands/index.mjs';
import { COMMANDS } from '../../cli/commands/table.mjs';
import { catalogEntries } from '../../cli/diagnostics/catalog.mjs';
import { error, info, outputFormat, report } from '../../cli/diagnostics/index.mjs';
import { apps, readText, repoPath, REPO } from '../../cli/layout.mjs';
import { readProject } from '../../cli/project-model/index.mjs';
import { MANIFEST_SCHEMA_FILE } from '../../cli/package/interface.mjs';
import { commandSections } from './command-reference.mjs';
import { dialectSections } from './dialect-reference.mjs';
import { rewriteGenerated, table } from './generated.mjs';
import { manifestSchemaText } from './manifest-schema.mjs';

/** @import { Diagnostic } from '../../cli/diagnostics/types.js' */

/** @import { ProjectModel } from '../../cli/project-model/types.js' */


/**
 * Element records the collection and the library publish, without test source.
 *
 * A fixture element defined inside a suite is part of what the page defines, because
 * the checker needs it, and is not part of anybody's interface, so it is documented
 * nowhere.
 *
 * @param {ProjectModel} model
 */
function publishedElements(model) {
  return [...model.elements.values()]
    .filter((record) => {
      const path = repoPath(record.module);
      return path.startsWith('source/') && !path.includes('/test/');
    })
    .sort((left, right) => left.tag.localeCompare(right.tag));
}

/** @param {string | null} path */
function code(path) {
  return path === null ? '—' : `\`${path}\``;
}

/**
 * The project index blocks, keyed by the name in its marker.
 *
 * @returns {Promise<Map<string, string>>}
 */
async function projectSections() {
  const discovered = await apps();

  /** @type {ProjectModel[]} */
  const models = [];
  for (const app of discovered) models.push(await readProject(app));

  const documented = models;

  // Elements under source/ are identical in every application, because the library and
  // the collection are one copy on one origin. The first model answers for all of
  // them.
  const reference = models[0];
  if (reference === undefined) throw new Error('No application found to read.');

  const elements = table(
    ['Tag', 'Class', 'Module', 'Template', 'Uses', 'Public inputs', 'Internal state', 'Observed attributes', 'Events', 'Projection'],
    publishedElements(reference).map((record) => [
      `\`${record.tag}\``,
      `\`${record.className}\``,
      code(repoPath(record.module)),
      code(record.template === null ? null : repoPath(record.template)),
      record.uses.length === 0 ? '—' : record.uses.map((use) => `\`${use.tag ?? use.className}\``).join(', '),
      record.surfaceKnown ? String(record.properties.length) : `${String(record.properties.length)}+`,
      record.surfaceKnown ? String(record.state.length) : `${String(record.state.length)}+`,
      // Not the same count, because a property may declare `attribute: false` and an
      // element that is configuration rather than a component declares attributes and
      // no properties.
      record.observedAttributes === null ? '?' : String(record.observedAttributes.length),
      record.eventsKnown ? String(record.events.length) : `${String(record.events.length)}+`,
      record.slots === null ? '?' : String(record.slots.length),
    ]),
  );

  const globals = table(
    ['Name', 'Module'],
    [...reference.globals.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, global]) => [`\`${name}\``, code(repoPath(global.module))]),
  );

  const applications = table(
    ['Application', 'Entry module', 'Library specifiers it declares', 'Templates it owns', 'Elements it declares'],
    documented.map((model) => {
      const root = `${repoPath(model.app.dir)}/`;
      const owned = [...model.templates.values()].filter((template) => repoPath(template.path).startsWith(root));
      const declared = [...model.elements.values()].filter((record) => repoPath(record.module).startsWith(root));
      return [
        `\`${model.app.name}\``,
        code(model.entry === null ? null : repoPath(model.entry)),
        Object.keys(model.prefixes)
          .sort()
          .map((prefix) => `\`${prefix}\``)
          .join(' '),
        String(owned.length),
        String(declared.length),
      ];
    }),
  );

  return new Map([
    ['elements', elements],
    ['globals', globals],
    ['applications', applications],
  ]);
}

/**
 * One section per published element, naming what a template can bind, listen to and
 * project. The project index counts these, and this page lists them. ADR-0127.
 *
 * @returns {Promise<Map<string, string>>}
 */
async function componentSections() {
  const [app] = await apps();
  if (app === undefined) throw new Error('No application found to read.');
  const model = await readProject(app);

  /** @param {readonly string[]} names */
  const quoted = (names) => names.map((name) => `\`${name}\``);
  /** @param {readonly string[]} cells @param {boolean} [known] */
  const list = (cells, known = true) =>
    `${cells.length === 0 ? 'none' : cells.join(', ')}${known ? '' : ', and more not readable statically'}`;

  const sections = publishedElements(model).map((record) => {
    const inputs = record.propertyDeclarations
      .filter((property) => property.kind === 'input')
      .map((property) =>
        typeof property.attribute === 'string' && property.attribute !== property.name.toLowerCase()
          ? `\`${property.name}\` (\`${property.attribute}\`)`
          : `\`${property.name}\``,
      );
    const projection =
      record.slots === null
        ? 'not readable statically'
        : record.slots.length === 0
          ? 'none'
          : record.slots.map((name) => (name === '' ? 'default' : `\`${name}\``)).join(', ');
    return [
      `### \`<${record.tag}>\``,
      '',
      `\`${record.className}\`, defined in ${code(repoPath(record.module))}.`,
      '',
      table(
        ['Surface', 'Names'],
        [
          ['Inputs', list(inputs, record.surfaceKnown)],
          ['Observed attributes', record.observedAttributes === null ? 'not readable statically' : list(quoted(record.observedAttributes))],
          ['Events', list(quoted(record.events.map((event) => event.name)), record.eventsKnown)],
          ['Projection', projection],
          ['Uses', list(quoted(record.uses.map((use) => use.tag ?? use.className)))],
        ],
      ),
    ].join('\n');
  });

  return new Map([['components', sections.join('\n\n')]]);
}

/**
 * The diagnostic code table, in catalogue order.
 *
 * @returns {Map<string, string>}
 */
function codeSections() {
  const rows = catalogEntries().map(([code, summary]) => [`\`${code}\``, summary]);
  return new Map([['codes', table(['Code', 'Meaning'], rows)]]);
}

/** A dependency's own name, where its package name differs. @type {Readonly<Record<string, string>>} */
const SPELLED = { typescript: 'TypeScript', vite: 'Vite' };

/**
 * What the CLI depends on, at the versions its manifest pins.
 *
 * @returns {Promise<Map<string, string>>}
 */
async function dependencySections() {
  const { dependencies } = /** @type {{ dependencies: Record<string, string> }} */ (
    JSON.parse(await readText(join(REPO, 'cli', 'package.json')))
  );
  const pins = Object.entries(dependencies).map(([name, version]) => `${SPELLED[name] ?? name} ${version}`);
  const listed = new Intl.ListFormat('en', { type: 'conjunction' }).format(pins);
  return new Map([['dependencies', `The CLI depends on ${listed}.`]]);
}

/**
 * Every page with generated blocks, and what generates them.
 *
 * @type {ReadonlyArray<{ page: string, sections: () => Promise<Map<string, string>> | Map<string, string> }>}
 */
const PAGES = [
  { page: 'docs/reference/project-index.md', sections: projectSections },
  { page: 'docs/reference/components.md', sections: componentSections },
  { page: 'docs/reference/template-dialect.md', sections: dialectSections },
  { page: 'docs/reference/diagnostic-codes.md', sections: codeSections },
  { page: 'docs/reference/commands.md', sections: commandSections },
  { page: 'cli/README.md', sections: dependencySections },
];

/**
 * Every file generated whole, and what generates it.
 *
 * @type {ReadonlyArray<{ file: string, text: () => string }>}
 */
const FILES = [{ file: MANIFEST_SCHEMA_FILE, text: manifestSchemaText }];

/**
 * Hold one whole file against its generator.
 *
 * @param {string} file
 * @param {() => string} text
 * @param {boolean} write
 * @returns {Promise<Diagnostic[]>}
 */
async function checkFile(file, text, write) {
  const expected = text();
  const actual = await readText(file).catch(() => null);
  if (actual === expected) return [info('docs/current', 'generated file is current', { file })];
  if (write) {
    await writeFile(file, expected, 'utf8');
    return [info('docs/rewritten', 'rewrote the file', { file })];
  }
  return [
    error(
      'docs/generated-drift',
      'no longer matches what generates it.\n    Run `npm run docs:write` and commit the result.',
      { file },
    ),
  ];
}

/**
 * Hold one page against its generator.
 *
 * @param {string} file
 * @param {() => Promise<Map<string, string>> | Map<string, string>} sections
 * @param {boolean} write
 * @returns {Promise<{ diagnostics: Diagnostic[], drifted: string[], text: string | null }>}
 */
async function checkPage(file, sections, write) {
  const text = await readText(file);
  // The absolute path, spelled by cli/diagnostics rather than here. A page inside the
  // repository is reported relative to it and one outside keeps its full path, which is
  // one rule for every check rather than a `show()` helper per tool.
  const { out, drifted, diagnostics } = rewriteGenerated(text, await sections(), {
    file,
    write,
    command: 'npm run docs:write',
  });
  if (write && out !== null && out !== text) await writeFile(file, out, 'utf8');
  return { diagnostics, drifted, text: out };
}

/**
 * Check every generated page, or the one page `file` is a copy of.
 *
 * `text` is the rewritten page when one file was checked, and null otherwise.
 *
 * @param {{ file?: string, write?: boolean }} [options]
 * @returns {Promise<{ diagnostics: Diagnostic[], drifted: string[], text: string | null }>}
 */
export async function checkReadme(options = {}) {
  const write = options.write === true;

  if (options.file !== undefined) {
    const name = basename(options.file);
    const owner = PAGES.find(({ page }) => basename(page) === name);
    if (owner === undefined) {
      return {
        diagnostics: [
          error(
            'docs/unknown-page',
            `no generator owns a page named ${name}. The pages are ${PAGES.map(({ page }) => basename(page)).join(', ')}.`,
            { file: options.file },
          ),
        ],
        drifted: [],
        text: null,
      };
    }
    return checkPage(options.file, owner.sections, write);
  }

  /** @type {Diagnostic[]} */
  const diagnostics = [];
  /** @type {string[]} */
  const drifted = [];
  for (const { page, sections } of PAGES) {
    const checked = await checkPage(join(REPO, page), sections, write);
    diagnostics.push(...checked.diagnostics);
    drifted.push(...checked.drifted);
  }
  for (const { file, text } of FILES) {
    const checked = await checkFile(file, text, write);
    diagnostics.push(...checked);
    if (checked.some((diagnostic) => diagnostic.code !== 'docs/current')) drifted.push(file);
  }
  return { diagnostics, drifted, text: null };
}

const line = commandLine(import.meta, {
  summary: 'Compare the generated reference pages with what generates them.',
  flags: {
    write: { type: 'switch', help: 'Rewrite the generated sections that drifted.' },
    file: { type: 'text', value: '<path>', help: 'Check this copy of one page, which its file name picks.' },
    json: COMMANDS.check.flags.json,
  },
});
if (line !== null) {
  const { file, write } = line;
  const { diagnostics } = await checkReadme({ file, write });
  process.exitCode = report(diagnostics, {
    format: outputFormat(line),
    summary: `The generated sections of ${file ?? 'the documentation'} match what generates them.`,
  });
}
