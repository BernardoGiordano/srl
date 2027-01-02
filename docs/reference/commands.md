# Commands

Generated from `cli/commands/table.mjs`, the table `srl` reads every command line against.
Regenerate with `npm run docs:write`. `npm run docs:check` fails when this page drifts from
the table.

`srl --help` lists the commands, and `srl <command> --help` prints what one of them takes.
These rules hold for each command.

- A value follows its flag after a space or an equals sign, so `--app web` and `--app=web`
  mean the same.
- A flag that repeats keeps every value. Any other flag keeps the last one when it is there
  twice.
- The command line is read before anything else happens. A flag the command doesn't know, a
  flag without its value, a word that belongs to no flag and a rule that is broken each end
  the command with exit code 1.
- `srl new`, `srl generate` and `srl check` print that refusal as a finding when `--json` is
  there.

Run a command from the project root, or name the root in `SRL_ROOT`.

<!-- generated:commands -->

## `srl new`

Write a new project with one application. The short form is `srl n`.

The project gets a `package.json` that pins the matching `@srljs/core` and `@srljs/cli`, with `dev`, `check`, `build`, `preview` and `test` scripts. It also gets a `.gitignore`, an `AGENTS.md`, a `tsconfig.json`, a `web-test-runner.config.mjs`, and an application with one route and one test. The command installs nothing.

```text
srl new <project> [options]
```

| Argument | What it is |
|---|---|
| `<project>` | The directory to write, which must not exist, and the package name. |

| Flag | What it does |
|---|---|
| `--app <name>` | The application's directory. The default is `web`. |
| `--json` | Print every finding as one JSON document, with its severity, code, message, file, line and column. |

## `srl generate`

Add an application or a component to the project. The short form is `srl g`.

It refuses to overwrite a file.

### `srl generate app`

Add an application to the project.

```text
srl generate app <name> [options]
```

| Argument | What it is |
|---|---|
| `<name>` | The application's directory. |

| Flag | What it does |
|---|---|
| `--json` | Print every finding as one JSON document, with its severity, code, message, file, line and column. |

### `srl generate component`

Add a component module and its template. The short form is `srl generate c`.

It refuses a tag the application already defines.

```text
srl generate component <tag> [options]
```

| Argument | What it is |
|---|---|
| `<tag>` | The tag, such as `user-card`. The files go to `src/components/` of the application, and `pages/users-page` puts them in `src/pages/`. |

| Flag | What it does |
|---|---|
| `--app <name>` | The application, which is a directory at the project root. `APP` names it too. A project with one application needs neither. |
| `--styles` | Add a stylesheet that is scoped to the tag. |
| `--json` | Print every finding as one JSON document, with its severity, code, message, file, line and column. |

## `srl serve`

Serve the source of one application, and update open pages after an edit. The short form is `srl s`.

The library, the components and the application share one origin, with history fallback. So do the npm packages the import map names under `/npm/`. A failure in the page is printed with its code.

```text
srl serve [options]
```

| Flag | What it does |
|---|---|
| `--app <name>` | The application, which is a directory at the project root. `APP` names it too. A project with one application needs neither. |
| `--port <n>` | The port. `0` takes a free one. The default is `8000`. |
| `--host <address>` | The address to listen on. `0.0.0.0` lets a phone on the network reach it. The default is `127.0.0.1`. |
| `--allowed-host <hostname>` | Answer to a hostname beyond `localhost` and IP addresses, such as one in `/etc/hosts`. It repeats. |
| `--proxy <prefix>=<origin>` | Forward a path prefix to a backend, such as `/api/=http://127.0.0.1:8001`, so a page and its API share one origin. It repeats. |
| `--no-watch` | Don't watch the files. An open page then keeps what it loaded. |
| `--open` | Open the application in the default browser. |

## `srl model`

Print what the tools know about an application.

Without a flag it counts the elements, templates and globals that static discovery sees.

```text
srl model [options]
```

| Flag | What it does |
|---|---|
| `--app <name>` | The application, which is a directory at the project root. `APP` names it too. A project with one application needs neither. |
| `--element <tag>` | Describe one element and what it depends on. It can't go with `--json` or `--custom-elements`. |
| `--json` | Print the whole model. `schemaVersion` changes when its shape does. It can't go with `--element` or `--custom-elements`. |
| `--custom-elements` | Print the application's own elements as a Custom Elements Manifest. It can't go with `--element` or `--json`. |

## `srl check`

Check the project and report every finding at once.

`types` and `templates` need a `tsconfig.json` at the project root.

```text
srl check [<subject>...] [options]
```

| Argument | What it is |
|---|---|
| `<subject>` | What to check. Without one the command checks everything. It repeats. `project` reads element declarations, `uses` lists, duplicate tags and stylesheets. `types` typechecks the JavaScript as `tsc --noEmit` does. `templates` typechecks every template against the types of the JavaScript. `importmap` compares the inline import map with the installed library, and prints the hash a CSP has to allow. `messages` looks up every message the source names in the bundles the application ships. |

| Flag | What it does |
|---|---|
| `--app <name>` | Check this application. Without the flag the command checks every one. It can't go with `--codes`. |
| `--write` | Add each missing message key to the bundle that should hold it, with the key as its message. It goes with the subject `messages` and no other. It can't go with `--codes`. |
| `--codes` | Print every code a check reports and what it means, and check nothing. It can't go with `--app` or `--write`. |
| `--json` | Print every finding as one JSON document, with its severity, code, message, file, line and column. |

## `srl build`

Build the production artifact of one application. The short form is `srl b`.

The artifact holds minified files with hashed names, one HTML document that pins a sha384 for each module, and `artifact.json`, which describes all of it. `index.csr.html` answers every URL that has no document of its own. The build needs a Git commit.

One command builds a shell, a Remote with `--remote`, or a composition with `--compose-from`.

```text
srl build [options]
```

| Flag | What it does |
|---|---|
| `--app <name>` | The application, which is a directory at the project root. `APP` names it too. A project with one application needs neither. |
| `--out <dir>` | Where the artifact goes, which is `dist/<app>` unless given. The build replaces only a directory that a build wrote. |
| `--force` | Replace any other directory too, except one that holds the project or the home directory. |
| `--templates split\|split-lazy\|bundle` | How the minified templates reach the browser. The default is `split`. It can't go with `--compose-from`. `split` starts each chunk's templates beside its code. `split-lazy` lets each component fetch its own. `bundle` adds one JSON file with all of them, which startup reads. |
| `--worker cache\|retire` | What `sw.js` does. The default is `cache`. It can't go with `--remote` or `--compose-from`. `cache` keeps the application for a visitor who is offline. `retire` removes every worker that an earlier build installed. |
| `--prerender <route>` | Render this route and ship its document beside the fallback. It repeats. It can't go with `--remote` or `--compose-from`. |
| `--pages` | Render every page that the routes list with `pages`. It can't go with `--remote` or `--compose-from`. |
| `--proxy <prefix>=<origin>` | Forward the page's GET and HEAD requests under a prefix, such as `/api/=http://127.0.0.1:8001`. It repeats. It needs `--prerender` or `--pages`. |
| `--renderer chrome\|node` | What runs the pages. The default is `chrome`. It needs `--prerender` or `--pages`. `chrome` renders in headless Chrome. `node` renders without a browser. |
| `--concurrency <n>` | How many routes Chrome renders at once. It is four unless given, or one for each core on a machine with fewer. Node renders one at a time. It needs `--prerender` or `--pages`. |
| `--remote <name>` | Build one Remote of the application's manifest. It can't go with `--worker`, `--prerender`, `--pages`, `--remote-report` or `--compose-from`. |
| `--base <path>` | The versioned path the Remote is published under, such as `/remotes/billing/1.4.0/`. It needs `--remote`. |
| `--remote-report <file>` | A Remote the shell mounts, by the `artifact.json` of its build. With `--compose-from` it is the `release.json` of the Remote's release. It repeats. It can't go with `--remote`. |
| `--compose-from <dir>` | Put Remotes into a shell that is already built, without building it again. It needs `--out`. It can't go with `--templates`, `--worker`, `--prerender`, `--pages` or `--remote`. |

## `srl preview`

Serve a built artifact on this machine, as a production host does.

Each file gets its cache policy, each document its content security policy, and each route its own document.

```text
srl preview --artifact <dir> [options]
```

| Flag | What it does |
|---|---|
| `--artifact <dir>` | The directory `srl build` wrote. |
| `--port <n>` | The port. `0` takes a free one. The default is `4173`. |
| `--host <address>` | The address to listen on. `0.0.0.0` lets a phone on the network reach it. The default is `127.0.0.1`. |
| `--proxy <prefix>=<origin>` | Forward a path prefix to a backend, such as `/api/=http://127.0.0.1:8001`, so a page and its API share one origin. It repeats. |
| `--render` | Render a page for each URL no file has, as a Node server does in production. It is experimental. Without it such a URL gets the fallback. |
| `--remote-report <file>` | Also serve a Remote the application mounts, by the `artifact.json` of its build. It repeats. |

## `srl prerender`

Render routes of a finished build again, so a document follows an edit without a deploy.

The artifact isn't changed. A route that fails keeps its document, the others are written, and the command exits 1.

```text
srl prerender --artifact <dir> --out <dir> (--route <route>... | --pages) [options]
```

| Flag | What it does |
|---|---|
| `--artifact <dir>` | The directory `srl build` wrote. |
| `--out <dir>` | The directory a server answers from, which must hold the same build. |
| `--route <route>` | Render this route. `--pages` never removes its document. It repeats. |
| `--pages` | Render every page on the application's own list, add the pages that joined it, and remove the documents of those that left. It needs `--record`. |
| `--record <file>` | Keep what each page read in this file, and leave a route alone when its reads answer as before. |
| `--proxy <prefix>=<origin>` | Forward the page's GET and HEAD requests under a prefix, such as `/api/=http://127.0.0.1:8001`. It repeats. |
| `--renderer chrome\|node` | What runs the pages. The default is `chrome`. `chrome` renders in headless Chrome. `node` renders without a browser. |
| `--concurrency <n>` | How many routes Chrome renders at once. Node renders one at a time. The default is `1`. |
| `--json` | Print each route with its file, why it rendered, and its error. |

## `srl pages`

Print the pages a finished build has, as its routes list them with `pages`.

It prints nothing and exits 1 when a list fails.

```text
srl pages --artifact <dir> [options]
```

| Flag | What it does |
|---|---|
| `--artifact <dir>` | The directory `srl build` wrote. |
| `--proxy <prefix>=<origin>` | Forward the page's GET and HEAD requests under a prefix, such as `/api/=http://127.0.0.1:8001`. It repeats. |
| `--renderer chrome\|node` | What runs the application to ask it for its pages. The default is `node`. `chrome` renders in headless Chrome. `node` renders without a browser. |
| `--json` | Print each page's route, its params and its route's pattern, for a sitemap or a script. |

## `srl templates`

Write an application's `templates.json`, for a deployment with no build step.

```text
srl templates [options]
```

| Flag | What it does |
|---|---|
| `--app <name>` | The application, which is a directory at the project root. `APP` names it too. A project with one application needs neither. |

## `srl importmap`

Print the import map an application pastes into its `index.html`.

```text
srl importmap [options]
```

| Flag | What it does |
|---|---|
| `--write` | Write it to the library's own `importmap.json` instead. |

## `srl release`

Stage a verified artifact as a release, for a host that serves files.

```text
srl release --artifact <dir> --out <dir> --remote-root <path> [options]
```

| Flag | What it does |
|---|---|
| `--artifact <dir>` | The directory `srl build` wrote. |
| `--out <dir>` | The directory to stage the release in. |
| `--remote-root <path>` | The absolute path of the release root on the host, such as `/srv/www/example.com`. |
| `--experimental` | Accept an artifact whose report says it is experimental. |

## `srl remote-release`

Stage, activate or prune the releases of a Remote's artifact.

### `srl remote-release prepare`

Stage a Remote's verified artifact as a release.

```text
srl remote-release prepare --artifact <dir> --out <dir> [options]
```

| Flag | What it does |
|---|---|
| `--artifact <dir>` | The directory `srl build --remote` wrote. |
| `--out <dir>` | The directory to stage the release in. |
| `--experimental` | Accept an artifact whose report says it is experimental. |

### `srl remote-release activate`

Select the release of a Remote that a host serves.

```text
srl remote-release activate <release-root> <public-root> <release-id>
```

| Argument | What it is |
|---|---|
| `<release-root>` | The directory that holds the releases. |
| `<public-root>` | The directory the host serves. |
| `<release-id>` | The release to select. |

### `srl remote-release retention`

Print which releases of a Remote the host no longer needs.

```text
srl remote-release retention <release-root> <public-root> [options]
```

| Argument | What it is |
|---|---|
| `<release-root>` | The directory that holds the releases. |
| `<public-root>` | The directory the host serves. |

| Flag | What it does |
|---|---|
| `--apply` | Delete them. |

## `srl verify-release`

Compare a staged or published release with its own report.

```text
srl verify-release <release-dir> <asset-dir>
```

| Argument | What it is |
|---|---|
| `<release-dir>` | The release's directory, which holds its `release.json`. |
| `<asset-dir>` | The directory of the files that releases share. |

## `srl verify-http`

Compare a running host with the artifact it serves.

```text
srl verify-http <artifact-dir> <origin> [options]
```

| Argument | What it is |
|---|---|
| `<artifact-dir>` | The directory `srl build` wrote. |
| `<origin>` | The host, such as `https://example.com`. |

| Flag | What it does |
|---|---|
| `--refreshed` | Accept a document that `srl prerender` wrote after the build. |
| `--rendered` | Expect a page of its own for each URL no file has, from a host that renders pages. |
| `--pages` | Ask the application for its list, and check that the host has a document for each page on it and none for a page that left. It needs `--refreshed`. |
| `--proxy <prefix>=<origin>` | Forward the page's GET and HEAD requests under a prefix, such as `/api/=http://127.0.0.1:8001`. It repeats. It needs `--pages`. |
| `--renderer chrome\|node` | What runs the application to ask it for its pages. The default is `node`. It needs `--pages`. `chrome` renders in headless Chrome. `node` renders without a browser. |

## `srl activate`

Select the release a host serves.

```text
srl activate <release-root> <release-id>
```

| Argument | What it is |
|---|---|
| `<release-root>` | The directory that holds the releases. |
| `<release-id>` | The release to select. |

## `srl retention`

Print which releases and files a host no longer needs.

```text
srl retention <release-root> [options]
```

| Argument | What it is |
|---|---|
| `<release-root>` | The directory that holds the releases. |

| Flag | What it does |
|---|---|
| `--apply` | Delete them. |

## `srl language-server`

Run the language server over stdio, for an editor.

VS Code, WebStorm and any editor with a generic LSP client use it.

```text
srl language-server [options]
```

| Flag | What it does |
|---|---|
| `--stdio` | Many LSP clients pass this flag. It changes nothing, because stdio is the one transport. |
| `--clientProcessId <pid>` | Some LSP clients pass this flag. It changes nothing, because the server ends with its input. |

## `srl mcp`

Run a Model Context Protocol server over stdio, for an agent.

Its tools are `check`, `codes`, `elements`, `element` and `docs`.

```text
srl mcp
```

## `srl layout`

Print a fact about the project's directories, for a script that can't import it.

```text
srl layout (--deploy-pairs | --apps)
```

| Flag | What it does |
|---|---|
| `--deploy-pairs` | Print each directory the library mounts and the path it deploys to, one pair a line. It can't go with `--apps`. |
| `--apps` | Print the name of each application, one a line. It can't go with `--deploy-pairs`. |

<!-- /generated:commands -->
