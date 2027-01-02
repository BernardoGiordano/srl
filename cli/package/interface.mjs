/**
 * What the library publishes, derived from the library's own manifest.
 *
 * The package is the library's own directory, `source/` in this repository and
 * node_modules/@srljs/core in a repository that installed it. Its package.json
 * declares the mounts a browser sees, the bare specifier prefixes source is written
 * against, and the vendored runtime dependencies. This module is the only thing that
 * reads that manifest. The dev server, the test-runner origin, the benchmark origin,
 * the verifier, the build and the deployment all ask here rather than restating the
 * table.
 *
 * The split from cli/layout.mjs is what this file is for. The package's facts live
 * here, the repository's live there, and only the second are true of this repository
 * in particular. ADR-0033. That gives a consumer outside this repository something
 * to import, and makes extracting the library a file move.
 *
 * Zero dependencies, and the manifest is read synchronously at load, so importing
 * this module gives constants rather than promises and works before `npm install`
 * like the rest of cli/.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { commandLine } from '../commands/index.mjs';

const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));

/**
 * The library's own directory, if it happens to sit beside this one.
 *
 * Two candidates, tried in order, because these tools travel with the library in
 * a checkout. In a standalone srl checkout the package is the directory above
 * `cli/`; in this repository, which holds the library plus the applications built
 * on it, it is `source/`. A search rather than a constant so that neither shape
 * needs an edit here.
 */
function neighbour() {
  return [resolve(HERE, '..', '..'), resolve(HERE, '..', '..', 'source')];
}

/**
 * The library's directory when this package was installed from the registry.
 *
 * `@srljs/cli` is published separately from `@srljs/core`, because the build needs
 * Vite, parse5 and tsc and a browser consumer of the library must not install them.
 * In an installed tree the two are siblings under node_modules and neither candidate
 * above exists. The resolver knows where the peer went, and asking it is the only
 * thing that survives npm's hoisting, pnpm's store and a linked checkout alike.
 *
 * Empty rather than throwing when there is no peer, because a standalone checkout
 * has none and the neighbour candidates are the answer there.
 */
function installedPeer() {
  try {
    return [resolve(fileURLToPath(import.meta.resolve('@srljs/core/package.json')), '..')];
  } catch {
    return [];
  }
}

/**
 * The package root, which is the directory whose package.json carries an `srl`
 * field.
 *
 * The checkout candidates come first. A repository that vendors or submodules the
 * library and also has it installed has two copies, and the one its own tooling
 * was checked out with is the one its source was written against.
 */
function findPackage() {
  for (const candidate of [...neighbour(), ...installedPeer()]) {
    try {
      const manifest = JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8'));
      if (manifest.srl !== undefined) return { dir: candidate, manifest };
    } catch {
      continue;
    }
  }
  throw new Error(
    'No package.json with an `srl` field was found beside cli/, and `@srljs/core` does not ' +
      'resolve from here. The library manifest is what declares the mounts, the specifier ' +
      'prefixes and the vendored dependencies; without it nothing here can tell where the ' +
      'library is served from. Install `@srljs/core` alongside `@srljs/cli`.',
  );
}

const found = findPackage();

/** The library's directory: the root of a standalone srl checkout, or the installed package. */
export const PACKAGE = found.dir;

/** The library's package.json, parsed. The declaration every table below is derived from. */
export const MANIFEST = found.manifest;

/**
 * URL prefix -> directory. What a browser sees of the package, absolute on disk.
 *
 * Order is the manifest's, and it matters. Resolution takes the first prefix that
 * matches, so a mount nested inside another must be declared before it.
 */
export const MOUNTS = /** @type {Array<[string, string]>} */ (
  Object.entries(MANIFEST.srl.mounts).map(([prefix, dir]) => [
    prefix,
    join(PACKAGE, /** @type {string} */ (dir)),
  ])
);

/**
 * A package-relative directory as the URL it is served at, so `lib/core` becomes
 * `/lib/core/`. Throws rather than guessing, because a prefix pointing at a
 * directory no mount covers is an interface that 404s in a browser and nowhere
 * earlier.
 *
 * @param {string} dir
 * @returns {string}
 */
function mountedUrl(dir) {
  for (const [prefix, target] of Object.entries(MANIFEST.srl.mounts)) {
    const mount = /** @type {string} */ (target);
    if (dir === mount) return prefix;
    if (dir.startsWith(`${mount}/`)) return `${prefix}${dir.slice(mount.length + 1)}/`;
  }
  throw new Error(
    `The library manifest maps a specifier to "${dir}", which no mount serves. Every directory ` +
      `named in \`srl.imports\` must sit under one of \`srl.mounts\`.`,
  );
}

/**
 * A package-relative file as the URL it is served at, so `lib/srl-core.js` becomes
 * `/lib/srl-core.js`.
 *
 * @param {string} file
 * @returns {string}
 */
function mountedFileUrl(file) {
  const slash = file.lastIndexOf('/');
  return `${mountedUrl(file.slice(0, slash))}${file.slice(slash + 1)}`;
}

/** Bare specifier prefix -> the URL it resolves to: `@core/` -> `/lib/core/`. */
export const SPECIFIERS = /** @type {Record<string, string>} */ (
  Object.fromEntries(
    Object.entries(MANIFEST.srl.imports).map(([prefix, dir]) => [
      prefix,
      mountedUrl(/** @type {string} */ (dir)),
    ]),
  )
);

/** Bare specifier prefix -> the directory on disk it must resolve into. */
export const SPECIFIER_DIRS = /** @type {Record<string, string>} */ (
  Object.fromEntries(
    Object.entries(MANIFEST.srl.imports).map(([prefix, dir]) => [
      prefix,
      join(PACKAGE, /** @type {string} */ (dir)),
    ]),
  )
);

/** The framework: core, auth, host and the vendored runtime dependencies. */
export const LIB = join(PACKAGE, MANIFEST.srl.mounts['/lib/']);

/** The reusable component collection built on it. */
export const COMPONENTS = join(PACKAGE, MANIFEST.srl.mounts['/components/']);

/** Third-party bytes, committed and integrity-pinned. */
export const VENDOR = join(LIB, 'vendor');

/**
 * What a file is served as, by extension.
 *
 * Part of the package's interface rather than of any one server. Two servers on one
 * origin, the dev server and the benchmark origin, must agree that `.js` is
 * JavaScript, or one of them measures a page the other cannot run. nginx reads
 * its own copy from mime.types, which is the same table by another name.
 */
export const MIME = new Map(
  Object.entries({
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
  }),
);

/**
 * The Content-Type for a file path, defaulting to bytes rather than to a guess.
 *
 * @param {string} path
 * @returns {string}
 */
export function contentType(path) {
  return MIME.get(extname(path).toLowerCase()) ?? 'application/octet-stream';
}

/**
 * The file a mounted URL resolves to, or null for a URL that is the
 * application's rather than the package's.
 *
 * @param {string} url
 * @returns {string | null}
 */
export function mountedFile(url) {
  const path = url.split('?')[0] ?? url;
  for (const [prefix, dir] of MOUNTS) {
    if (path.startsWith(prefix)) return join(dir, path.slice(prefix.length));
  }
  return null;
}

/**
 * Where the dev server and the test runner serve installed packages, one directory per
 * package, such as `/npm/mediabunny/`. ADR-0172.
 */
export const PACKAGES_URL = '/npm/';

/** The prefix, a package name with its scope, and a path in the package. */
const PACKAGE_URL = /^\/npm\/((?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*)\/(.*)$/u;

/**
 * The package a URL under `/npm/` names and the path in it, or null for any other URL.
 *
 * @param {string} url
 * @returns {{ name: string, path: string } | null}
 */
export function packageUrl(url) {
  const [, name, path] = PACKAGE_URL.exec(url.split('?')[0] ?? url) ?? [];
  return name === undefined || path === undefined ? null : { name, path };
}

/**
 * The directory of a package the application can import, or null when it isn't installed.
 * The nearest `node_modules` above the application wins, as it does for Node and the build.
 *
 * @param {string} appDir
 * @param {string} name
 * @returns {string | null}
 */
export function installedPackage(appDir, name) {
  let above = resolve(appDir);
  for (;;) {
    const dir = join(above, 'node_modules', name);
    if (existsSync(join(dir, 'package.json'))) return dir;
    if (dirname(above) === above) return null;
    above = dirname(above);
  }
}

/**
 * The package behind a URL, with its directory, which is null when it isn't installed.
 * Null for a URL that names no package, and for an application that holds an
 * `npm/<package>/` directory of its own, which keeps its URLs. ADR-0172.
 *
 * @param {string} appDir
 * @param {string} url
 * @returns {{ name: string, path: string, dir: string | null } | null}
 */
export function packageAt(appDir, url) {
  const named = packageUrl(url);
  if (named === null || existsSync(join(appDir, PACKAGES_URL, named.name))) return null;
  return { ...named, dir: installedPackage(appDir, named.name) };
}

/**
 * URL prefix -> directory, for each installed package an import map names. Nothing else
 * in `node_modules` gets a URL. ADR-0172.
 *
 * @param {string} appDir
 * @param {Record<string, string>} imports
 * @returns {Array<[string, string]>}
 */
export function packageMounts(appDir, imports) {
  /** @type {Map<string, string>} */
  const mounts = new Map();
  for (const url of Object.values(imports)) {
    const found = packageAt(appDir, String(url));
    if (found !== null && found.dir !== null) mounts.set(`${PACKAGES_URL}${found.name}/`, found.dir);
  }
  return [...mounts];
}

/**
 * Resolve a root-absolute browser URL to a file, the way the dev server and the
 * deployment do. The library's mounts come first, then the installed packages, then the
 * application.
 *
 * @param {string} appDir
 * @param {string} url
 * @returns {string}
 */
export function urlToFile(appDir, url) {
  const mounted = mountedFile(url);
  if (mounted !== null) return mounted;
  const found = packageAt(appDir, url);
  if (found !== null && found.dir !== null) return join(found.dir, found.path);
  const path = url.split('?')[0] ?? url;
  return join(appDir, path.replace(/^\//u, ''));
}

/**
 * The reverse, giving the URL a file is served at for the given application.
 * Returns null for a file no browser can reach.
 *
 * @param {string} appDir
 * @param {string} file
 * @returns {string | null}
 */
export function fileToUrl(appDir, file) {
  for (const [prefix, dir] of MOUNTS) {
    if (file.startsWith(dir + sep)) {
      return prefix + file.slice(dir.length + 1).split(sep).join('/');
    }
  }
  if (file.startsWith(appDir + sep)) {
    return `/${file.slice(appDir.length + 1).split(sep).join('/')}`;
  }
  return null;
}

/**
 * Pull the inline import map out of an HTML document or a config file.
 *
 * @param {string} html
 * @param {string} where
 * @returns {{ imports: Record<string, string>, integrity: Record<string, string>, body: string }}
 */
export function extractImportMap(html, where) {
  const match = /<script\s+type=["']importmap["']\s*>([\s\S]*?)<\/script>/u.exec(html);
  if (match?.[1] === undefined) throw new Error(`No inline import map found in ${where}.`);
  const parsed = JSON.parse(match[1]);
  return { imports: parsed.imports ?? {}, integrity: parsed.integrity ?? {}, body: match[1] };
}

/**
 * Every vendored URL an HTML document actually references. That is import map
 * targets, plus classic `<script src>` tags, which carry their hash as an attribute
 * instead.
 *
 * @param {string} html
 * @param {string} where
 * @returns {Map<string, string | undefined>} url -> declared integrity, if any
 */
export function vendorReferences(html, where) {
  const vendorUrl = `${mountedUrl(`${MANIFEST.srl.mounts['/lib/']}/vendor`)}`;
  const { imports, integrity } = extractImportMap(html, where);
  /** @type {Map<string, string | undefined>} */
  const found = new Map();

  for (const url of Object.values(imports)) {
    if (url.startsWith(vendorUrl)) found.set(url, integrity[url]);
  }
  for (const tag of html.matchAll(/<script\b[^>]*>/gu)) {
    const src = /\ssrc=["']([^"']+)["']/u.exec(tag[0])?.[1];
    if (src === undefined || !src.startsWith(vendorUrl)) continue;
    found.set(src, /\sintegrity=["']([^"']+)["']/u.exec(tag[0])?.[1]);
  }

  return found;
}

/**
 * The registry half of the interface, one emitted bundle per entry.
 *
 * `imports` names the specifier prefixes a bundle is a barrel over, and `extends`
 * names the bundle whose prefixes stay external to it. Both are prefixes rather
 * than directories so that this table and `srl.imports` cannot describe different
 * sets of files.
 *
 * Each bundle is four files, the JavaScript a consumer runs, minified and not, and
 * the declaration beside each. `exports` names the readable pair by subpath and
 * reaches the minified one through `./dist/*`, where a resolver substitutes `.d.ts`
 * for the `.js` it was given. ADR-0066.
 *
 * `deferred` names modules the bundle loads with `import()`. Neither barrel holds one,
 * and each is emitted as a pair of its own beside the bundle. ADR-0169.
 *
 * `specifier` is the bare name a bundler resolves through `exports`, such as
 * `@srljs/core`. A bundle with an `entry` also offers that name to the import map,
 * which maps it to the entry module `cli/package/entry.mjs` writes. ADR-0124.
 *
 * @typedef {{
 *   name: string,
 *   subpath: string,
 *   imports: string[],
 *   extends?: string,
 *   exclude?: string[],
 *   deferred: string[],
 *   specifier: string,
 *   entry?: string,
 *   entryUrl?: string,
 *   file: string,
 *   minified: string,
 *   declaration: string,
 *   minifiedDeclaration: string,
 *   roots: string[],
 *   excluded: string[],
 *   external: string[],
 * }} PackageBundle
 */

/** @type {PackageBundle[]} */
export const BUNDLES = Object.entries(
  /** @type {Record<string, { subpath: string, imports: string[], extends?: string, exclude?: string[], deferred?: string[], entry?: string }>} */ (
    MANIFEST.srl.bundles ?? {}
  ),
).map(([name, entry]) => {
  const inherited = entry.extends;
  const parent =
    inherited === undefined
      ? undefined
      : /** @type {{ imports: string[] } | undefined} */ (
          /** @type {Record<string, { imports: string[] }>} */ (MANIFEST.srl.bundles)[inherited]
        );
  if (inherited !== undefined && parent === undefined) {
    throw new Error(`Bundle "${name}" extends "${inherited}", which the manifest does not declare.`);
  }

  return {
    name,
    subpath: entry.subpath,
    imports: entry.imports,
    extends: inherited,
    exclude: entry.exclude,
    deferred: (entry.deferred ?? []).map((file) => join(PACKAGE, file)),
    specifier: `${MANIFEST.name}${entry.subpath.slice(1)}`,
    entry: entry.entry === undefined ? undefined : join(PACKAGE, entry.entry),
    entryUrl: entry.entry === undefined ? undefined : mountedFileUrl(entry.entry),
    file: `dist/${name}.js`,
    minified: `dist/${name}.min.js`,
    declaration: `dist/${name}.d.ts`,
    minifiedDeclaration: `dist/${name}.min.d.ts`,
    roots: entry.imports.map((prefix) => requirePrefixDir(name, prefix)),
    excluded: (entry.exclude ?? []).map((dir) => join(PACKAGE, dir)),
    external: parent?.imports ?? [],
  };
});

/**
 * Bare specifier -> the URL of the entry module behind it: `@srljs/core` ->
 * `/lib/srl-core.js`. Exact names, unlike the prefixes in `SPECIFIERS`. ADR-0124.
 */
export const ENTRY_SPECIFIERS = /** @type {Record<string, string>} */ (
  Object.fromEntries(
    BUNDLES.flatMap((bundle) =>
      bundle.entryUrl === undefined ? [] : [[bundle.specifier, bundle.entryUrl]],
    ),
  )
);

/**
 * The declaration tree, package-relative, with one `.d.ts` per module under the
 * prefixes and in the prefixes' own layout. The bundle barrels resolve through it,
 * and tsconfig.base.json maps each prefix into it. ADR-0066.
 */
export const DECLARATION_TREE = 'dist/types';

/**
 * @param {string} bundle
 * @param {string} prefix
 * @returns {string}
 */
function requirePrefixDir(bundle, prefix) {
  const dir = SPECIFIER_DIRS[prefix];
  if (dir === undefined) {
    throw new Error(
      `Bundle "${bundle}" claims specifier prefix "${prefix}", which \`srl.imports\` does not ` +
        `declare. A bundle is a barrel over prefixes, so it cannot claim one that resolves nowhere.`,
    );
  }
  return dir;
}

/**
 * The `exports` map the manifest implies.
 *
 * Derived rather than authoritative. package.json states `exports` literally,
 * because npm reads that file and not this one, and tools/checks/verify-deps.mjs
 * compares the two. A bundle added to `srl.bundles` and forgotten in `exports` fails
 * a check instead of shipping a package whose registry consumers cannot reach half
 * of it.
 *
 * The raw `lib/` and `components/` trees are deliberately absent. They ship, and
 * they are what the import-map consumer loads, but every module in them names
 * `@core/` and friends, so an `exports` entry pointing a bundler at one would
 * advertise a subpath that throws on its first import. The bundles are that
 * consumer's entry, and `./dist/*` reaches the minified pair by name.
 *
 * A bundle's subpath is conditional rather than a bare string so that the same
 * entry carries its declaration. `types` comes first because conditions are matched
 * in order and a resolver that took `default` would answer a type question with
 * JavaScript. ADR-0066.
 *
 * @returns {Record<string, string | Record<string, string>>}
 */
export function packageExports() {
  return {
    ...Object.fromEntries(
      BUNDLES.map((bundle) => [
        bundle.subpath,
        { types: `./${bundle.declaration}`, default: `./${bundle.file}` },
      ]),
    ),
    './dist/*': './dist/*',
  };
}

/**
 * The subresource integrity hash for a file, in the form the browser enforces.
 *
 * @param {string} file
 * @returns {Promise<string>}
 */
export async function subresourceIntegrity(file) {
  return `sha384-${createHash('sha384').update(await readFile(file)).digest('base64')}`;
}

/** Where the generated fragment is written, and the URL it is served at. */
export const IMPORT_MAP_FILE = join(LIB, 'importmap.json');
export const IMPORT_MAP_URL = `${mountedUrl(MANIFEST.srl.mounts['/lib/'])}importmap.json`;

/** The JSON Schema for `app.manifest.json`, generated from the admission policy. ADR-0123. */
export const MANIFEST_SCHEMA_FILE = join(LIB, 'core', 'remotes', 'app.manifest.schema.json');

/**
 * Fixed local probe bytes distinguish integrity refusal from transport failures.
 * These constants agree with the runtime's pins.js without importing a dependency.
 * ADR-0129.
 */
export const PROBE_URL = 'data:text/javascript,export%20const%20probe%20%3D%20true%3B#srl-pin-probe';
export const PROBE_CONTROL_URL = 'data:text/javascript,export%20const%20probe%20%3D%20true%3B#srl-pin-control';
export const PROBE_EMPTY_URL = 'data:text/javascript,#srl-pin-empty';
export const PROBE_CONTROL_PIN = 'sha384-THhiqtbWX5OeF4HVBm/Zv1KwP1F/7VKSRBsO2utL7lYi95x/jfLVpbG0o0up8PT5';

/**
 * The digest of zero bytes, used by the empty control and the mismatching probe. It
 * repeats `PROBE_PIN` in `@core/foundation/pins.js`, because this module imports
 * nothing.
 */
export const PROBE_PIN = 'sha384-OLBgp1GsljhM2TJ+sbHjaiH9txEUvgdDTAzHv2P24donTt6/529l+9Ua0vFImLlb';

/** The hashes CSP admits for the three local integrity probes. */
export const PROBE_CSP = `'${PROBE_CONTROL_PIN}' '${PROBE_PIN}'`;

/**
 * The import-map fragment every application on this library carries. It holds the
 * vendored dependencies with the hashes of the bytes actually in lib/vendor, then
 * the library's entry specifiers and its own prefixes. It also pins the probe to
 * `PROBE_PIN`, so every application can prove its engine enforces pins.
 *
 * An application's own entries, such as its remotes and its `/src/`, are not here
 * and never can be. The fragment is what the library publishes and the map is the
 * application's, which is why this is a fragment rather than the whole file.
 *
 * @returns {Promise<{ imports: Record<string, string>, integrity: Record<string, string> }>}
 */
export async function importMapFragment() {
  const vendor = /** @type {Record<string, string>} */ (MANIFEST.srl.vendor);
  /** @type {Record<string, string>} */
  const integrity = {};

  for (const url of new Set(Object.values(vendor))) {
    const file = mountedFile(url);
    if (file === null) {
      throw new Error(`The manifest vendors ${url}, which no mount serves.`);
    }
    integrity[url] = await subresourceIntegrity(file);
  }
  integrity[PROBE_CONTROL_URL] = PROBE_CONTROL_PIN;
  integrity[PROBE_EMPTY_URL] = PROBE_PIN;
  integrity[PROBE_URL] = PROBE_PIN;

  return {
    imports: { ...vendor, ...ENTRY_SPECIFIERS, ...SPECIFIERS, '@core/foundation/pin-probe.js': PROBE_URL },
    integrity,
  };
}

/**
 * The fragment as the bytes on disk. Committed, so a consumer with no Node at all
 * can read it, and fetchable at `/lib/importmap.json` by one that would rather
 * assemble its map at runtime.
 *
 * @returns {Promise<string>}
 */
export async function importMapText() {
  return `${JSON.stringify(await importMapFragment(), null, 2)}\n`;
}

/* ── As a command ──────────────────────────────────────────────────────────
 *
 * `--write` regenerates the committed fragment; with no argument it prints it,
 * which is what a consumer pasting it into an index.html wants. Guarded, so
 * importing this module stays free of output and exit codes.
 */

const line = commandLine(import.meta, 'importmap');
if (line !== null) {
  const text = await importMapText();
  if (line.write) {
    await writeFile(IMPORT_MAP_FILE, text);
    console.log('wrote %s', IMPORT_MAP_FILE);
  } else {
    process.stdout.write(text);
  }
}
