# Upgrading

This page lists what an application and its host change between releases, newest
first. Each release starts with the steps every application takes. The sections
after them say who they concern, so you can skip the others.

## From 1.2 to 1.3

An application that changes nothing but the version takes these steps. They are
the same from every 1.2 release.

1. Install both packages at the same version and run the checks.

   ```bash
   npm install --save-exact @srljs/core@1.3 @srljs/cli@1.3
   npx srl check
   ```

2. Name `/index.csr.html` in [the host's rewrite](#the-hosts-rewrite).
3. Build the application again, and every Remote it mounts
   ([Artifacts and Remotes](#artifacts-and-remotes)).
4. Deploy, and compare the host with the artifact.

   ```bash
   npx srl verify-http dist/web https://example.com
   ```

The source and the scripts need no change unless one of these describes them.

- A script passes arguments to `srl` ([The commands](#the-commands)).
- The application calls `registerServiceWorker()`
  ([The service worker](#the-service-worker)).
- Its code or its tests do something that [Application code](#application-code)
  lists.

### The host's rewrite

This concerns every host that serves a built artifact. A host that serves the
source files without a build keeps its rewrite to `/index.html`, and takes the
new package's `lib/` and `components/` directories together.

The build writes its fallback to `index.csr.html`. That is the empty page that
starts the application on any URL. `index.html` now answers `/` alone, so that
`/` can be prerendered.

```nginx
# 1.2
try_files $uri /index.html;

# 1.3
try_files $uri $uri/index.html /index.csr.html /index.html;
```

- The last name serves a release that 1.2 built, which has no `index.csr.html`.
  You can change the rule before the first 1.3 deploy, and a rollback keeps
  working. Without that name nginx answers 500 on every deep link of a 1.2
  release. Drop it when you no longer keep one.
- Send `/index.csr.html` with the headers you send with `/index.html`, such as the
  CSP and `Cache-Control`. nginx serves a file that `try_files` finds under the
  `location` that holds the rule. Only the last name reaches a
  `location = /index.html` block.
- A test that serves `dist/<app>/public` is a host too. Serve the artifact with
  [`serveArtifact()`](delivery.md#in-node), or give `serveOrigin()` the path of
  `index.csr.html` as its `fallback`.

`verify-http` checks that an unknown path gets the fallback, with its CSP. It
also passes with the 1.2 rule until the application prerenders `/`, because the
build copies the fallback to `index.html` until then. After that the 1.2 rule
shows the home page at every unknown URL, and `verify-http` fails.
[ADR-0158](../adr/0158-the-fallback-has-its-own-file.md) records the split.

### Artifacts and Remotes

This concerns every built artifact, because `artifact.json` is now version 2. A
1.3 tool refuses another version, names the file and says to build again. The
tools are `srl release`, `srl remote-release prepare`, `srl verify-http`,
`srl prerender`, `createRenderer()` and the build's `--remote-report` and
`--compose-from`.

- Build every application again. Nothing converts an old artifact.
- Build every Remote again, and give its new report to the shell's build. A 1.3
  shell refuses a Remote that 1.2 built, and a 1.2 shell refuses one that 1.3
  built, so upgrade a shell and its Remotes together.
- Leave the releases a host keeps as they are. `srl activate`, `srl retention`,
  `srl verify-release` and the same steps of `srl remote-release` read
  `release.json`, which didn't change. `composeArtifact()` reads it too, so a
  shell can still go back to a Remote release that 1.2 published.

### The commands

This concerns a script or a CI job that passes arguments to any `srl` command.

1.2 ignored an argument it didn't know and ran anyway. 1.3 exits 1 and does
nothing when it meets one of these.

| Argument | Example | What to do |
|---|---|---|
| A flag the command doesn't know | `srl serve --prot 8080` | Correct it. The message suggests the nearest flag. |
| A flag with no value, or an empty one | `srl serve --port "$PORT"` with `PORT` unset | Leave the flag out when there is no value. |
| A value the flag doesn't take | `srl serve --port 8080x` | Correct it. |
| An argument that belongs to no flag | `srl build web` | Name the flag, such as `--app web`. |
| A flag that has no effect beside the others | `srl build --base /remotes/billing/1/` without `--remote` | Leave it out. |

- When a flag repeats and takes one value, the last one counts. 1.2 took the first.
- `--flag=value` works on every command. 1.2 ignored that form on most of them.
- `srl <command> --help` prints what the command takes. 1.2 ran the command.
- `srl language-server` still accepts the `--stdio` that LSP clients add.

Run `npx srl <command> --help` for each command a script uses, or read
[the command reference](../reference/commands.md), and compare the flags. A
command that is refused has done nothing, so running it once shows the same.

### The service worker

This concerns an application that calls `registerServiceWorker()`. Its visitors
do nothing. The new worker installs at their next visit and takes over once every
tab of the application has closed, as any update does.

Registration waits for the first view. 1.2 registered as soon as it was called.
1.3 waits until the page has loaded, `startApplication()` has ended and an
attached router has settled its first navigation.

- Code that awaits the call now runs later, after the first view.
- A startup hook or a root module that awaits the call waits for the page to
  load, and startup waits with it. Move the call after `startApplication()`, or
  ignore its promise, to keep the first view from waiting.
- A route guard or resolver that awaits the call never ends, because the first
  navigation waits for itself. Ignore the promise there.
- An application that attaches its router after its first render, such as behind
  a lazy import, registers before that router's first navigation. Give `after` a
  promise to wait for instead.

The worker keeps the pages a visitor opens. It stores each HTML page that a
navigation loads from the origin, under its path, and answers with it offline.
1.2 stored the application's `index.html` and no other page.

- Send `Cache-Control: no-store` with every private page a backend renders on the
  same origin. The worker doesn't store such a page, and it would store one that
  says `no-cache`.
- A later release's worker deletes the kept pages when it takes over, and keeps
  them again as visitors open them.

To check, open a few pages and look at the cache named `srl:<app>:…` in the
browser's developer tools.
[ADR-0154](../adr/0154-the-worker-keeps-the-pages-a-visitor-opens.md) records
both rules.

### Application code

| Change | Who it concerns | What to do | How to check |
|---|---|---|---|
| `currentPath`, `queryParams` and `resolvedTheme` read the page on their first use. 1.2 read it at import. | Code that rewrites the URL before a router starts and then reads `queryParams`, such as a `configure` hook that removes `?code=`. | Read the value, then rewrite the URL. | Open a link that carries the parameter. |
| `currentPath`, `routeParams` and `queryParams` change after a lazy route's module has loaded. 1.2 changed them before. | Links marked by `currentPath`, and effects that follow the route. | Show `isNavigating` while a page loads. It turns true at the click. | Slow the network down and click a link to a lazy route. |
| A change of the system's theme reaches `<html>` only after something has read `resolvedTheme` or set a theme. 1.2 always passed it on. | An application that never calls `configureTheme()` and uses `data-theme` or `themechange`. The palette follows the system in CSS either way. | Call `configureTheme()` in the `configure` hook. | Switch the system's theme and read `data-theme` on `<html>`. |
| The checks read a template as the browser does. | A template whose markup the browser moves, such as a `<div>` inside a `<p *for>`. A binding in the moved part is now an error, and the build fails on it. | Write markup the browser keeps in place. | Run `npx srl check templates`. |
| The router adds a hidden `<x-route-announcer>` to `<body>`. An element that a route or an outlet fills carries `data-mounts-view`. | A test that compares markup or counts the children of `<body>`. | Update what the test expects. | Run the tests. |
| `resetInjector()` is gone from `@core/foundation/inject.js`. | A test that imports it. | Call `freshScope()` from `@srljs/core/testing/harness.js`. It also clears the manifest, the locale and the theme. | Run the tests. |
| A saved preference holds no `savedAt`. | A storage adapter that parses the values it stores. | Stop reading it. | Save a preference and read the stored value. |
| A URL whose parameter can't be decoded, such as `/users/%E0%A4%A`, shows the `*` route. 1.2 failed the navigation, and on a first visit the router didn't start. | An application whose `*` route reads `routeParams.value.rest`, which stays undecoded then. | Show it as text, and don't decode it again without a `try`. | Open such a URL. |
| The library is larger, and the small modules an application starts with share one chunk named `startup`. | A size budget, or a rule that matches chunk names. | Raise the budget. In a project `srl new` wrote, the library's chunk grew from 36 to 42 KB with gzip. | Compare `totals` in the two `artifact.json` files. |

### Going back to 1.2

- Keep `/index.html` as the last name in [the host's rewrite](#the-hosts-rewrite).
- Select the kept release with `srl activate`. Building it again takes the 1.2
  packages.
- Verify it with the CLI that built it, because 1.3 refuses its report.

  ```bash
  npx @srljs/cli@1.2.4 verify-http <artifact> https://example.com
  ```

- Leave the service worker alone. A visitor who has the 1.3 worker gets the 1.2
  worker as an ordinary update.

### From a 1.3 prerelease

- Build every artifact again, Remotes included. The prereleases also wrote
  version 1, and its shape changed between them.
- Ship the new `@srljs/cli` and the new artifact in one deploy to a server that
  runs `srl prerender` or `createRenderer()`. Each release refuses the other's
  artifact, so a rollback takes both back.
- Keep the host's rewrite if you run `1.3.0-ssr.6`. Before that release the
  fallback was `index.html`, so change [the rewrite](#the-hosts-rewrite).
- Run each `srl` command of your scripts once. [The commands](#the-commands) became
  strict after `1.3.0-ssr.6`.
- Give the application a `*` route if it has none. A resolver that rejects with an error
  whose `status` is 404 or 410, such as an `ApiError`, now shows that route at the same URL.
  Through `1.3.0-ssr.6` it failed the navigation and set `navigationError`
  ([A URL that names nothing](routing.md#a-url-that-names-nothing)).
- Check the routes you prerender. The build and `srl prerender` now refuse a page that
  answers 400 or above. That includes a URL no route matches, which used to get a document
  with an empty outlet. Take `status` off an error page you prerender for your host.
- Update a script that matches `its navigation failed.` in the build's output. The line now
  goes on with the cause.
- Look at what a page rendered per request reads. A read no longer follows a redirect to
  another origin, and a cookie your API sets during a render now reaches the visitor. A page
  that leaves for another site answers 200 with the fallback, where it answered 500. Text
  assigned to `innerHTML` throws on the server too
  ([What a page reads and answers](rendering.md#what-a-page-reads-and-answers)).
- Replace a Node server you wrote around `createRenderer()` with
  [`serveArtifact()`](rendering.md#the-server). It also serves the files, sends their headers
  and forwards the API.
- Look for new `srl:takeover` marks if a beacon reads them. What a visitor does on a
  prerendered page before it is live now stays with its record, and each click or typed
  value that is dropped leaves a mark
  ([When the page goes live](rendering.md#when-the-page-goes-live)).

### What 1.3 adds

None of this is needed to upgrade.

`srl preview` serves a built artifact on your machine with the headers a production host
sends, and [`serveArtifact()`](delivery.md#in-node) is that host for a Node server. A page's
URL may now hold a dot, such as `/releases/1.3`, on both and on `srl serve`.

The modules of `@srljs/cli` that the guides import now carry type declarations, so a strict
`tsconfig.json` can include a server, a build script or the test configuration.

A route can have its page ready before the application starts.
[Rendering](rendering.md) says when to choose each way, and when to choose none.

- [Prerendering](rendering.md#prerendered-documents) is stable. `srl build --prerender`
  writes a route's page at build time, and `srl prerender` writes it again after an edit.
- A route can [say which pages it has](routing.md#the-pages-a-route-has) with `pages`. Then
  `--pages` renders them all, and a refresh adds new pages and removes the ones that are gone.
  Nothing reads `pages` without that flag.
- [Rendering on a server](rendering.md#rendering-on-a-server) is experimental.
  No production site has run it yet, so its options, its responses and
  what it can render may change in a minor release. Pin both packages to an exact version
  if you use it, and read its [known limits](rendering.md#known-limits) first.

`createCookieStorage()` keeps the theme and the language in cookies, so a server
can read them. Moving to it resets what each visitor saved, because it never
reads the values that `localStorage` holds for those two. Fall back to them to
keep them.

```js
import { configurePreferences, createCookieStorage, startApplication } from '@srljs/core';

await startApplication({
  configure: () => {
    const cookies = createCookieStorage();
    configurePreferences({
      storage: {
        ...cookies,
        getItem: (key) => cookies.getItem(key) ?? globalThis.localStorage?.getItem(key) ?? null,
      },
    });
  },
  // …
});
```

A server sees only the cookie, so its pages use the default theme until the
visitor chooses one again. To check, save a theme with the old version, deploy,
and load a page.
