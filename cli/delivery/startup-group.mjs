/**
 * Group the application's small startup modules into one chunk. ADR-0156.
 *
 * The bundler gives every set of modules that different pages share its own chunk. An
 * application whose entry provides eight services, each used by some route, then
 * starts with eight chunks under a kilobyte. Every page loads all of them, and each
 * one costs a request and a pin in every document.
 *
 * The group holds what the entry imports statically, with three things left out.
 *
 *   The entry         It runs last, and other chunks must not import it.
 *   Library modules   They change with an srl upgrade and not with the application.
 *   Large modules     A small edit elsewhere would download them again.
 *
 * Whatever a module left out imports is left out too. The group would otherwise
 * import a chunk that imports the group, and a module in that loop can run before the
 * one it needs.
 *
 * The root module is a dynamic import, so it is never in the group. Startup evaluates
 * it last, after the session is restored.
 */

/** The chunk's name, which its file name starts with. */
export const STARTUP_CHUNK = 'startup';

/**
 * The source size in bytes above which a module keeps its own chunk. On slow 4G a
 * chunk costs a first visit about 10 ms, which is the time 2 KB takes to transfer.
 */
export const LARGE_MODULE = 10 * 1024;

/**
 * What the rule reads of a module, which the bundler's `ModuleInfo` satisfies.
 *
 * @typedef {{ code: string | null, importedIds: readonly string[] }} ModuleFacts
 * @typedef {(id: string) => ModuleFacts | null} ReadModule
 */

/**
 * The ids of the modules the startup chunk holds.
 *
 * `owns` says whether a module is the application's own, as opposed to the library's or
 * another package's.
 *
 * @param {{ entry: string, owns: (id: string) => boolean, read: ReadModule }} graph
 * @returns {ReadonlySet<string>}
 */
export function startupModules({ entry, owns, read }) {
  const closure = reach([entry], read);
  closure.delete(entry);
  const apart = reach(
    [...closure].filter((id) => !owns(id) || isLarge(read(id))),
    read,
  );
  return new Set([...closure].filter((id) => !apart.has(id)));
}

/**
 * The bundler's chunk group for one application.
 *
 * `includeDependenciesRecursively` is off, because it would pull the library and the
 * large modules back in.
 *
 * @param {{ entry: string, owns: (id: string) => boolean }} application
 */
export function startupGroup({ entry, owns }) {
  /** @type {ReadonlySet<string> | undefined} */
  let modules;
  return {
    /** @param {string} id @param {{ getModuleInfo: ReadModule }} graph */
    name: (id, graph) => {
      modules ??= startupModules({ entry, owns, read: (module) => graph.getModuleInfo(module) });
      return modules.has(id) ? STARTUP_CHUNK : null;
    },
    includeDependenciesRecursively: false,
  };
}

/** @param {ModuleFacts | null} module */
function isLarge(module) {
  return Buffer.byteLength(module?.code ?? '') > LARGE_MODULE;
}

/**
 * `roots` and every module they import statically, directly or not.
 *
 * @param {readonly string[]} roots
 * @param {ReadModule} read
 * @returns {Set<string>}
 */
function reach(roots, read) {
  const found = new Set(roots);
  for (const id of found) {
    for (const imported of read(id)?.importedIds ?? []) found.add(imported);
  }
  return found;
}
