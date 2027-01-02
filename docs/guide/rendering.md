# Rendering

An application always starts in the browser and reads its data there. The rendering mode
decides what a visitor sees until then. Each route can use its own mode.

## Choose a mode

| | Nothing ahead | Prerendered | Prerendered and refreshed | Rendered per request |
|---|---|---|---|---|
| The visitor first gets | An empty page | The finished page | The finished page | The finished page |
| Its data comes from | No data yet | The build | The last refresh | The request |
| It follows the visitor's language and session | After the application starts | After the application starts | After the application starts | From the first response |
| HTTP status | 200 for every URL | 200 for every URL | 200 for every URL | The route's own, and 404 for a URL that names nothing |
| The host runs | A file server | A file server | A file server, and a command after each edit | A Node server |
| It costs | The visitor waits for JavaScript and data | Build time for each page | Build time, and a job that follows each edit | Server time for each view, with no shared cache |
| In 1.3 | Stable | Stable | Stable | [Experimental](#what-experimental-means) |

Start with nothing ahead, and give a route another mode when it needs one.

- **Nothing ahead** fits an application behind a sign-in. It doesn't fit a public page,
  because a crawler or a link preview that runs no JavaScript finds it empty. `srl build`
  does this without a flag.
- **Prerendered** fits a page that is the same for everyone and changes when you deploy,
  such as a home page. It doesn't fit a page behind a sign-in, or one whose URL you don't
  know at build time. Add [`--prerender <route>`](#prerendered-documents) to the build.
- **Prerendered and refreshed** fits the same page when someone edits or adds one between
  deploys, such as a blog post. It doesn't fit data that changes every minute, or a host
  where you can't run a command. Run [`srl prerender`](#after-an-edit) after each edit.
- **Rendered per request** fits a page whose first response must follow the visitor, or a
  site that must answer 404 for a URL that names nothing. It doesn't fit a page you can prerender,
  because it needs a server and is experimental. Run
  [`serveArtifact`](#rendering-on-a-server) with `render: true`.

`srl serve` renders nothing ahead. To see what a visitor gets, build the application and run
[`srl preview`](delivery.md#on-your-machine), with `--render` for a page per request.

## Mixing modes on one host

The host looks for a file, then for the route's document. What it does with any other URL
depends on whether it renders pages.

| Route | What answers |
|---|---|
| Prerendered, refreshed or not | Its document, such as `about/index.html` |
| Any other, on a host of files | The fallback, `index.csr.html`, an empty page that starts the application |
| Any other, on a host that renders | A page rendered for the request |

`serveArtifact` is both hosts, in one Node server ([The server](#the-server)). It reads the
disk for each request, so it needs no list of which route has which mode. Everyone gets the
same document for a prerendered route, so leave a route out of `--prerender` when its first
response must follow the visitor.

nginx can serve the files and pass the rest to that server on port 8080. It then owes the
headers that [Serving the artifact](delivery.md#in-nginx) lists.

```nginx
location / {
    try_files $uri $uri/index.html @render;
}
location = / {
    proxy_pass http://127.0.0.1:8080;
}
location ^~ /api/ {
    proxy_pass http://127.0.0.1:8080;
}
location @render {
    proxy_pass http://127.0.0.1:8080;
}
```

- `/` goes to the server whether you prerender it or not. Until you do, `index.html` is a copy
  of the empty fallback, and only the server can tell.
- The files and the server must come from one build, so restart the server with each deploy.
- When `srl prerender` writes into the directory nginx serves, give the server that directory
  as `servedDir`, so it finds a new document for `/`.

## Prerendered documents

`--prerender` renders a route at build time and ships its document beside the fallback. Give
the flag once per page, or let the application [list its pages](#pages-on-a-list).

```bash
npx srl build --prerender / --prerender /about
```

The build renders in headless Chrome, or [in Node](#without-chrome). Chrome needs
`puppeteer-core` and `chrome-launcher` at the versions `@srljs/cli` names as peers. A
project `srl new` wrote already has both, because its test runner installs them.
`CHROME_PATH` names the Chrome to drive, and without it the build uses the first
installation it finds.

The build seals the fallback first, because the page can't start without its import map. It
then serves the artifact, opens each route, waits for the `srl:navigation` measure and for
the render to settle, and writes `public/<route>/index.html`. That document is the fallback
with its `<app-root>` filled and a head of its own, under the same import map.
[ADR-0148](../adr/0148-the-build-gets-a-document-stage.md) records the stage.

### Pages on a list

A route can say [which pages it has](routing.md#the-pages-a-route-has), such as one for each
post. `--pages` asks the application and renders every page on its list.

```bash
npx srl build --pages --proxy /api/=http://127.0.0.1:8001
```

- Nothing is rendered without the flag, whatever your routes list.
- `--prerender` beside `--pages` adds the routes you name. A page that is both is rendered once.
- The build fails when a route's list does, and names each route whose list failed. An empty
  array is a failure too.
- A page on the list that can't have a document, such as `/blog/Hello`, fails the build like
  any route that breaks a rule below.
- The renderer that asks is the one that renders, so a list works the same with Chrome and
  [in Node](#without-chrome).
- On a small test application a page takes about 20 ms in Node. In Chrome it takes about 80 ms,
  because Chrome also loads each document once. A build holds every document in memory until the
  last one is rendered.

`srl pages` prints the list of a finished build. `--json` gives each page's route, its params
and the pattern of its route.

```bash
npx srl pages --artifact dist/web --proxy /api/=http://127.0.0.1:8001 --json
```

It prints nothing and exits 1 when a list fails, so a script never takes part of a list for the
whole. It asks in Node, and `--renderer chrome` asks in Chrome.

srl writes no sitemap, because it knows neither your public origin nor when a page last
changed. A script can write one from the list.

```js
import { execFileSync } from 'node:child_process';

const ORIGIN = 'https://example.com';
const pages = JSON.parse(
  execFileSync('npx', ['srl', 'pages', '--artifact', 'dist/web', '--proxy', `/api/=${ORIGIN}`, '--json'], { encoding: 'utf8' }),
);
const entries = pages.map(({ route }) => `<url><loc>${ORIGIN}${route}</loc></url>`);
console.log(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join('')}</urlset>`);
```

A `<lastmod>` comes from your own data. Find it by the `params` of each page, which are the
values your API knows the record by.

[ADR-0167](../adr/0167-an-application-lists-its-own-pages.md) records the list.

### What a route needs

The build fails when a route breaks one of these rules. The other routes still render, so
one build names every route that failed, with the error its resolver or its page gave.

- The application attaches a router. A render ends when the first navigation settles. Without
  a router the build waits its 30 seconds and then says that none was attached.
- Each segment of the path is lowercase letters, digits, dots, dashes or underscores. The
  first one doesn't name a file the build emits, such as `assets`.
- The navigation ends on the same path. A route that redirects has no document, and neither
  has one whose guard sends a signed-out visitor away, because a prerender has no session.
- The page stays. One that calls `location.assign()`, sets `location.href` or reloads has left,
  and the error says where it went.
- The navigation succeeds. The page reaches only the artifact and the upstreams `--proxy`
  names, so a resolver that reads an API fails without that flag.
- The page answers less than 400. A file server sends every document with 200, so a record
  that [doesn't exist](routing.md#a-url-that-names-nothing) has no document, and neither has a
  route whose `status` is an error. To prerender an error page for your host, give it a route
  without a `status`.
- The page throws nothing, settles within 30 seconds and renders no `<script>`.
- No text turns into markup. HTML has no escape for a comment, or for the text of a `<style>`,
  `<iframe>`, `<noscript>`, `<xmp>`, `<noembed>` or `<noframes>`. A comment your code made from
  a visitor's `--><img src=x>` would be an image in the document, so the route fails and the
  error names the node. Put such text in an ordinary element or an attribute, which HTML
  escapes, as a template's `{{ }}` does. A `<plaintext>` and a `<template shadowrootmode>` fail
  too, because a browser reads them as something else than the page had.
  [ADR-0170](../adr/0170-a-render-ships-only-what-its-page-wrote.md) records the rule.

The HTML parser also rearranges markup that only code can build. It ends a `<p>` at a `<div>`
inside it, and drops a `<form>` inside a `<form>`. Such a route doesn't fail. Its document shows
what the parser makes of it, and the live page shows what your code built.

The page reads the fallback's `<html lang>` as the visitor's language, and prefers a light
theme.

`--proxy` takes the same `<prefix>=<origin>` as `srl serve`, repeatable, and forwards the
page's GET and HEAD requests under the prefix. Any other method gets a 405, so a prerender
never counts a visit or writes data. The build reads what the upstream answers, so an
upstream with real data gives a document with real data.

```bash
npx srl build --prerender /projects --proxy /api/=http://127.0.0.1:8001
```

[ADR-0149](../adr/0149-one-forwarding-rule-for-the-dev-server-and-the-prerender.md) records
the shared rule.

A build renders four routes at once, or fewer on a machine with fewer cores, and
`srl prerender` renders one. `--concurrency <n>` changes either. More routes at once help
when the API is far away, and each one takes more memory.
[ADR-0160](../adr/0160-routes-render-at-once-in-tabs-they-reuse.md) has the measurements.

### When the page goes live

When the application starts on a prerendered page, the document stays on screen until the
entry navigation has its data. The router then keeps each routed view the document carried,
and each host replaces its earlier render once. The page then shows current data, however
old the document is.
[ADR-0150](../adr/0150-the-entry-navigation-keeps-the-carried-chain.md) records the
takeover.

A visitor can click and type before that. Each rendered document runs a small script ahead
of the application, which holds what they do on a part of the page that isn't live yet. The
library repeats it there once that part is live, in the order they did it. A page without a
render never loads the script
([ADR-0169](../adr/0169-only-a-rendered-page-loads-the-rules-for-one.md)). Typed
text and choices get their `input` and `change` events, and the focused control keeps the
focus. Links and forms with an `action` work from the document alone.

Held input belongs to the page it was given to, so a Delete pressed on one record never
reaches the next.

- It is dropped when the visitor leaves for another path or query, or a guard sends them
  there, even if the same component shows both pages.
- A click or a submit is also dropped when the live view says something else than the
  document, so a page that prints the time or the visitor's name answers no early click.
  Draw such text in the shell around the routed views, which isn't compared.
- Typed text is dropped only when the view's `<h1>` changed too.
- Arrow keys, drags, and Enter or Space on an element that isn't a native control aren't
  held.

A build with Chrome loads each document it wrote once, as a first visit does, and prints a
`runtime/takeover` warning for each view or click the live page would drop. The usual cause
is a guard that sends the visitor elsewhere, or a `<main>` or `<x-route-outlet>` inside a
component that renders later than its host. The page still works. A field beacon can read
the same losses as `srl:takeover` User Timing marks, and dropped input leaves one too.
[ADR-0161](../adr/0161-one-module-takes-a-carried-page-over.md) records the rules.

### The document's head

The head holds the compiled stylesheet in a `<style>`, so the render paints from the
document alone. It also preloads what the page requested while it rendered, at low
priority. That covers the route's chunks, their templates and the locale bundle, and no
route declares any of it.

An API read is preloaded only when its response says `Vary: Cookie`, with nothing else in
`Vary` but `Origin` or `Accept-Encoding`. A preload sends the cookie and no header your
code adds, and the browser would still give its answer to your request. So send
`Vary: Cookie` on reads a cookie session decides, and `Vary: Authorization` on reads a
token decides. [ADR-0153](../adr/0153-a-prerendered-document-has-its-own-head.md) records
the rule.

The head also carries the title and `<meta>` tags the router wrote for the route
([The document head](routing.md#the-document-head)). Each one takes the place of the
fallback's tag of the same name and keeps the fallback's value in `data-srl-head`, so a
later navigation can give it back.
[ADR-0157](../adr/0157-a-route-writes-the-documents-head.md) records the head.

## After an edit

A document is as old as its build. `srl prerender` renders routes of a finished build
again, so a backend can follow an edit without a deploy.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog --route /blog/hello \
  --proxy /api/=http://127.0.0.1:8001
```

The machine that runs the command needs three things.

- The whole artifact, with its `artifact.json`. The command never writes to it.
- The directory a server answers from, which `--out` names. It starts as a copy of the
  artifact's `public/` and must hold the same build, or the command refuses, because a
  document pins its own build's files.
- `@srljs/cli`, and Chrome or `--renderer node`. `srl new` lists the package where a
  production install leaves it out. [What the server needs
  installed](delivery.md#what-the-server-needs-installed) has the two ways around it.

A route the build didn't name is added. A route that fails keeps its document, the routes
that rendered are written, and the command exits 1. A route you name whose record is gone is
one that fails, so its document stays until you delete its `index.html`.
[A list](#a-refresh-from-the-list) removes it for you. Run one refresh at a time.
[ADR-0151](../adr/0151-a-document-is-rendered-again-after-its-build.md) records the
command.

`--record` names a file that keeps what each page read through an upstream, and whether it
read the clock. With a record, name every route after any edit. A route whose reads answer
as before keeps its document, and Chrome starts only when some route has to render.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog --route /cv \
  --proxy /api/=http://127.0.0.1:8001 --record /srv/render-record.json --json
```

A route renders when the record has no render of it, its document is missing, its page read
the clock, or one of its reads answers differently. `--json` prints each route with
`rendered`, the reason it had to render, and an `error` that is null unless its render failed.
Its `status` is what a server would answer the page with, such as 404 for a record that is
gone. It is null for a route that was left alone or never got to an answer. A route that
failed keeps its record entry, so the next refresh renders it again. The first refresh
after a deploy renders every route, because the record names the build it describes.
[ADR-0155](../adr/0155-a-refresh-renders-only-what-its-reads-changed.md) records the rule.

### A refresh from the list

With `--pages` the application says [which pages it has](#pages-on-a-list), so the command
needs no routes. Run it after any edit, and now and then for what no edit announces.

```bash
npx srl prerender --artifact dist/web --out /srv/site --pages \
  --proxy /api/=http://127.0.0.1:8001 --record /srv/render-record.json
```

| A page that | What happens |
|---|---|
| Joined the list | Its document is added. |
| Is on the list, and reads something new | Its document is rendered again. |
| Is on the list, and reads what it read before | Nothing. |
| Left the list | Its document is removed, before anything is rendered. For `/` the fallback's copy comes back. |
| Is on the list, and answers 404 | Its document stays, and the command exits 1. The list and the page disagree, so one of them is wrong or about to change. |

`--record` is required, because it keeps the list. While everything the list read answers as
before, the list is the same one, and nothing starts the application. A refresh that finds
nothing changed asks each read once. With 1,000 pages that takes 0.2 s on one machine, where
rendering them takes 13 s.

- A list that fails changes nothing for its route. Its pages keep their documents and aren't
  rendered again. The other routes go on, and the command exits 1. So an API that is down, or
  answers an empty list, removes nothing. An API that answers a shorter list by mistake does
  remove what is missing, and the next good list brings it back.
- When the application can't start, the command changes nothing at all.
- Only a document this build rendered is removed. A page you put there yourself stays, and the
  output says so.
- `--route` beside `--pages` adds a route, and keeps it when it leaves the list. Without
  `--pages` nothing is removed.
- `--json` marks a removed document with `withdrawn`. A route whose list failed has an entry
  with the route's pattern, such as `/blog/:slug`, and its `error`.
- Run it right after a deploy too. A page can leave the list while the build runs, and its
  document is in that build.

### Checking a refreshed host

A refreshed document differs from the artifact, so check the host with
`srl verify-http --refreshed` ([Checking a host](delivery.md#checking-a-host)). The artifact
doesn't know the pages a refresh added. `--pages` asks the application for them, and checks
that the host has a document for each page on the list and none for a page that left it.

```bash
npx srl verify-http dist/web https://example.com --refreshed --pages \
  --proxy /api/=https://example.com
```

A route you added with `--route` alone is on no list, so open that page yourself.

## Without Chrome

`--renderer node` renders the routes in Node, for `srl build` and `srl prerender`. It runs
the same chunks over a DOM of the toolchain's own. On santella.dev's 54 routes it takes 2.5 s
and 160 MB, and Chrome 4.9 s and 475 MB.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog \
  --proxy /api/=http://127.0.0.1:8001 --renderer node
```

Chrome is the default. The toolchain's tests render every element of the collection in both
and compare the documents. They are the same, except in this.

| In Node | What the document shows |
|---|---|
| Nothing is laid out. | A component that measures itself sees an empty box. An open combobox, filter or column chooser holds another position, which no visitor sees, because a browser shows a popover only once the page is live. |
| No image loads. | `ui-avatar` shows a picture that is missing, and its initials once the page is live. |
| An inline style keeps the text your code wrote. | A browser writes `margin: 0px` for `margin: 0`, and drops a value it can't parse. |
| `childNodes` and `children` don't follow later changes. | Read them again after you add or remove a node. |
| A read resolves once its whole answer has arrived. | A page that waits for an endless answer never settles, and the route fails. Use `EventSource`, which stays quiet. |
| Some browser APIs are missing, such as `XMLHttpRequest`, `getSelection()`, `DOMParser`, `indexedDB` and a field's `checkValidity()`. | The route fails, and the error names the API. Call it from an event handler, which runs only in the browser. |

A build with Node doesn't check how each page goes live.
[ADR-0166](../adr/0166-chrome-and-node-are-adapters-of-one-renderer.md) lists what both
renderers share, and what each of them can't do.

## Rendering on a server

A Node server can render each request instead, so a visitor gets their own language, theme
and data in the first response, with a real status.

### What experimental means

Rendering per request is experimental in 1.3. That is `serveArtifact` with `render: true`, and
`createRenderer`, which it runs. No production site has run either yet. The options, the
responses and what a page can render may change in a minor release. Pin `@srljs/core` and
`@srljs/cli` to one exact version, and read [Upgrading](upgrading.md) before you take the
next one. Read [Known limits](#known-limits) before you build on it.

Everything else here is stable, which is `srl build` with `--prerender` and `--pages`,
`srl prerender` and `srl pages` with either renderer, and `serveArtifact` without `render`.

### The server

```js
import { serveArtifact } from '@srljs/cli/server/host.mjs';

const site = await serveArtifact({
  artifactRoot: 'dist/web',
  origin: 'https://example.com',
  upstreams: ['/api/=http://127.0.0.1:8001'],
  render: true,
  port: 8080,
});

process.once('SIGTERM', () => void site.close());
```

This is the whole server. It sends the files and the prerendered documents with their
headers, forwards `/api/`, and renders a page for each other URL.
[In Node](delivery.md#in-node) explains the options it shares with a host of files. `srl new`
lists `@srljs/cli` where a production install leaves it out, so read
[what the server needs installed](delivery.md#what-the-server-needs-installed) before you
deploy. With `render`, these options matter too.

- `origin` is your public origin, which a page reads as `location.origin`. The server won't
  start without it. It never reads the origin from a request, because a client can send any
  `Host` and a proxy that ends TLS hides the scheme.
- `timeout` is how many milliseconds a page may take to settle, 30000 unless given.
- `threads`, `queue` and `memory` limit the rendering ([Threads and load](#threads-and-load)).
- `site.close()` also stops the render threads, and deletes the copy of the chunks they ran
  from the system's temporary directory.

To see the pages on your machine, run `srl preview --artifact dist/web --render`, with
`--proxy` for the API.

`createRenderer()` from `@srljs/cli/server/renderer.mjs` is the renderer alone, for a server
of your own. It takes `artifactRoot`, `upstreams`, `timeout`, `threads`, `queue` and `memory`.
Its `respond(request)` takes a `Request` and returns a `Response`. It answers pages and nothing
else, so your server does the rest. Give the `Request` a `signal` that aborts when the visitor
leaves. The page then ends, and `respond` rejects as `fetch` does.

### Threads and load

Pages render in worker threads, each with its own copy of the application. Threads start as
pages come, so a quiet site runs one.

| Option | Unless given | What it is |
|---|---|---|
| `threads` | One for each core, up to 4, and no more than one for each GB of memory | How many threads may render. Each uses at most one core. |
| `queue` | 128 | How many pages may wait for a thread. The next one is a 503. |
| `memory` | 256 | How many MB of heap a thread may use. |

On a server with 1 GB the default is one thread. On santella.dev's pages one thread answers
about 190 pages a second and keeps the process under 250 MB. Four answer 520 in about 600 MB.
Plan memory for one thread more than `threads`, because a new one loads before the old one
ends.

- A thread renders 16 pages at once, and the next ones wait. A page the queue has no room for
  is a 503 with `Retry-After` and the fallback, so the visitor still gets the application.
- If the application fails to load, it is loaded again at once, and then at most every 5
  seconds. Pages answer 500 until it loads.
- If a lazy chunk fails, a new thread takes over within a few seconds. Pages that need the chunk
  answer 500 until then.
- A page that holds its thread for 2 seconds without yielding loses it. The pages beside it are
  rendered again on a new thread. The page itself gets one more try alone, then a 500.
- A thread that holds on to memory, runs out of it or exits is replaced too. The pages on it
  aren't lost.
- A visitor who leaves ends their page, and its reads.

The server's log has a line for each load that failed and each thread that stopped.
[ADR-0165](../adr/0165-a-pool-owns-the-threads-that-render.md) records the rules.

### What a page reads and answers

- The pages run the application's own chunks. `main.js` needs no change, and the application
  needs a router.
- A page reads the upstreams with the visitor's cookie, `Authorization` and language, and
  can't write to them. It can't name any other origin.
- A read follows a redirect as the browser does, and each step has to stay on your origin. A
  `Location` on another site rejects the read. So does one that names the upstream's own
  address, which your API writes when it builds absolute URLs from `Host`.
- A cookie an upstream sets is in the page's next read, and the visitor gets it with the
  response. A session your API renews during a render stays valid, even when the page fails.
- The status is the one the matched route names with [`status`](routing.md#the-http-status),
  or 200. A guard's redirect is a 302.
- A URL that [names nothing](routing.md#a-url-that-names-nothing) is a 404 with the
  application's own not-found page. That covers a URL no route matches, a record that doesn't
  exist, and a malformed URL such as `/posts/%E0%A4%A`. The browser takes the page over like
  any other.
- A page that fails is a 500 with the fallback, which the browser can still start.
- A page that leaves for another document, such as an identity provider, is a 200 with the
  fallback. The browser starts the application, which leaves again and keeps what it saves on
  the way, such as the state of a sign-in.
- Markup given as text, such as `element.innerHTML = text`, throws, as it does in the browser
  under the policy every build carries. So does a name for an element or an attribute that
  isn't one. A page whose comment or `<style>` would turn into markup in the document
  [fails](#what-a-route-needs). Visitor data can't become markup in any of these ways.
- The server's log says why a page failed or named nothing, in a line that starts with
  `render:` and the path. The response never says it.
- A redirect's `Location` is a path with its query and hash. It names no scheme or host, so
  it stays on the visitor's origin, even behind a proxy that ends TLS.
- The response is `private, no-store`, because it follows who asks. A method other than GET
  and HEAD is a 405.
- A link preview or a crawler gets the page too, whether or not it asks for `text/html`. A
  path that names a file type, such as `/logo.png`, is never a page.
- A page that doesn't settle within the `timeout` is a 500.
- A page stops working once it answers, fails or times out. Its timers stop, its reads
  abort, and it can start no others. A page that polls starts again in the browser.
- An answered page leaves memory, so a thread's memory follows the pages it is rendering.

A server sees cookies and no `localStorage`. Keep the saved theme and language in cookies,
and its pages start with them.

```js
import { configurePreferences, createCookieStorage, startApplication } from '@srljs/core';

await startApplication({
  configure: () => configurePreferences({ storage: createCookieStorage() }),
  // …
});
```

### State that visitors share

A module-level variable is shared by every visitor of a thread. Keep a visitor's state in a
service or in `scoped()` ([The application scope](startup.md#the-application-scope)). The same
goes for a read a page starts. It aborts with that page, so a later visitor who awaits the kept
promise gets the error.

Threads share no variables, and one can be replaced at any time. A counter or a cache at the
top of a module is one for each thread, and starts again with a new one.

Each module evaluates once in a thread, outside any page, so code at its top level can't know
who asks.

- `fetch` reads an upstream by its path, without a cookie, `Authorization` or language.
- `location` is `/` on a placeholder origin, `document` is the fallback, and cookies and
  storage are empty. So `currentPath` is `/`, `queryParams` is empty and `resolvedTheme`
  is `light`.
- Timers and reads go on until the thread stops. A listener or a provider registered there
  reaches no page.
- An error goes to the server's log. A module that throws as it evaluates fails the pages that
  import it, until a new thread loads it again.

Read a visitor's data in a route's `resolve`, a service or a component instead. Under
`srl build` and `srl prerender` each page loads its own modules, so top-level code reads
that page's URL, as in a browser.

### Known limits

These hold for rendering per request in 1.3.
[ADR-0162](../adr/0162-a-thread-renders-pages-over-a-dom-of-its-own.md) records the
renderer and the reasons.

| In a page | What to do |
|---|---|
| A page can't see a cookie whose `Path` it isn't under, such as `/api`, because the browser doesn't send it with the page's request. | Set the session's cookie with `Path=/`. |
| A Remote doesn't render. Its route shows what the shell draws around it. | Do nothing. The browser mounts it. |
| A page differs from the browser's where [a page without Chrome](#without-chrome) does. One that calls a browser API the DOM lacks answers 500. | Call it from an event handler, which runs only in the browser. |
| The application reads its data on the server, and again when it starts in the browser. | Plan the API for both reads. |

| In the server | What to do |
|---|---|
| A page that computes for more than 2 seconds at a stretch answers 500. | Compute it ahead, or in the API. |
| A page whose thread stops is rendered again with the cookies its visitor sent. A cookie an upstream set in the first try is lost. | Let your API accept the session it has just replaced for a few seconds, as concurrent reads need anyway. |
| A page that never yields delays the pages beside it by about 3 seconds, each time somebody asks for it. | Look for `a page held it` in the log, and fix the page. |
| A server whose modules alone fill half of `memory` starts a new thread every 5 seconds. | Raise `memory`. |
