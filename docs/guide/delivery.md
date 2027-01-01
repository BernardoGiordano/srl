# Development and production delivery

The development server runs the source files directly. The production build
creates a verified artifact from the same application.

```bash
npx --no-install srl serve --app web --open
npx --no-install srl build --app web
```

The dev server serves the application, `/lib/`, and `/components/` on one
origin, supports history fallback, and sends updates to open pages. In this
repository, `npm start` serves the example and `npm run build -- --app example`
builds it. The example's Node server also serves its API and sign-in routes.

The dev server binds 127.0.0.1 and answers only requests addressed to
`localhost`, `*.localhost` or an IP address. `--host 0.0.0.0` opens it to the
network, and `--allowed-host <hostname>` adds a name such as one from
`/etc/hosts`. Both are for a network you trust.

## The build's flags

`srl build --help` lists every flag and builds nothing. A value follows its flag after
a space or an equals sign, so `--prerender /` and `--prerender=/` mean the same.
`--prerender`, `--proxy` and `--remote-report` repeat. When another flag repeats, the
last value counts.

The build reads its flags before it does anything else. It exits 1 and writes nothing
when it meets a flag it doesn't know, a flag with no value, or an argument that belongs
to no flag.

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
rewrites every navigation no file answers to it.

```nginx
location / {
    try_files $uri $uri/index.html /index.csr.html;
}
```

A build that doesn't prerender `/` writes a copy of the fallback to `index.html`. Don't
rewrite unknown paths to `index.html`. Once `/` is prerendered, that would show the home
page at every URL that has no document.
[ADR-0158](../adr/0158-the-fallback-has-its-own-file.md) records the split, and
[Upgrading](upgrading.md#the-hosts-rewrite) has a rule that also serves a release
srl 1.2 built.

`verify-http` compares a running host with the artifact. It checks each file's bytes and
`Cache-Control`, the CSP on every document, that each route answers with its own
document, and that an unknown path answers with the fallback.

```bash
npx srl verify-http dist/web https://example.com
```

A host that runs `srl prerender` after an edit serves documents the artifact never saw.
Add `--refreshed` there. It admits a route's document that runs the build's scripts and
pins and holds a render, and lists the routes that differ.
[ADR-0159](../adr/0159-a-refreshed-document-is-verified-by-what-it-runs.md) records the
rule.

## Prerendered documents

`--prerender` renders a route in headless Chrome at build time and ships its
document beside the fallback. Give the flag once per route.

```bash
npx srl build --prerender / --prerender /about
```

The build seals the fallback first, because the page can't start without its
import map. It then serves the artifact, opens each route, waits for the
`srl:navigation` measure and for the render to settle, and writes
`public/<route>/index.html`. That document is the fallback with its
`<app-root>` filled and a head of its own, under the same import map.
When the application starts on it, the document stays on screen until the
entry navigation has its data. The router then keeps each routed view the
document carried, and each host replaces its earlier render once.
[ADR-0148](../adr/0148-the-build-gets-a-document-stage.md) records the stage,
and [ADR-0150](../adr/0150-the-entry-navigation-keeps-the-carried-chain.md)
the takeover.

A visitor can click and type before that. The library holds a click on a control that
isn't live yet and repeats it once its part of the page is, after it gives each changed
field its value back. Links and forms with an `action` work from the document alone.

A build loads each document it wrote once, as a first visit does, and prints a
`runtime/takeover` warning for each view or click the live page would drop. The usual
cause is a guard that sends the visitor elsewhere, or a `<main>` or `<x-route-outlet>`
inside a component that renders later than its host. The page still works. A field beacon
can read the same losses as `srl:takeover` User Timing marks.
[ADR-0161](../adr/0161-one-module-takes-a-carried-page-over.md) records the rules.

- The page reads the fallback's `<html lang>` as the visitor's language.
- Chrome reaches only the artifact and the upstreams `--proxy` names. A route
  whose resolvers read an API fails its navigation without one.
- The build fails for a path that isn't plain or whose first segment names a
  file the build emits.
- It also fails when a route redirects, its navigation fails, the page throws,
  the render holds a `<script>`, or nothing settles within 30 seconds. The other
  routes still render, so one build names every route that failed.
- A static host serves the document by its directory index
  ([Serving the artifact](#serving-the-artifact)).

`--proxy` takes the same `<prefix>=<origin>` as `srl serve`, repeatable, and
forwards the page's GET and HEAD requests under the prefix. Any other method
gets a 405, so a prerender never counts a visit or writes data. The build
reads what the upstream answers, so an upstream with real data gives a
document with real data.

```bash
npx srl build --prerender /projects --proxy /api/=http://127.0.0.1:8001
```

[ADR-0149](../adr/0149-one-forwarding-rule-for-the-dev-server-and-the-prerender.md)
records the shared rule.

A build renders four routes at once, or fewer on a machine with fewer cores, and
`srl prerender` renders one. `--concurrency <n>` changes either. More routes at once
help when the API is far away, and each one takes more memory.
[ADR-0160](../adr/0160-routes-render-at-once-in-tabs-they-reuse.md) has the
measurements.

### The document's head

The head holds the compiled stylesheet in a `<style>`, so the render paints from
the document alone. It also preloads what the page requested while it rendered,
at low priority. That covers the route's chunks, their templates and the locale
bundle, and no route declares any of it.

An API read is preloaded only when its response says `Vary: Cookie`, with
nothing else in `Vary` but `Origin` or `Accept-Encoding`. A preload sends the
cookie and no header your code adds, and the browser would still give its answer
to your request. So send `Vary: Cookie` on reads a cookie session decides, and
`Vary: Authorization` on reads a token decides.
[ADR-0153](../adr/0153-a-prerendered-document-has-its-own-head.md) records the
rule.

The head also carries the title and `<meta>` tags the router wrote for the
route ([The document head](routing.md#the-document-head)). Each one takes the
place of the fallback's tag of the same name and keeps the fallback's value in
`data-srl-head`, so a later navigation can give it back.
[ADR-0157](../adr/0157-a-route-writes-the-documents-head.md) records the head.

### After an edit

A document is as old as its build. `srl prerender` renders routes of a finished
build again, so a backend can follow an edit without a deploy.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog --route /blog/hello \
  --proxy /api/=http://127.0.0.1:8001
```

`--out` is the directory a server answers from. It must hold the same build as
the artifact, or the command refuses, because a document pins its own build's
files. The artifact is never written. A route the build didn't name is added.
A route that fails keeps its document, the routes that rendered are written, and
the command exits 1. Run one refresh at a time. To remove a document, delete its
`index.html`.
[ADR-0151](../adr/0151-a-document-is-rendered-again-after-its-build.md) records
the command.

`--record` names a file that keeps what each page read through an upstream, and
whether it read the clock. With a record, name every route after any edit. A
route whose reads answer as before keeps its document, and Chrome starts only
when some route has to render.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog --route /cv \
  --proxy /api/=http://127.0.0.1:8001 --record /srv/render-record.json --json
```

A route renders when the record has no render of it, its document is missing,
its page read the clock, or one of its reads answers differently. `--json`
prints each route with `rendered`, the reason, and an `error` that is null unless
its render failed. A route that failed keeps its record entry, so the next
refresh renders it again. The first refresh after a deploy renders every route,
because the record names the build it describes.
[ADR-0155](../adr/0155-a-refresh-renders-only-what-its-reads-changed.md)
records the rule.

### Without Chrome

`--renderer node` renders the routes in Node, for `srl build` and `srl prerender`. It
runs the same chunks over a DOM of the toolchain's own and writes the same documents. On
santella.dev's 54 routes it takes 2.5 s and 160 MB, and Chrome 4.9 s and 475 MB.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog \
  --proxy /api/=http://127.0.0.1:8001 --renderer node
```

Nothing is laid out there, so a component that measures itself sees an empty box. A route
that needs a browser API the DOM lacks fails and names it. A build with Chrome also checks
each takeover, and a build with Node doesn't.

Chrome is the default. It needs `puppeteer-core` and `chrome-launcher` at the versions
`@srljs/cli` names as peers. `CHROME_PATH` names the Chrome to drive, and
without it the build uses the first installation it finds.

## Rendering on a server

A Node server can render each request instead, so a visitor gets their own language, theme
and data in the first response, with a real status.

```js
import { createServer } from 'node:http';
import { createRenderer } from '@srljs/cli/server/renderer.mjs';

const renderer = await createRenderer({
  artifactRoot: 'dist/web',
  upstreams: ['/api/=http://127.0.0.1:8001'],
});

createServer(async (request, response) => {
  // Serve files and forward /api/ before this, as any host does.
  const page = await renderer.respond(
    new Request(`https://${request.headers.host}${request.url}`, {
      method: request.method,
      headers: Object.entries(request.headers).flatMap(([name, value]) =>
        typeof value === 'string' ? [[name, value]] : [],
      ),
    }),
  );
  response.writeHead(page.status, Object.fromEntries(page.headers));
  response.end(await page.text());
}).listen(8080);
```

- The pages render in a worker thread, in the application's own chunks. `main.js` needs no
  change.
- A page reads the upstreams with the visitor's cookie, `Authorization` and language, and
  can't write to them. It can't reach any other origin.
- The status is the one the matched route names with `status`, or 200. A URL no route
  matches is a 404, a guard's redirect is a 302, and a page that fails is a 500 with the
  fallback.
- A redirect's `Location` is a path with its query and hash. It names no scheme or host, so
  it stays on the visitor's origin, even behind a proxy that ends TLS.
- The response is `private, no-store`, because it follows who asks.
- A page has 30 seconds to settle, or the `timeout` that `createRenderer` takes in
  milliseconds. One that doesn't is a 500.
- A page stops working once it answers, fails or times out. Its timers stop, its reads
  abort, and it can start no others. A page that polls starts again in the browser.
- An answered page leaves memory, so the thread's memory follows the pages it is rendering.
- `renderer.close()` stops the thread.

A server sees cookies and no `localStorage`. Keep the saved theme and language in cookies,
and its pages start with them.

```js
import { configurePreferences, createCookieStorage, startApplication } from '@srljs/core';

await startApplication({
  configure: () => configurePreferences({ storage: createCookieStorage() }),
  // …
});
```

A module-level variable is shared by every visitor. Keep a visitor's state in a service or
in `scoped()` ([The application scope](startup.md#the-application-scope)). The same goes for
a read a page starts. It aborts with that page, so a later visitor who awaits the kept
promise gets the error.

Each module also evaluates once for every visitor, outside any page, so code at its top
level can't know who asks.

- `fetch` reads an upstream by its path, without a cookie, `Authorization` or language.
- `location` is `/` on a placeholder origin, `document` is the fallback, and cookies and
  storage are empty. So `currentPath` is `/`, `queryParams` is empty and `resolvedTheme`
  is `light`.
- Timers and reads go on until the thread stops. A listener or a provider registered there
  reaches no page.
- An error goes to the server's log. A module that throws as it evaluates fails every page
  that imports it, until a new thread starts.

Read a visitor's data in a route's `resolve`, a service or a component instead. Under
`srl build` and `srl prerender` each page loads its own modules, so top-level code reads
that page's URL, as in a browser.
[ADR-0162](../adr/0162-a-thread-renders-pages-over-a-dom-of-its-own.md) records the
renderer.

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
