/**
 * What each command of `srl` takes. ADR-0168.
 *
 * The dispatcher, the reader, `--help` and `docs/reference/commands.md` all read this table,
 * so a flag that isn't here doesn't exist. It is data and imports nothing, so `srl --help`
 * loads no part of the toolchain.
 *
 * `types.d.ts` beside it says what a declaration may hold. A rule that looks at which flags
 * are there belongs here, as `needs`, `excludes`, `required` or `anyOf`. A rule that looks at
 * the project, the artifact or a value's meaning belongs to the command.
 */

/** @import { Flag, SrlCommand } from './types.js' */

const APP = /** @satisfies {Flag} */ (
  /** @type {const} */ ({
    type: 'text',
    value: '<name>',
    help:
      'The application, which is a directory at the project root. `APP` names it too. A project ' +
      'with one application needs neither.',
  })
);

const PROXY = /** @satisfies {Flag} */ (
  /** @type {const} */ ({
    type: 'upstream',
    repeats: true,
    help:
      'Forward a path prefix to a backend, such as `/api/=http://127.0.0.1:8001`, so a page and ' +
      'its API share one origin.',
  })
);

/** The prerender's own `--proxy`, which writes nothing to the backend. */
const READ_PROXY = /** @satisfies {Flag} */ (
  /** @type {const} */ ({
    ...PROXY,
    help: "Forward the page's GET and HEAD requests under a prefix, such as `/api/=http://127.0.0.1:8001`.",
  })
);

const RENDERERS = /** @type {const} */ ({
  chrome: 'renders in headless Chrome',
  node: 'renders without a browser',
});

const DRAWN = /** @satisfies {Flag} */ (
  /** @type {const} */ ({ type: 'choice', choices: RENDERERS, default: 'chrome', help: 'What runs the pages.' })
);

/** Asking for the list draws nothing, so it needs no browser unless told otherwise. */
const ASKED = /** @satisfies {Flag} */ (
  /** @type {const} */ ({
    type: 'choice',
    choices: RENDERERS,
    default: 'node',
    help: 'What runs the application to ask it for its pages.',
  })
);

const FINDINGS = /** @satisfies {Flag} */ (
  /** @type {const} */ ({
    type: 'switch',
    help: 'Print every finding as one JSON document, with its severity, code, message, file, line and column.',
  })
);

const PORT = /** @type {const} */ ([0, 65_535]);

const EXPERIMENTAL = /** @satisfies {Flag} */ (
  /** @type {const} */ ({ type: 'switch', help: 'Accept an artifact whose report says it is experimental.' })
);

export const COMMANDS = /** @satisfies {Readonly<Record<string, SrlCommand>>} */ (
  /** @type {const} */ ({
    new: {
      module: 'scaffold/project.mjs',
      topic: 'Project',
      alias: 'n',
      summary: 'Write a new project with one application.',
      about:
        'The project gets a `package.json` that pins the matching `@srljs/core` and `@srljs/cli`, with ' +
        '`dev`, `check`, `build`, `preview` and `test` scripts. It also gets a `.gitignore`, an ' +
        '`AGENTS.md`, a `tsconfig.json`, a `web-test-runner.config.mjs`, and an application with one ' +
        'route and one test. The command installs nothing.',
      refusalCode: 'scaffold/usage',
      arguments: {
        project: { reported: true, help: 'The directory to write, which must not exist, and the package name.' },
      },
      flags: {
        app: { type: 'text', value: '<name>', default: 'web', help: "The application's directory." },
        json: FINDINGS,
      },
    },

    generate: {
      module: 'scaffold/generate.mjs',
      topic: 'Project',
      alias: 'g',
      summary: 'Add an application or a component to the project.',
      about: 'It refuses to overwrite a file.',
      refusalCode: 'scaffold/usage',
      commands: {
        app: {
          summary: 'Add an application to the project.',
          arguments: { name: { reported: true, help: "The application's directory." } },
          flags: { json: FINDINGS },
        },
        component: {
          alias: 'c',
          summary: 'Add a component module and its template.',
          about: 'It refuses a tag the application already defines.',
          arguments: {
            tag: {
              reported: true,
              help:
                'The tag, such as `user-card`. The files go to `src/components/` of the application, and ' +
                '`pages/users-page` puts them in `src/pages/`.',
            },
          },
          flags: {
            app: APP,
            styles: { type: 'switch', help: 'Add a stylesheet that is scoped to the tag.' },
            json: FINDINGS,
          },
        },
      },
    },

    serve: {
      module: 'dev/serve.mjs',
      topic: 'Development',
      alias: 's',
      summary: 'Serve the source of one application, and update open pages after an edit.',
      about:
        'The library, the components and the application share one origin, with history fallback. So do the ' +
        'npm packages the import map names under `/npm/`. A failure in the page is printed with its code.',
      flags: {
        app: APP,
        port: { type: 'number', value: '<n>', range: PORT, default: 8000, help: 'The port. `0` takes a free one.' },
        host: {
          type: 'text',
          value: '<address>',
          default: '127.0.0.1',
          help: 'The address to listen on. `0.0.0.0` lets a phone on the network reach it.',
        },
        'allowed-host': {
          type: 'text',
          value: '<hostname>',
          repeats: true,
          help: 'Answer to a hostname beyond `localhost` and IP addresses, such as one in `/etc/hosts`.',
        },
        proxy: PROXY,
        'no-watch': { type: 'switch', help: "Don't watch the files. An open page then keeps what it loaded." },
        open: { type: 'switch', help: 'Open the application in the default browser.' },
      },
    },

    model: {
      module: 'project-model/index.mjs',
      topic: 'Development',
      summary: 'Print what the tools know about an application.',
      about: 'Without a flag it counts the elements, templates and globals that static discovery sees.',
      flags: {
        app: APP,
        element: {
          type: 'text',
          value: '<tag>',
          excludes: ['json', 'custom-elements'],
          help: 'Describe one element and what it depends on.',
        },
        json: {
          type: 'switch',
          excludes: ['custom-elements'],
          help: 'Print the whole model. `schemaVersion` changes when its shape does.',
        },
        'custom-elements': {
          type: 'switch',
          help: "Print the application's own elements as a Custom Elements Manifest.",
        },
      },
    },

    check: {
      module: 'checks/index.mjs',
      topic: 'Checks',
      summary: 'Check the project and report every finding at once.',
      about: '`types` and `templates` need a `tsconfig.json` at the project root.',
      refusalCode: 'check/usage',
      arguments: {
        subject: {
          optional: true,
          repeats: true,
          reported: true,
          help: 'What to check. Without one the command checks everything.',
          choices: {
            project: 'reads element declarations, `uses` lists, duplicate tags and stylesheets',
            types: 'typechecks the JavaScript as `tsc --noEmit` does',
            templates: 'typechecks every template against the types of the JavaScript',
            importmap: 'compares the inline import map with the installed library, and prints the hash a CSP has to allow',
            messages: 'looks up every message the source names in the bundles the application ships',
          },
        },
      },
      flags: {
        app: {
          type: 'text',
          value: '<name>',
          help: 'Check this application. Without the flag the command checks every one.',
        },
        write: {
          type: 'switch',
          help:
            'Add each missing message key to the bundle that should hold it, with the key as its message. It ' +
            'goes with the subject `messages` and no other.',
        },
        codes: {
          type: 'switch',
          excludes: ['app', 'write'],
          help: 'Print every code a check reports and what it means, and check nothing.',
        },
        json: FINDINGS,
      },
    },

    build: {
      module: 'delivery/build.mjs',
      topic: 'Delivery',
      alias: 'b',
      summary: 'Build the production artifact of one application.',
      about:
        'The artifact holds minified files with hashed names, one HTML document that pins a sha384 for ' +
        'each module, and `artifact.json`, which describes all of it. `index.csr.html` answers every URL ' +
        'that has no document of its own. The build needs a Git commit.\n\n' +
        'One command builds a shell, a Remote with `--remote`, or a composition with `--compose-from`.',
      flags: {
        app: APP,
        out: {
          type: 'text',
          value: '<dir>',
          help:
            'Where the artifact goes, which is `dist/<app>` unless given. The build replaces only a directory ' +
            'that a build wrote.',
        },
        force: {
          type: 'switch',
          help: 'Replace any other directory too, except one that holds the project or the home directory.',
        },
        templates: {
          type: 'choice',
          default: 'split',
          excludes: ['compose-from'],
          help: 'How the minified templates reach the browser.',
          choices: {
            split: "starts each chunk's templates beside its code",
            'split-lazy': 'lets each component fetch its own',
            bundle: 'adds one JSON file with all of them, which startup reads',
          },
        },
        worker: {
          type: 'choice',
          default: 'cache',
          excludes: ['remote', 'compose-from'],
          help: 'What `sw.js` does.',
          choices: {
            cache: 'keeps the application for a visitor who is offline',
            retire: 'removes every worker that an earlier build installed',
          },
        },
        prerender: {
          type: 'text',
          value: '<route>',
          repeats: true,
          excludes: ['remote', 'compose-from'],
          help: 'Render this route and ship its document beside the fallback.',
        },
        pages: {
          type: 'switch',
          excludes: ['remote', 'compose-from'],
          help: 'Render every page that the routes list with `pages`.',
        },
        proxy: { ...READ_PROXY, needs: ['prerender', 'pages'] },
        renderer: { ...DRAWN, needs: ['prerender', 'pages'] },
        concurrency: {
          type: 'number',
          value: '<n>',
          range: [1, 99],
          needs: ['prerender', 'pages'],
          help:
            'How many routes Chrome renders at once. It is four unless given, or one for each core on a ' +
            'machine with fewer. Node renders one at a time.',
        },
        remote: {
          type: 'text',
          value: '<name>',
          excludes: ['compose-from'],
          help: "Build one Remote of the application's manifest.",
        },
        base: {
          type: 'text',
          value: '<path>',
          needs: ['remote'],
          help: 'The versioned path the Remote is published under, such as `/remotes/billing/1.4.0/`.',
        },
        'remote-report': {
          type: 'text',
          value: '<file>',
          repeats: true,
          excludes: ['remote'],
          help:
            "A Remote the shell mounts, by the `artifact.json` of its build. With `--compose-from` it is the " +
            "`release.json` of the Remote's release.",
        },
        'compose-from': {
          type: 'text',
          value: '<dir>',
          needs: ['out'],
          help: 'Put Remotes into a shell that is already built, without building it again.',
        },
      },
    },

    preview: {
      module: 'server/preview.mjs',
      topic: 'Delivery',
      summary: 'Serve a built artifact on this machine, as a production host does.',
      about:
        "Each file gets its cache policy, each document its content security policy, and each route its own " +
        'document.',
      flags: {
        artifact: { type: 'text', value: '<dir>', required: true, help: 'The directory `srl build` wrote.' },
        port: { type: 'number', value: '<n>', range: PORT, default: 4173, help: 'The port. `0` takes a free one.' },
        host: {
          type: 'text',
          value: '<address>',
          default: '127.0.0.1',
          help: 'The address to listen on. `0.0.0.0` lets a phone on the network reach it.',
        },
        proxy: PROXY,
        render: {
          type: 'switch',
          help:
            'Render a page for each URL no file has, as a Node server does in production. It is experimental. ' +
            'Without it such a URL gets the fallback.',
        },
        'remote-report': {
          type: 'text',
          value: '<file>',
          repeats: true,
          help: 'Also serve a Remote the application mounts, by the `artifact.json` of its build.',
        },
      },
    },

    prerender: {
      module: 'delivery/refresh-documents.mjs',
      topic: 'Delivery',
      summary: 'Render routes of a finished build again, so a document follows an edit without a deploy.',
      about:
        "The artifact isn't changed. A route that fails keeps its document, the others are written, and the " +
        'command exits 1.',
      anyOf: ['route', 'pages'],
      flags: {
        artifact: { type: 'text', value: '<dir>', required: true, help: 'The directory `srl build` wrote.' },
        out: {
          type: 'text',
          value: '<dir>',
          required: true,
          help: 'The directory a server answers from, which must hold the same build.',
        },
        route: {
          type: 'text',
          value: '<route>',
          repeats: true,
          help: 'Render this route. `--pages` never removes its document.',
        },
        pages: {
          type: 'switch',
          needs: ['record'],
          help:
            "Render every page on the application's own list, add the pages that joined it, and remove the " +
            'documents of those that left.',
        },
        record: {
          type: 'text',
          value: '<file>',
          help: 'Keep what each page read in this file, and leave a route alone when its reads answer as before.',
        },
        proxy: READ_PROXY,
        renderer: DRAWN,
        concurrency: {
          type: 'number',
          value: '<n>',
          range: [1, 99],
          default: 1,
          help: 'How many routes Chrome renders at once. Node renders one at a time.',
        },
        json: { type: 'switch', help: 'Print each route with its file, why it rendered, and its error.' },
      },
    },

    pages: {
      module: 'delivery/list-pages.mjs',
      topic: 'Delivery',
      summary: 'Print the pages a finished build has, as its routes list them with `pages`.',
      about: 'It prints nothing and exits 1 when a list fails.',
      flags: {
        artifact: { type: 'text', value: '<dir>', required: true, help: 'The directory `srl build` wrote.' },
        proxy: READ_PROXY,
        renderer: ASKED,
        json: {
          type: 'switch',
          help: "Print each page's route, its params and its route's pattern, for a sitemap or a script.",
        },
      },
    },

    templates: {
      module: 'delivery/bundle-templates.mjs',
      topic: 'Delivery',
      summary: "Write an application's `templates.json`, for a deployment with no build step.",
      flags: { app: APP },
    },

    importmap: {
      module: 'package/interface.mjs',
      topic: 'Delivery',
      summary: 'Print the import map an application pastes into its `index.html`.',
      flags: {
        write: { type: 'switch', help: "Write it to the library's own `importmap.json` instead." },
      },
    },

    release: {
      module: 'delivery/release.mjs',
      topic: 'Release',
      summary: 'Stage a verified artifact as a release, for a host that serves files.',
      flags: {
        artifact: { type: 'text', value: '<dir>', required: true, help: 'The directory `srl build` wrote.' },
        out: { type: 'text', value: '<dir>', required: true, help: 'The directory to stage the release in.' },
        'remote-root': {
          type: 'text',
          value: '<path>',
          required: true,
          help: 'The absolute path of the release root on the host, such as `/srv/www/example.com`.',
        },
        experimental: EXPERIMENTAL,
      },
    },

    'remote-release': {
      module: 'delivery/remote-release.mjs',
      topic: 'Release',
      summary: "Stage, activate or prune the releases of a Remote's artifact.",
      commands: {
        prepare: {
          summary: "Stage a Remote's verified artifact as a release.",
          flags: {
            artifact: {
              type: 'text',
              value: '<dir>',
              required: true,
              help: 'The directory `srl build --remote` wrote.',
            },
            out: { type: 'text', value: '<dir>', required: true, help: 'The directory to stage the release in.' },
            experimental: EXPERIMENTAL,
          },
        },
        activate: {
          summary: 'Select the release of a Remote that a host serves.',
          arguments: {
            'release-root': { help: 'The directory that holds the releases.' },
            'public-root': { help: 'The directory the host serves.' },
            'release-id': { help: 'The release to select.' },
          },
        },
        retention: {
          summary: 'Print which releases of a Remote the host no longer needs.',
          arguments: {
            'release-root': { help: 'The directory that holds the releases.' },
            'public-root': { help: 'The directory the host serves.' },
          },
          flags: { apply: { type: 'switch', help: 'Delete them.' } },
        },
      },
    },

    'verify-release': {
      module: 'delivery/verify-release.mjs',
      topic: 'Release',
      summary: 'Compare a staged or published release with its own report.',
      arguments: {
        'release-dir': { help: "The release's directory, which holds its `release.json`." },
        'asset-dir': { help: 'The directory of the files that releases share.' },
      },
    },

    'verify-http': {
      module: 'delivery/verify-http.mjs',
      topic: 'Release',
      summary: 'Compare a running host with the artifact it serves.',
      arguments: {
        'artifact-dir': { help: 'The directory `srl build` wrote.' },
        origin: { help: 'The host, such as `https://example.com`.' },
      },
      flags: {
        refreshed: { type: 'switch', help: 'Accept a document that `srl prerender` wrote after the build.' },
        rendered: {
          type: 'switch',
          help: 'Expect a page of its own for each URL no file has, from a host that renders pages.',
        },
        pages: {
          type: 'switch',
          needs: ['refreshed'],
          help:
            'Ask the application for its list, and check that the host has a document for each page on it ' +
            'and none for a page that left.',
        },
        proxy: { ...READ_PROXY, needs: ['pages'] },
        renderer: { ...ASKED, needs: ['pages'] },
      },
    },

    activate: {
      module: 'delivery/activate-release.mjs',
      topic: 'Release',
      summary: 'Select the release a host serves.',
      arguments: {
        'release-root': { help: 'The directory that holds the releases.' },
        'release-id': { help: 'The release to select.' },
      },
    },

    retention: {
      module: 'delivery/retention.mjs',
      topic: 'Release',
      summary: 'Print which releases and files a host no longer needs.',
      arguments: { 'release-root': { help: 'The directory that holds the releases.' } },
      flags: { apply: { type: 'switch', help: 'Delete them.' } },
    },

    'language-server': {
      module: 'language-server/server.mjs',
      topic: 'Integration',
      summary: 'Run the language server over stdio, for an editor.',
      about: 'VS Code, WebStorm and any editor with a generic LSP client use it.',
      flags: {
        stdio: {
          type: 'switch',
          help: 'Many LSP clients pass this flag. It changes nothing, because stdio is the one transport.',
        },
        clientProcessId: {
          type: 'text',
          value: '<pid>',
          help: 'Some LSP clients pass this flag. It changes nothing, because the server ends with its input.',
        },
      },
    },

    mcp: {
      module: 'mcp/server.mjs',
      topic: 'Integration',
      summary: 'Run a Model Context Protocol server over stdio, for an agent.',
      about: 'Its tools are `check`, `codes`, `elements`, `element` and `docs`.',
    },

    layout: {
      module: 'layout.mjs',
      topic: 'Integration',
      summary: "Print a fact about the project's directories, for a script that can't import it.",
      anyOf: ['deploy-pairs', 'apps'],
      flags: {
        'deploy-pairs': {
          type: 'switch',
          excludes: ['apps'],
          help: 'Print each directory the library mounts and the path it deploys to, one pair a line.',
        },
        apps: { type: 'switch', help: 'Print the name of each application, one a line.' },
      },
    },
  })
);
