/**
 * The declarations `@srljs/cli` publishes, for the modules a project may import.
 *
 *   node tools/delivery/package-types.mjs            write cli/dist/types/
 *   node tools/delivery/package-types.mjs --check    fail if one is missing
 *
 * `exports` in cli/package.json is the list. An entry with a `types` condition is a module
 * the documentation tells a reader to import, and its declaration comes from its JSDoc.
 * Without one, tsc reads the module's JavaScript and reports each of its imports under the
 * reader's `strict`. ADR-0171.
 *
 * The tree holds those declarations and the ones they name, and nothing else of the
 * toolchain. An export marked `@internal` stays out of it, as it stays out of the core's
 * bundles, and so does a type only that export named.
 *
 * The tree sits under `dist/` rather than beside the modules. tsc prefers a `.d.mts` to the
 * `.mjs` beside it, so this repository would stop checking the module itself.
 */

import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

import ts from 'typescript';

import { commandLine } from '../../cli/commands/index.mjs';
import { REPO, exists } from '../../cli/layout.mjs';
import { moduleDoor } from '../../cli/package/door.mjs';

const CLI = join(REPO, 'cli');

/** Where the tree lands, relative to the package. */
const TREE = 'dist/types';

const MANIFEST =
  /** @type {{ exports: Record<string, string | { types?: string, default: string }>, dependencies: Record<string, string>, peerDependencies: Record<string, string> }} */ (
    JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'))
  );

/** The public modules, relative to the package, such as `server/host.mjs`. */
export const PUBLIC_MODULES = Object.entries(MANIFEST.exports).flatMap(([subpath, target]) => {
  if (typeof target === 'string' || target.types === undefined) return [];
  const module = target.default.replace(/^\.\//u, '');
  if (subpath !== `./${module}` || target.types !== `./${TREE}/${declarationOf(module)}`) {
    throw new Error(`cli/package.json exports ${subpath} under another name, or its types aren't ./${TREE}/${declarationOf(module)}.`);
  }
  return [module];
});

/**
 * The declaration a specifier resolves to, by the extension a resolver replaces.
 *
 * @param {string} module
 */
function declarationOf(module) {
  return module.replace(/\.mjs$/u, '.d.mts').replace(/\.js$/u, '.d.ts');
}

/**
 * One emitted declaration without what its module marks `@internal`, and without the
 * imports only that named.
 *
 * tsc's `stripInternal` has no effect on a declaration emitted from JavaScript.
 *
 * @param {string} text
 * @param {string} file
 * @param {readonly string[]} internal
 * @returns {string}
 */
function offered(text, file, internal) {
  if (internal.length === 0) return text;
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const kept = tree.statements.filter((statement) => !declaredNames(statement).some((name) => internal.includes(name)));

  /** @type {Set<string>} */
  const named = new Set();
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isIdentifier(node)) named.add(node.text);
    ts.forEachChild(node, visit);
  };
  for (const statement of kept) if (!ts.isImportDeclaration(statement)) visit(statement);

  return kept
    .filter((statement) => !ts.isImportDeclaration(statement) || importedNames(statement).some((name) => named.has(name)))
    .map((statement) => statement.getFullText(tree))
    .join('')
    .trimStart();
}

/** @param {ts.Statement} statement @returns {string[]} */
function declaredNames(statement) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => declaration.name.getText());
  }
  return ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) ? [statement.name?.text ?? ''] : [];
}

/** @param {ts.ImportDeclaration} statement @returns {string[]} */
function importedNames(statement) {
  const bindings = statement.importClause?.namedBindings;
  return bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements.map((element) => element.name.text) : [];
}

/**
 * Every declaration the public modules reach, by its path in the tree.
 *
 * Refuses one that names a package `@srljs/cli` doesn't depend on, because it would resolve
 * only where something else installed that package.
 *
 * @returns {Promise<Map<string, string>>}
 */
async function declarations() {
  const config = join(REPO, 'tsconfig.json');
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(config, (file) => ts.sys.readFile(file)).config, ts.sys, REPO, undefined, config);
  const out = join(CLI, TREE);
  const program = ts.createProgram(
    PUBLIC_MODULES.map((module) => join(CLI, module)),
    { ...options, declaration: true, emitDeclarationOnly: true, noEmit: false, rootDir: CLI, outDir: out },
  );
  /** @type {Map<string, string>} */
  const emitted = new Map();
  const { diagnostics } = program.emit(undefined, (file, text) => emitted.set(relative(out, file).split(sep).join('/'), text));
  if (diagnostics.length > 0) {
    throw new Error(`The CLI's declarations were refused:\n${ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (name) => name, getCurrentDirectory: () => REPO, getNewLine: () => '\n' })}`);
  }

  const declared = new Set([...Object.keys(MANIFEST.dependencies), ...Object.keys(MANIFEST.peerDependencies)]);
  /** @type {Map<string, string>} */
  const reached = new Map();
  /** @param {string} module */
  const reach = async (module) => {
    const file = declarationOf(module);
    if (reached.has(file)) return;

    // A hand-written declaration is an input of the program, so tsc emits nothing for it.
    const text = emitted.get(file);
    const published =
      text === undefined
        ? await readFile(join(CLI, file), 'utf8')
        : offered(text, file, moduleDoor(await readFile(join(CLI, module), 'utf8'), module).internal);
    reached.set(file, published);

    for (const { fileName } of ts.preProcessFile(published, true, true).importedFiles) {
      if (fileName.startsWith('.')) {
        await reach(join(dirname(file), fileName).split(sep).join('/'));
        continue;
      }
      const owner = fileName.split('/').slice(0, fileName.startsWith('@') ? 2 : 1).join('/');
      if (!declared.has(owner) && !fileName.startsWith('node:') && !builtinModules.includes(fileName)) {
        throw new Error(`cli/${module} declares a type from ${fileName}, which @srljs/cli does not depend on.`);
      }
    }
  };
  for (const module of PUBLIC_MODULES) await reach(module);
  return reached;
}

/**
 * Write the tree, and name what it holds.
 *
 * @param {{ into?: string }} [options] `into` stands for the package's own directory.
 * @returns {Promise<string[]>}
 */
export async function buildToolchainTypes({ into = CLI } = {}) {
  const tree = join(into, TREE);
  const files = await declarations();
  await rm(tree, { force: true, recursive: true });
  for (const [file, text] of files) {
    await mkdir(dirname(join(tree, file)), { recursive: true });
    await writeFile(join(tree, file), text);
  }
  return [...files.keys()];
}

const line = commandLine(import.meta, {
  summary: 'Write the declarations of the modules @srljs/cli offers.',
  flags: { check: { type: 'switch', help: 'Write nothing, and fail when one is missing.' } },
});
if (line !== null) {
  const label = relative(REPO, join(CLI, TREE)).split(sep).join('/').concat('/').padEnd(24);
  if (line.check) {
    const missing = [];
    for (const module of PUBLIC_MODULES) {
      if (!(await exists(join(CLI, TREE, declarationOf(module))))) missing.push(declarationOf(module));
    }
    if (missing.length > 0) {
      console.error(`Missing from ${label.trimEnd()}: ${missing.join(', ')}. Run \`npm run package\`.`);
      process.exitCode = 1;
    } else {
      console.log(`  ok   ${label} ${String(PUBLIC_MODULES.length).padStart(4)} module(s) declared`);
    }
  } else {
    const files = await buildToolchainTypes();
    console.log(`  ok   ${label} ${String(files.length).padStart(4)} declaration(s) for ${String(PUBLIC_MODULES.length)} module(s)`);
  }
}
