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
| The host runs | A file server | A file server | A file server, and a command after each edit | A file server and a Node server |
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
  [`createRenderer`](#rendering-on-a-server) in a Node server.

`srl serve` renders nothing ahead. To see a prerendered page, build the application and
serve the artifact.

## Mixing modes on one host

The host looks for a file, then for the route's document. What it does with any other URL
depends on whether a Node server runs.

| Route | What answers |
|---|---|
| Prerendered, refreshed or not | Its document, such as `about/index.html` |
| Any other, without a Node server | The fallback, `index.csr.html`, an empty page that starts the application |
| Any other, with a Node server | The Node server |

[Serving the artifact](delivery.md#serving-the-artifact) has the nginx rule for a host
without a Node server. This one passes the remaining routes to a Node server on port 8080.

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:8001;
}
location = / {
    proxy_pass http://127.0.0.1:8080;
}
location / {
    try_files $uri $uri/index.html @render;
}
location @render {
    proxy_pass http://127.0.0.1:8080;
}
```

- Remove the `location = /` block when you prerender `/`. Until then `index.html` is a copy
  of the empty fallback, so a file server must not answer `/` with it.
- Everyone gets the same document for a prerendered route. Leave a route to the Node server
  when its first response must follow the visitor.
- The files and the Node server must come from one build. Restart the server with each
  deploy, because it reads the artifact once.

## Prerendered documents

`--prerender` renders a route at build time and ships its document beside the fallback. Give
the flag once per page. A route with a parameter takes one flag for each page it has.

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

### What a route needs

The build fails when a route breaks one of these rules. The other routes still render, so
one build names every route that failed, with the error its resolver or its page gave.

- The application attaches a router. A render ends when the first navigation settles. Without
  a router the build waits its 30 seconds and then says that none was attached.
- Each segment of the path is lowercase letters, digits, dots, dashes or underscores. The
  first one doesn't name a file the build emits, such as `assets`.
- The navigation ends on the same path. A route that redirects has no document, and neither
  has one whose guard sends a signed-out visitor away, because a prerender has no session.
- The navigation succeeds. The page reaches only the artifact and the upstreams `--proxy`
  names, so a resolver that reads an API fails without that flag.
- The page answers less than 400. A file server sends every document with 200, so a record
  that [doesn't exist](routing.md#a-url-that-names-nothing) has no document, and neither has a
  route whose `status` is an error. To prerender an error page for your host, give it a route
  without a `status`.
- The page throws nothing, settles within 30 seconds and renders no `<script>`.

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

A visitor can click and type before that. The library holds what they do on a part of the
page that isn't live yet and repeats it there once it is, in the order they did it. Typed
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
- `@srljs/cli`, and Chrome or `--renderer node`. `srl new` lists the package under
  `devDependencies`, which a production install leaves out, so move it to `dependencies`.

A route the build didn't name is added. A route that fails keeps its document, the routes
that rendered are written, and the command exits 1. A route whose record is gone is one that
fails, so a page you withdraw keeps its document until you delete its `index.html`. Run one
refresh at a time.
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

A refreshed document differs from the artifact, so check the host with
`srl verify-http --refreshed` ([Serving the artifact](delivery.md#serving-the-artifact)).
It checks the routes the build named, and no route that a refresh added.

## Without Chrome

`--renderer node` renders the routes in Node, for `srl build` and `srl prerender`. It runs
the same chunks over a DOM of the toolchain's own and writes the same documents. On
santella.dev's 54 routes it takes 2.5 s and 160 MB, and Chrome 4.9 s and 475 MB.

```bash
npx srl prerender --artifact dist/web --out /srv/site --route /blog \
  --proxy /api/=http://127.0.0.1:8001 --renderer node
```

Chrome is the default. Nothing is laid out in Node, so a component that measures itself
sees an empty box. A route that needs a browser API the DOM lacks fails and names it. A
build with Node doesn't check how each page goes live.

## Rendering on a server

A Node server can render each request instead, so a visitor gets their own language, theme
and data in the first response, with a real status.

### What experimental means

`createRenderer` is experimental in 1.3, and no production site has run it yet. Its
options, its responses and what it can render may change in a minor release. Pin
`@srljs/core` and `@srljs/cli` to one exact version, and read [Upgrading](upgrading.md)
before you take the next one. Read [Known limits](#known-limits) before you build on it.

This concerns `createRenderer` alone. `srl build --prerender` and `srl prerender` are
stable, with either renderer.

### The server

```js
import { createServer } from 'node:http';
import { createRenderer } from '@srljs/cli/server/renderer.mjs';

const SITE = 'https://example.com';

const renderer = await createRenderer({
  artifactRoot: 'dist/web',
  upstreams: ['/api/=http://127.0.0.1:8001'],
});

async function answer(request, response) {
  const page = await renderer.respond(
    new Request(`${SITE}${request.url}`, {
      method: request.method,
      headers: Object.entries(request.headers).filter(([, value]) => typeof value === 'string'),
    }),
  );
  response.writeHead(page.status, Object.fromEntries(page.headers));
  response.end(await page.text());
}

createServer((request, response) => {
  answer(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
}).listen(8080, '127.0.0.1');

process.once('SIGTERM', async () => {
  await renderer.close();
  process.exit();
});
```

- It answers pages and nothing else. The host in front of it serves the files and forwards
  `/api/` ([Mixing modes on one host](#mixing-modes-on-one-host)).
- `SITE` is your public origin, which a page reads as `location.origin`. Don't build it from
  the `Host` header, because a client can send any value there and the renderer keeps
  templates in memory for each one.
- The `catch` answers what can't become a `Request`, such as a `TRACE`. Without it, one such
  request ends the process.
- `renderer.close()` stops the thread and deletes the copy of the chunks it made in the
  system's temporary directory.
- The server needs the whole artifact, and `@srljs/cli` under `dependencies`. `srl new`
  lists the package under `devDependencies`, which a production install leaves out.

### What a page reads and answers

- The pages render in a worker thread, in the application's own chunks. `main.js` needs no
  change, and the application needs a router.
- A page reads the upstreams with the visitor's cookie, `Authorization` and language, and
  can't write to them. It can't name any other origin.
- The status is the one the matched route names with [`status`](routing.md#the-http-status),
  or 200. A guard's redirect is a 302.
- A URL that [names nothing](routing.md#a-url-that-names-nothing) is a 404 with the
  application's own not-found page. That covers a URL no route matches, a record that doesn't
  exist, and a malformed URL such as `/posts/%E0%A4%A`. The browser takes the page over like
  any other.
- A page that fails is a 500 with the fallback, which the browser can still start.
- The server's log says why a page failed or named nothing, in a line that starts with
  `render:` and the path. The response never says it.
- A redirect's `Location` is a path with its query and hash. It names no scheme or host, so
  it stays on the visitor's origin, even behind a proxy that ends TLS.
- The response is `private, no-store`, because it follows who asks. A method other than GET
  and HEAD is a 405.
- A page has 30 seconds to settle, or the `timeout` that `createRenderer` takes in
  milliseconds. One that doesn't is a 500.
- A page stops working once it answers, fails or times out. Its timers stop, its reads
  abort, and it can start no others. A page that polls starts again in the browser.
- An answered page leaves memory, so the thread's memory follows the pages it is rendering.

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

### Known limits

These hold for `createRenderer` in 1.3.
[ADR-0162](../adr/0162-a-thread-renders-pages-over-a-dom-of-its-own.md) records the
renderer and the reasons.

| In a page | What to do |
|---|---|
| A page that leaves for another origin, such as an identity provider, answers 500. | Do nothing. The browser starts the application from that answer, and the application leaves again. |
| An upstream's `Set-Cookie` doesn't reach the visitor. | Renew a session in a request the browser makes. |
| A read follows an upstream's redirect to any origin, without the visitor's cookie. | Name only upstreams you run, and don't let one redirect to a URL a visitor chose. |
| A Remote doesn't render. Its route shows what the shell draws around it. | Do nothing. The browser mounts it. |
| A component that measures itself sees an empty box. A page that calls a browser API the DOM lacks, such as `showModal()`, answers 500. | Call it from an event handler, which runs only in the browser. |
| The DOM accepts an element or attribute name that a browser refuses, and writes it into the page. | Don't build a name from a visitor's data. |
| The application reads its data on the server, and again when it starts in the browser. | Plan the API for both reads. |

| In the server | What to do |
|---|---|
| One thread renders every page, so it uses one CPU core. Nothing limits how many requests wait. | Limit requests in the host in front. |
| A page that never yields stops the others. All of them answer 500 two seconds after the `timeout`, and a new thread starts. | Set a shorter `timeout`. |
| If the application's first load fails, every page answers 500 until the process restarts. A top-level read that gets no answer can cause it. | Ask for one page after each start, and restart the server when it answers 500. |
| `verify-http` fails, because an unknown path gets a page in place of the fallback. | Run it before the server joins the host, while an unknown path still gets the fallback. |
| The package has no types for the renderer, so a strict type check of your server reports errors inside `@srljs/cli`. | Leave the server's file out of `include` in `tsconfig.json`. |
