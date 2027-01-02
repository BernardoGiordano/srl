# Development and production delivery

The development server runs the source files directly. The production build
creates a verified artifact from the same application.

```bash
npx --no-install srl serve --app web --open
npx --no-install srl build --app web
```

The dev server serves the application, `/lib/`, `/components/` and the
[npm packages](#browser-packages-from-npm) the application maps on one origin,
supports history fallback, and sends updates to open pages. In this
repository, `npm start` serves the example and `npm run build -- --app example`
builds it. The example's Node server also serves its API and sign-in routes.

The dev server binds 127.0.0.1 and answers only requests addressed to
`localhost`, `*.localhost` or an IP address. `--host 0.0.0.0` opens it to the
network, and `--allowed-host <hostname>` adds a name such as one from
`/etc/hosts`. Both are for a network you trust.

## A command's flags

[The command reference](../reference/commands.md) lists every command and what it takes, and
`srl <command> --help` prints the same and does nothing else. A value follows its flag after
a space or an equals sign, so `--prerender /` and `--prerender=/` mean the same.

A command reads its whole command line before it does anything else. It exits 1, names the
argument and does nothing in each of these cases.

- It doesn't know a flag. The message suggests the nearest one it knows.
- A flag has no value, or a value the flag doesn't take.
- An argument belongs to no flag.
- A flag has no effect beside the others. `srl build` refuses `--renderer` without
  `--prerender` or `--pages`, `--base` without `--remote`, and `--worker` with `--remote`.

## Where a build writes

`srl build` writes `dist/<app>` by default, and `--out <dir>` names another
directory. The build replaces that directory only when it is new, empty, or
holds the `artifact.json` a previous build wrote. `--force` replaces any other
directory, but never one that holds the project or your home directory.

```bash
npx --no-install srl build --app web --out /tmp/web
npx --no-install srl build --app web --out build/web --force
```

Every file the build writes stays inside its output directory, and a symbolic
link in the tree can't carry a write out of it. A component tag or locale URL
that would name a path outside it fails the build. ADR-0132.

## Templates in a built artifact

The build emits minified, hash-named template files. A component loads its
template when its code runs. The `--templates` option controls what the
manifest announces before that point.

| Mode | Manifest | Loading |
|---|---|---|
| `split` (default) | `templateGroups` | Starts entry templates at startup and starts each later group with its code chunk. |
| `split-lazy` | Empty `templateFiles` | Discovers each template when its component runs. |
| `bundle` | `templateBundle` | Fetches one bundle and seeds the cache before mounting. |

```bash
npx --no-install srl build --app web
npx --no-install srl build --app web --templates split-lazy
npx --no-install srl build --app web --templates bundle
```

`split` avoids serial template requests within a code chunk. It starts only
the entry group's markup before the first route; a guarded route's templates
wait until its chunk loads. `split-lazy` transfers the least markup for a
visitor who opens few screens, with more request latency. `bundle` makes one
request but refetches the whole bundle when any template changes. The
[template guide](templates.md#loading-and-caching) explains runtime caching.

Every mode still emits individual immutable template files. The build checks
that minification leaves each template's parsed structure intact. A template
the build's HTML parser reads differently from a current browser, such as a
`<select>` holding a `<button>`, ships unminified.
`srl templates --app web` writes a separate authored-byte bundle for a
deployment that skips the production build. It prints the bundle's pin, which
the application's import map must carry, because admission refuses a bundle the
page doesn't pin.

## Templates in development

Development has no code chunks. Its server builds a flat `templateFiles`
list from the project model and starts those requests during startup. A
remote's templates are announced by that remote's entry after its guard runs.

Responses use `Cache-Control: no-cache` and ETags. A reload can reuse unchanged
files after revalidation. The development update session sends a saved file's
browser URL to open pages. Template edits revise mounted components, component
style edits replace their rules, and linked stylesheet edits swap their links.
Other edits reload the page. A reconnecting page receives missed edits or a
reload after the server restarts.

A bare `python3 -m http.server` cannot mount the application and library at
their required paths on one origin. The CLI dev server and the example backend
both use `cli/origin/` for that mapping.

## Styles in development

Development compiles Tailwind in the page, and the build compiles
`src/app.css` with the Tailwind CLI. An empty input block that names the
stylesheet lets one file serve both.

```html
<style type="text/tailwindcss" data-source="src/app.css"></style>
```

`srl serve` fills the block with that file when it sends the page. It inlines
relative imports inside the application and drops the rest: `@import
'tailwindcss'`, which the browser compiler adds itself, imports from outside the
application, and `@source` paths, because the browser compiler scans the page.
Editing the file reloads the page. ADR-0137.

## Browser packages from npm

An application can import a package it installs. Install the package, then name its
browser file in the import map, under `/npm/<package>/`.

```bash
npm install --save-dev --save-exact html2canvas-pro
```

```json
"html2canvas-pro": "/npm/html2canvas-pro/dist/html2canvas-pro.esm.js"
```

```js
const { default: html2canvas } = await import('html2canvas-pro');
```

`srl serve` and the test runner serve the installed directory of each package the
import map names, and a page load picks up an edit to the map. Nothing else in
`node_modules` has a URL. `srl check importmap` reports a file that doesn't exist and a
package that isn't installed. The entry needs no integrity hash, because the lockfile
pins the package. ADR-0172.

- Map an ES module that runs in a browser without a bundler. Many packages ship one
  self-contained file under `dist/`. A bare import inside the file needs an import map
  entry of its own.
- The build resolves the package's name through its `exports`, so it can bundle a
  different file than development loads. Run `srl preview` on the artifact to test that
  file.
- Destructure a dynamic import, as above. The build then drops the exports nothing
  uses, and it keeps all of them for `const module = await import(…)`.
- `srl check types` reads the package's own declarations. If one names a type your
  program lacks, add its library to `lib` in `tsconfig.json`, such as
  `esnext.disposable`. `skipLibCheck` silences the error too, but it also stops checking
  the `.d.ts` files you wrote.
- An update to the package doesn't reload an open page. Reload it yourself.
- A host that serves the source without a build has to serve `/npm/<package>/` too.

A copy in the application's directory, such as `web/vendor/`, works as well. Keep one
when a package ships no file a browser can load, or when you changed the file.

## What the entry document may link

The build hashes and pins every stylesheet it compiles. A stylesheet on another
`https:` origin, such as a web font service's, stays when it carries the author's own
pin, and the build refuses it otherwise. ADR-0139.

```html
<link
  rel="stylesheet"
  href="https://api.fontshare.com/v2/css?f[]=satoshi@700,500,400&display=swap"
  integrity="sha384-…"
  crossorigin="anonymous"
/>
```

An application icon named with `<link rel="icon">` is emitted as a hash-named
asset. Without one the build adds an empty icon, so no request for `/favicon.ico`
fails.

The collection's `/components/style.css` and the palette are optional, for an
application that renders none of the collection, and so is the manifest's `i18n`
section. ADR-0138.

A built document can't load a file only the development server has. The build fails when
a script, stylesheet, image or inline script in any document names `/src/`, `/lib/` or
the collection's stylesheets, and the message names the document and the path. A page's
text, code samples and links may name them.
[ADR-0159](../adr/0159-a-refreshed-document-is-verified-by-what-it-runs.md) records the
rule.

## Entry document and worker

The production build adds a manifest preload and modulepreload hints for the
entry graph and root component. Each hint uses the same integrity digest as
the module request. Hints move transfer earlier without changing evaluation
order or the startup steps.

```html
<link rel="preload" href="/app.manifest.json" as="fetch" crossorigin>
<link rel="modulepreload" href="/assets/app-root-BetDmK3e.js"
      crossorigin integrity="sha384-…">
```

The build puts the application's small startup modules in one chunk named
`startup`. It holds what the entry module imports statically, such as services.
The library keeps its own chunk, and so does any module over 10 KB of source.
Changing one service makes a returning visitor download that chunk again.
[ADR-0156](../adr/0156-small-startup-modules-share-a-chunk.md) has the
measurements.

The build also generates `public/sw.js` from the artifact report. It
precaches the fallback document, the entry graph and its templates, each file
fetched against its import-map pin. Hash-named assets use cache-first, and the
worker stores a response only when its request carried integrity. Fixed URLs
use network-first with an offline fallback. The worker leaves remote assets to
their own deployer.

Navigations go to the network first, through navigation preload. The worker
keeps each document a navigation brings, and its install keeps the page that
registered it. Offline, a page the visitor loaded opens from that copy, and
any other path gets the fallback.
[ADR-0154](../adr/0154-the-worker-keeps-the-pages-a-visitor-opens.md) records
why route documents are not precached.

An application opts into registration after startup.

```js
import { registerServiceWorker } from '@srljs/core';

await startApplication({ /* … */ });
void registerServiceWorker();
```

Registration waits for the page to load and startup to end. When the
application attaches a router, it also waits for the first navigation to
settle, so the install never competes with the first view. An application
that attaches its router after its first render passes `after`, a promise
registration waits for instead.

A startup hook or the root module may call it too. What registration waits for
then depends on what the hook does with the promise.

| The hook | Registration waits for |
|---|---|
| Calls it and ignores the promise | The first view, as above |
| Awaits it, returns it or chains on it | The page to load |

Call it after startup when you can, because a hook that awaits it holds the
first view until the page has loaded. A route guard or resolver must not await
it without `after`, because the first navigation would wait for itself.

Registering the worker extends the page's trust to `sw.js`. Import-map pins
cover module and fetch requests, but the browser loads a worker script outside
the import map, and registration has no integrity option. Hashing `sw.js`
before registering would not help, because the browser fetches it again to
install it. A registered worker can answer every request on its scope, so
deploy and protect `sw.js` exactly as you protect the documents. Leave
registration off where an attacker could change a static response. Nothing
in `app.manifest.json` registers a worker or changes its URL. Only the
application's own call does.

The worker does not call `skipWaiting()`, so an older tab keeps a worker
matched to its modules. `watchRelease()` reads `build.json` at navigation
commit boundaries and sets `releaseChanged` when the origin serves a new
release. The application decides how to tell the user.

To retire every installed worker, build with `--worker retire` and deploy
that artifact. Its `sw.js` skips waiting, deletes the application's caches,
unregisters and sends every request to the network. Browsers check the worker
script on each navigation, so open tabs switch over without a reload. Deploy a
normal build again when the origin is trusted.

```bash
npx srl build --worker retire
```

## Serving the artifact

A server answers from `public/`. Each route's document is where a directory index
finds it, so `/` is `index.html` and `/about` is `about/index.html`. The fallback is
`index.csr.html`, an empty page that starts the application on any URL. The host
answers every navigation no file has with it.

A build that doesn't prerender `/` writes a copy of the fallback to `index.html`. Don't
answer unknown paths with `index.html`. Once `/` is prerendered, that would show the home
page at every URL that has no document.
[ADR-0158](../adr/0158-the-fallback-has-its-own-file.md) records the split, and
[Upgrading](upgrading.md#the-hosts-rewrite) has a rule that also serves a release
srl 1.2 built.

A host owes each response what `artifact.json` says of it.

| The request | The host sends |
|---|---|
| Any file | The `Cache-Control` that `cache` gives the file's class |
| Every document, the fallback included | `Content-Security-Policy`, from `security.csp` |
| A file that doesn't exist, such as `/assets/missing.js` or `/artifact.json` | 404 |

### On your machine

`srl preview` serves a built artifact by these rules, at `http://localhost:4173`.

```bash
npx srl preview --artifact dist/web --proxy /api/=http://127.0.0.1:8001
```

- `--proxy` is the flag `srl serve` takes, and `--port` and `--host` work as they do there.
- `--render` renders a page for each URL no file has, as
  [a server does](rendering.md#rendering-on-a-server). Without it such a URL gets the fallback.
- `--remote-report <file>` also serves a Remote the application mounts. It takes the
  `artifact.json` you gave the build.
- It has no flag for `threads`, `queue` and `memory`, which size [a server](#in-node) for its
  visitors. A preview has one visitor.

### In Node

`serveArtifact` is the same host for production. This is a whole server.

```js
import { serveArtifact } from '@srljs/cli/server/host.mjs';

const site = await serveArtifact({
  artifactRoot: 'dist/web',
  origin: 'https://example.com',
  upstreams: ['/api/=http://127.0.0.1:8001'],
  port: 8080,
});

process.once('SIGTERM', () => void site.close());
```

| Option | What it is |
|---|---|
| `artifactRoot` | The whole artifact, with its `artifact.json`. |
| `origin` | The site's public origin. The host answers for its hostname, for `localhost` and for an IP address, and refuses any other `Host` with a 403. |
| `allowedHosts` | More hostnames it answers for, such as `['www.example.com']`. |
| `upstreams` | Prefixes that go to a backend, as `--proxy` names them. Every method, cookie, stream and WebSocket passes unchanged, and only `Host` is rewritten. |
| `servedDir` | The directory `srl prerender --out` writes, when you [refresh documents](rendering.md#after-an-edit). Without it the files come from the artifact's `public/`. |
| `remotes` | The artifact of each Remote, which is served under its own base. |
| `render`, `timeout`, `threads`, `queue`, `memory` | [Rendering on a server](rendering.md#rendering-on-a-server), which is experimental. |
| `port`, `host` | Where it listens. `host` is `127.0.0.1` unless given, so a container needs `0.0.0.0`. |
| `grace` | How many milliseconds `close()` gives the answers under way, 5000 unless given. |

- Put a proxy in front that ends TLS and compresses. The host speaks plain HTTP/1.1 and sends
  every file as it is.
- Restart it with each deploy, because it reads `artifact.json` once. A document
  `srl prerender` writes is served without a restart.
- It needs `@srljs/cli` on the server, where a production install
  [leaves it out](#what-the-server-needs-installed) until you move it to `dependencies`.
- Add the server's file to `include` in `tsconfig.json`, and `srl check` checks it too. `srl
  new` names only the application there.
- It answers a `Range` request with the whole file, which a video player may refuse. Serve
  video from a backend or the proxy.
- A backend reads `X-Forwarded-For` as the visitor sent it, unless the proxy in front writes
  that header.

The module is new in 1.3 and stable as shown. It is experimental with `render: true`.
[ADR-0164](../adr/0164-one-module-hosts-an-artifact.md) records the host.

#### What the server needs installed

`srl new` lists `@srljs/cli` under `devDependencies`, because an application on a file server
needs it only to build. `npm ci --omit=dev` leaves it out, and your own server then stops as it
starts, with `Cannot find package '@srljs/cli'`. There are two ways to have it there.

It also brings the build's tools, mostly TypeScript and Vite. A server runs neither, so the
second way leaves them behind.

| On the server | Size | How |
|---|---|---|
| The whole install | About 70 MB | Move `@srljs/cli` to `dependencies` at the same version and run `npm install`. Then `npm ci --omit=dev` installs it. |
| `@srljs/cli`, `@srljs/core` and `parse5` | About 7 MB | Copy the three from the install that built the artifact. |

The copy fits a server that imports nothing else. It is enough for `serveArtifact`, with
`render` too, and for `srl prerender` and `srl pages` with `--renderer node`. This one is for
npm's layout, where pnpm keeps links instead.

```bash
mkdir -p deploy/node_modules/@srljs
cp -R node_modules/@srljs/cli node_modules/@srljs/core deploy/node_modules/@srljs/
cp -R node_modules/parse5 deploy/node_modules/
cp -R package.json server.mjs dist deploy/
```

### In nginx

nginx knows nothing of the artifact, so its configuration repeats what `artifact.json` says.
This rule sets all of it. Print the policy and put it in place of the sample's.

```bash
node -p "JSON.parse(fs.readFileSync('dist/web/artifact.json')).security.csp"
```

```nginx
map $uri $artifact_cache {
    ~^/assets/  "public, max-age=31536000, immutable";  # cache.immutable
    default     "private, no-cache";                    # cache.revalidate
}
map $sent_http_content_type $artifact_csp {
    ~^text/html  "default-src 'self'; …";               # security.csp
}

server {
    root /srv/site;

    location / {
        try_files $uri $uri/index.html /index.csr.html;
        add_header Cache-Control $artifact_cache;
        add_header Content-Security-Policy $artifact_csp;
    }
    location ~ \.(?:js|json|md)$ {
        try_files $uri =404;
        add_header Cache-Control $artifact_cache;
    }
    location ^~ /api/ {
        proxy_pass http://127.0.0.1:8001;
    }
}
```

- The policy holds the hash of the import map, so each build writes a new one. Write this
  file in the deploy.
- The second `location` keeps a missing module a 404. Without it the browser gets the
  fallback's HTML in place of a script.
- `^~` keeps an API path that ends in `.json` out of that `location`.

### Checking a host

`verify-http` compares a running host with the artifact. It checks each file's bytes and
`Cache-Control`, the CSP on every document, that each route answers with its own
document, and that an unknown path answers with the fallback.

```bash
npx srl verify-http dist/web https://example.com
```

- `--refreshed` is for a host that runs `srl prerender` after an edit, whose documents the
  artifact never saw. It admits a route's document that runs the build's scripts and pins and
  holds a render, and lists the routes that differ.
  [ADR-0159](../adr/0159-a-refreshed-document-is-verified-by-what-it-runs.md) records the
  rule.
- `--pages`, with `--refreshed`, is for a host whose refreshes follow the application's
  [list of pages](rendering.md#pages-on-a-list). It asks the application for the list, through
  the `--proxy` you give it. Each page on the list must have a document, and a page that left it
  must have none. The result lists the pages refreshes `added` and `withdrawn`.
- `--rendered` is for a host that renders pages. An unknown path must then answer with a page
  of this build, and so must `/` unless you prerender it. The result prints their status, so
  you see whether an unknown path is a 404.

## Prerendering and server rendering

`srl build` can also write a route's page as HTML, `srl prerender` can write it again after
an edit, and a Node server can render one for each request. [Rendering](rendering.md) says
when each fits, how to host it, and what `--prerender`, `--pages`, `--proxy`, `--renderer` and
`--concurrency` do.

## The pin table

The integrity block of the production import map pins every byte the page
runs: chunks, templates, the template bundle, locale files, the stylesheet and
every composed remote asset. Every loader fetches under its pin, so a changed
file fails its request. Admission refuses a manifest that names a remote asset,
remote template, template bundle or locale file the map doesn't pin.
[ADR-0129](../adr/0129-one-pin-table-for-every-byte-the-page-runs.md) records
the rule.

Under source delivery, an Element declared with `styles: true` fetches its sibling
`.css` under the page's pin before defining its tag. `npm run verify` requires matching
pins for Element stylesheets owned by a source remote, including imported modules
outside its entry directory. Update those pins when changing remote CSS. Unpinned local
shell Element stylesheets keep their development behavior.

Browsers apply import-map pins only to modules, and some engines ignore them.
Before the first remote loads, the runtime imports two control modules from
fixed data URLs whose pins match their bytes. It then imports the same bytes
under the digest of zero bytes, which cannot match. Remotes load only when both
controls import and the mismatch is refused, which Chromium logs as one console
error. An engine that runs the mismatch runs no remotes, and the error names the
engine. Any other failure refuses remotes too, and the next remote retries the
check. The probe URLs and pins are part of the library's import-map fragment,
so `srl importmap` prints them.

## Example deployment

The live [Meridian demo](https://srl-example.santella.dev) serves readable
source. nginx serves the application, library, and components and proxies
`/auth` and `/api` to the Node process on the same hostname. The process
runs `example/server/server.mjs --api-only`, so it does not need the CLI
static adapter in the deployed tree. The workflow deploys after repository
checks pass.

## Publishing the packages

`source/` is published as `@srljs/core`; `cli/` is the separate toolchain
package. The core tarball serves two consumers.

| Consumer | Resolution | Files |
|---|---|---|
| Browser with an import map | Published import-map fragment | Source modules, components, and sibling templates. |
| Node or a bundler | Package `exports` | Generated core and component bundles with declarations. |

In this repository, run the package build and repository checks before
inspecting a tarball.

```bash
npm run package
npm run check
cd source && npm pack --dry-run
```

`source/dist/` is generated. An export marked `@internal` stays available
through its source module path but leaves the flat bundle namespace. The
package build checks that another bundle does not still import that name.

## Vendored dependencies

The browser loads committed Lit, signals, and development Tailwind files from
`source/lib/vendor/`. Their provenance and hashes live beside them.
Import-map integrity pins apply to these same-origin files in the browser.
This repository's `npm run vendor` checks the committed bytes, and its fetch
mode refuses a download whose hash differs from the recorded value.

## Third-party notices

The repository ships `source/lib/vendor/LICENSES.md` with its vendored code.
`npm run vendor` checks those notices against the pinned package licenses.
A production build writes `THIRD_PARTY_LICENSES.md` for code in its artifact,
including Tailwind CSS produced by the CLI. That file covers installed packages.
Code vendored into source keeps its notice in a legal comment, one that starts
with `/*!` or contains `@license` or `@preserve`, and the minified chunks keep
those comments. Each distribution therefore carries notices for the third-party
bytes it serves.

## Deployment checks

A strict CSP needs the hash of the inline import map and both local integrity-control
hashes in `script-src`. The controls use fixed data URLs to prove module integrity
without a network failure passing for enforcement. Their exact hashes admit only
the control bytes, so the policy needs no `data:` or `blob:` script source.
The build's CSP also sets `form-action 'self'` and `object-src 'none'`.
`srl check importmap` reports those hashes under `importmap/csp-hash`. When configuring nginx, set security
headers where all relevant responses inherit them; a `location` with its
own `add_header` directives can replace headers set at server level.

The production Tailwind input uses `source(none)` and explicit scan paths.
This keeps the vendored browser compiler out of the scan. Tailwind also scans
comments for class names, so examples of utility classes in source comments
can add unused CSS.

Class interpolation works for groups of Tailwind classes.
`classMap` keys pass through `DOMTokenList` and must each be one token.
