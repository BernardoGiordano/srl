/**
 * The door, meaning which of a module's exports the registry consumer is offered.
 *
 * A bundle is a barrel over every module under a specifier prefix, derived so that a layer
 * added once reaches every consumer. A module also exports names for its neighbours, a suite
 * or the template checker. It marks those `@internal`, and the barrel leaves them out.
 * ADR-0066.
 *
 * An `@internal` export stays importable by path. Only the bundle's flat namespace is
 * curated.
 *
 * Parsing only, with no disk, no resolution and no manifest.
 */

import ts from 'typescript';

/**
 * What one module offers and what it keeps back.
 *
 * `names` is every top-level export in source order and `internal` is the subset
 * marked; both are returned rather than only the difference, because the guard that
 * a sibling bundle can still resolve its imports has to be able to say which of the
 * two a missing name was.
 *
 * @typedef {{ names: string[], internal: string[] }} ModuleDoor
 */

/** The tag. TypeScript's own, so `@internal` already means this to an editor. */
const MARKER = 'internal';

/**
 * Whether the doc comment written directly above a statement marks it.
 *
 * "Directly above" carries weight rather than being pedantic. TypeScript attaches
 * every JSDoc block that precedes a statement to it, blank lines included, so a
 * module whose header carried the tag would silently mark its first export and
 * nothing else. A header in this library is always separated from the code by a
 * blank line. Requiring adjacency turns that convention into the difference between
 * "this module is internal", which is not a thing you can say here, and "this
 * declaration is".
 *
 * @param {ts.Statement} statement
 * @param {ts.SourceFile} tree
 * @param {string} source
 * @returns {boolean}
 */
function marked(statement, tree, source) {
  const own = (ts.getLeadingCommentRanges(source, statement.getFullStart()) ?? []).at(-1);
  if (own === undefined) return false;

  const ends = tree.getLineAndCharacterOfPosition(own.end).line;
  const begins = tree.getLineAndCharacterOfPosition(statement.getStart(tree)).line;
  if (begins - ends > 1) return false;

  return ts
    .getJSDocTags(statement)
    .some((tag) => tag.tagName.text === MARKER && tag.pos >= own.pos && tag.end <= own.end);
}

/**
 * Read one module's door.
 *
 * @param {string} source
 * @param {string} file Path, used only in the messages below.
 * @returns {ModuleDoor}
 */
export function moduleDoor(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

  /** @type {string[]} */
  const names = [];
  /** @type {string[]} */
  const internal = [];

  for (const statement of tree.statements) {
    const declared = exportedNames(statement, file);
    if (declared.length === 0) continue;
    names.push(...declared);
    if (marked(statement, tree, source)) internal.push(...declared);
  }

  return { names, internal };
}

/**
 * The names one top-level statement exports, or none.
 *
 * The marker is read from the statement's JSDoc, so one `@internal` marks both names of
 * `export const A = 1, B = 2`.
 *
 * It refuses a name forwarded from a file that is not read here, a default export, and a
 * binding whose name is a pattern, because a barrel would leave each of them out silently.
 *
 * @param {ts.Statement} statement
 * @param {string} file
 * @returns {string[]}
 */
function exportedNames(statement, file) {
  if (ts.isExportDeclaration(statement)) {
    if (statement.exportClause === undefined) {
      throw new Error(
        `${file} re-exports with \`export *\`. The names it forwards are in another file, so ` +
          `neither this module's door nor a collision inside it can be derived from this one. ` +
          `Name the exports.`,
      );
    }
    if (!ts.isNamedExports(statement.exportClause)) {
      throw new Error(
        `${file} exports a namespace object. A bundle is a barrel of flat names and has nowhere ` +
          `to put one. Re-export the names.`,
      );
    }
    return statement.exportClause.elements.map((element) => element.name.text);
  }

  if (ts.isExportAssignment(statement)) {
    throw new Error(`${file} has a default export, which a barrel over many modules cannot carry.`);
  }

  const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
  if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return [];
  if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
    throw new Error(`${file} has a default export, which a barrel over many modules cannot carry.`);
  }

  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name === undefined ? [] : [statement.name.text];
  }

  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => {
      if (!ts.isIdentifier(declaration.name)) {
        throw new Error(
          `${file} exports a destructuring pattern. The door is a list of names, so each one has ` +
            `to be written as its own binding.`,
        );
      }
      return declaration.name.text;
    });
  }

  return [];
}

/**
 * The entry module a bundle is built from, one statement per member.
 *
 * `export *` where a member keeps nothing back, so two members exporting the same name fail
 * the build. A member that marks something gets its remaining names listed, because there is
 * no `export * except`. A member that keeps everything back is still imported for its side
 * effects.
 *
 * Absolute paths, and the caller's order, so the emitted entry is stable byte for
 * byte across machines.
 *
 * @param {Array<{ file: string, door: ModuleDoor }>} members
 * @returns {string}
 */
export function barrelSource(members) {
  return members
    .map(({ file, door }) => {
      const from = JSON.stringify(file);
      if (door.internal.length === 0) return `export * from ${from};\n`;

      const offered = offeredNames(door);
      if (offered.length === 0) return `import ${from};\n`;
      return `export { ${offered.join(', ')} } from ${from};\n`;
    })
    .join('');
}

/**
 * The same barrel for the type layer, one statement per member, over that member's
 * declaration.
 *
 * Both barrels come from one `ModuleDoor`, so a bundle's declarations offer the names its
 * JavaScript does.
 *
 * A member that keeps everything back is dropped, because a declaration file has no side
 * effects.
 *
 * @param {Array<{ file: string, door: ModuleDoor }>} members `file` is the specifier as written.
 * @returns {string}
 */
export function declarationBarrelSource(members) {
  return members
    .map(({ file, door }) => {
      const from = JSON.stringify(file);
      if (door.internal.length === 0) return `export * from ${from};\n`;

      const offered = offeredNames(door);
      if (offered.length === 0) return '';
      return `export { ${offered.join(', ')} } from ${from};\n`;
    })
    .join('');
}

/**
 * What one module's door offers, which is its exports minus the ones it marks.
 *
 * @param {ModuleDoor} door
 * @returns {string[]}
 */
function offeredNames(door) {
  const kept = new Set(door.internal);
  return door.names.filter((name) => !kept.has(name));
}
