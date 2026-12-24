#!/usr/bin/env node

/**
 * One entry point for the toolchain, so a consumer types `srl build --app web`
 * rather than `node node_modules/@srljs/cli/delivery/build.mjs --app web`.
 *
 * A dispatcher and nothing else. Every tool below owns its own argument parsing and
 * its own exit codes, and each is still runnable by path, so this file adds a name
 * rather than a layer. A subcommand that grew flag handling here would be a second
 * parser to keep in step with the first.
 *
 * The dispatch is an `import()` rather than a spawn, so there is one process, no
 * second Node startup, and an error keeps the stack of the tool that threw. The line
 * below rewriting `process.argv` is what lets that work. Each tool decides whether
 * to run its command block by comparing `process.argv[1]` against its own path, the
 * standard "am I the program?" test, and under this dispatcher the answer is yes.
 * Nothing is being fooled, because the target module is the program being run, and
 * the path handed to it is derived from this file's own URL so that it resolves
 * through the same symlinks the module's `import.meta.url` does.
 */

import { fileURLToPath } from 'node:url';

/**
 * Subcommand -> the module that is the program, relative to `cli/`.
 *
 * Flat. `srl check` is one command, and the words after it name subjects for the check
 * runner to parse, like any other tool's arguments.
 *
 * The vendor refresh and the bundle build are absent on purpose. They act on the
 * library's own committed bytes, are meaningful only inside the srl repository, and
 * are not in this package at all.
 */
const COMMANDS = {
  new: '../scaffold/project.mjs',
  generate: '../scaffold/generate.mjs',
  serve: '../dev/serve.mjs',
  build: '../delivery/build.mjs',
  prerender: '../delivery/refresh-documents.mjs',
  templates: '../delivery/bundle-templates.mjs',
  importmap: '../package/interface.mjs',
  model: '../project-model/index.mjs',
  layout: '../layout.mjs',
  release: '../delivery/release.mjs',
  'remote-release': '../delivery/remote-release.mjs',
  'verify-release': '../delivery/verify-release.mjs',
  'verify-http': '../delivery/verify-http.mjs',
  activate: '../delivery/activate-release.mjs',
  retention: '../delivery/retention.mjs',
  check: '../checks/index.mjs',
  'language-server': '../language-server/server.mjs',
  mcp: '../mcp/server.mjs',
};

/**
 * Short command names, the ones Angular's CLI uses for the same commands, so
 * `srl g c user-card` works where `ng g c` does.
 *
 * Each resolves to its command name before dispatch. A short name for an argument,
 * such as `c` for `component`, belongs to the tool that parses that argument.
 */
const ALIASES = {
  n: 'new',
  g: 'generate',
  s: 'serve',
  b: 'build',
};

const USAGE = `usage: srl <command> [options]

Project
  new <project> [--app <name>] [--json]
                            a new project directory: package.json pinning the
                            matching @srljs/core and @srljs/cli with dev, check,
                            build and test scripts, .gitignore, AGENTS.md,
                            tsconfig.json, web-test-runner.config.mjs, and an
                            application at <project>/web/ (--app renames it)
                            that boots through startApplication with one route
                            and one test. Installs nothing. Refuses an existing
                            directory
  generate app <name> [--json]
                            add an application to the current project
  generate component <[dir/]tag> [--app <name>] [--styles] [--json]
                            add a component module and its template under
                            <app>/src/components/, or <app>/src/<dir>/.
                            --styles adds its scoped stylesheet. Refuses a tag
                            the application already defines

Development
  serve [--app <name>] [--port <n>] [--no-watch] [--open]
        [--host <address>] [--allowed-host <hostname>]...
        [--proxy <prefix>=<origin>]...
                            static server for one application: the library's
                            mounts, history fallback, watch and live reload.
                            Failures in the page are printed with their codes.
                            --host binds another address than 127.0.0.1, such
                            as 0.0.0.0 to reach it from a phone on the network.
                            --allowed-host answers a hostname beyond localhost
                            and IP addresses, such as one in /etc/hosts.
                            --proxy forwards a prefix to a backend instead of
                            serving it from disk, so an application with an API
                            develops on one origin:
                              --proxy /api/=http://127.0.0.1:8001
  model [--app <name>] [--element <tag> | --json | --custom-elements]
                            every element, global and template static discovery
                            can see. --json is versioned by schemaVersion, and
                            --custom-elements prints the application's elements
                            as a Custom Elements Manifest

Checks
  check [<subject>...] [--app <name>] [--json]
                            every check in one process, one report and one exit
                            code. With no subject, all of them:
                              project    element declarations, uses lists,
                                         duplicate tags and stylesheets
                              types      the JavaScript, as tsc --noEmit sees it
                              templates  every template against the same JSDoc
                                         types as the JavaScript
                              importmap  the inline import map against the
                                         installed library: missing or edited
                                         entries, stale hashes, and the
                                         script-src hash a CSP has to allow
                              messages   every message the source names against
                                         the bundles the application ships
                            types and templates need a tsconfig.json at the
                            repository root
  check messages --write    add the unanswered keys to the bundle that should
                            hold them, each holding its key as its message
  check --codes [--json]    every code a check reports, and what it means

  --json prints every finding as one document with severity, code, message,
  file, line and column, instead of a terminal report. The findings and the
  exit code are the same either way

Delivery
  build [--app <name>] [--out <dir>] [--force] [--remote <name>]
        [--templates split|split-lazy|bundle] [--worker cache|retire]
        [--prerender <route> ...] [--proxy <prefix>=<origin> ...]
        [--renderer chrome|node] [--concurrency <n>]
                            the production artifact: minified, hash-named
                            chunks, a production document pinning a sha384
                            for each, and artifact.json describing all of it.
                            index.csr.html answers every URL that has no
                            document of its own.
                            Templates are minified and emitted one immutable
                            file each. split (the default) starts each chunk's
                            templates beside its code; split-lazy announces
                            none and each component fetches its own; bundle
                            adds the single JSON the manifest seeds from at
                            startup. --worker retire emits a sw.js that
                            retires every installed worker. --prerender,
                            once per route, renders that route in headless
                            Chrome and ships its document beside the
                            fallback. --proxy forwards the page's GET and
                            HEAD requests under a prefix, as serve does.
                            --renderer node renders without a browser.
                            --concurrency is how many routes Chrome renders
                            at once, four unless given.
                            --out replaces only a directory a
                            build wrote, and --force replaces any other
                            except one that holds the project or the home
                            directory
  prerender --artifact <dir> --out <dir> --route <route>...
        [--proxy <prefix>=<origin>]... [--record <file>]
        [--renderer chrome|node] [--concurrency <n>] [--json]
                            render routes of a finished build again, so a
                            document follows an edit without a deploy. --out is
                            the directory a server answers from, and it must
                            hold the same build. The artifact isn't changed.
                            A route that fails keeps its document, the others
                            are written, and the command exits 1. --record
                            keeps what each page read, and a route whose reads
                            answer as before is left alone. --renderer node
                            needs no Chrome. --concurrency is one unless
                            given. --json prints each
                            route, its file, why it rendered, and any error
  templates [--app <name>]  the per-application template bundle for a
                            deployment with no build step
  importmap [--write]       print the import-map fragment an application pastes

Release
  release --artifact <dir> --out <dir> --remote-root <path>
  remote-release <prepare | activate | retention> ...
  verify-release <release-dir> <asset-dir>
  verify-http <artifact-dir> <origin> [--refreshed]
                            compare a running host with the artifact.
                            --refreshed admits a document srl prerender
                            wrote after the build
  activate <release-root> <release-id>
  retention <release-root> [--apply]

Short forms, as in Angular's CLI
  n                         new
  g                         generate
  g c                       generate component
  s                         serve
  b                         build

Other
  --version                 the installed version
  language-server           LSP server over stdio, used by VS Code, WebStorm and
                            any editor with a generic LSP client
  mcp                       Model Context Protocol server over stdio, for an
                            agent: check, codes, elements, element and docs
  layout [--deploy-pairs | --apps]
                            the mount table and the application list, for a
                            consumer that cannot import

The project worked on is the working directory, and \`srl new\` creates one
inside it. Every other command that acts on an application takes
\`--app <name>\`, or reads APP; with one application the flag is optional, with
two it is required, because a tool that picks one deploys the wrong thing sooner
or later.

Each command is a module and still runnable by path:
  node node_modules/@srljs/cli/delivery/build.mjs --app web
`;

const [first] = process.argv.slice(2);

if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
  process.stdout.write(USAGE);
  process.exit(first === undefined ? 1 : 0);
}

if (first === '--version' || first === '-v') {
  const manifest = await import('../package.json', { with: { type: 'json' } });
  process.stdout.write(`${manifest.default.version}\n`);
  process.exit(0);
}

const command = Object.hasOwn(ALIASES, first)
  ? ALIASES[/** @type {keyof typeof ALIASES} */ (first)]
  : first;
const target = Object.hasOwn(COMMANDS, command)
  ? COMMANDS[/** @type {keyof typeof COMMANDS} */ (command)]
  : undefined;

if (target === undefined) {
  const known = Object.keys(COMMANDS).join(', ');
  process.stderr.write(
    `srl: unknown command "${first}". Known commands: ${known}.\nRun \`srl --help\`.\n`,
  );
  process.exit(1);
}

const module = fileURLToPath(new URL(target, import.meta.url));
process.argv = [process.argv[0] ?? process.execPath, module, ...process.argv.slice(3)];
await import(module);
