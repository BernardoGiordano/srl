# Application startup

An application starts with one call in `main.js`. It supplies configuration and
providers; the library runs the startup steps in order.

```js
import {
  AUTH_SESSION,
  AuthSession,
  configureTheme,
  inject,
  provide,
  startHostedApplication,
} from '@srljs/core';

import { CookieTokenStore } from './auth/cookie-token-store.js';

await startHostedApplication({
  configure: () => configureTheme({ defaultTheme: 'system' }),
  providers: () => {
    provide(AUTH_SESSION, () => new AuthSession(new CookieTokenStore('/auth')));
  },
  ready: () => inject(AUTH_SESSION).init(),
  root: { load: () => import('./app-root.js').then((m) => m.AppRoot) },
});
```

`CookieTokenStore` stands for the application's own token store. The library
ships none, because a store holds one backend's endpoints and field names.
[Authentication and remotes](auth-and-remotes.md) describes the interface, and
the example application carries three stores to adapt.

Use `startApplication` when an application has no remotes. `startHostedApplication` adds the default `REMOTE_HOST`
provider before the application's providers run. The example uses it for its
remotes, and an application can replace that provider with its own policy.

Every hook is optional. The library awaits each step before moving to the next.

| Step | Work |
|---|---|
| `configure` | Apply synchronous settings such as themes and preference storage. |
| `manifest` | Fetch and admit `app.manifest.json`. |
| `templates` | Start loading templates according to the manifest. |
| `locale` | Load the initial language before rendering. |
| `providers` | Install application services in the injector. |
| `ready` | Settle work needed before mounting, such as session restoration. |
| `root` | Load, define, and mount the root element. |

## The page environment

Startup reads the page through one environment. It holds the URL and base, the
visitor's languages and colour scheme, the preference store, the import map and
the `<html>` element. The library reads it at call time, so an environment
installed after the imports still applies.

`currentPath`, `queryParams` and `resolvedTheme` take their value on their first
read. Install an environment before that, because they keep the value until a
router starts or the theme is configured.

| Adapter | Reads |
|---|---|
| `browserEnvironment()` | The live tab, on every access. Installed by default. |
| `requestEnvironment(request, options)` | A request's URL, `Accept-Language` and `Sec-CH-Prefers-Color-Scheme`. It has no element, and no store unless `options` gives one. |

`startApplication({ environment })` installs one before the first step.
`useEnvironment()` installs one directly, which lets a test fix the visitor
without touching the tab.

```js
import { requestEnvironment, useEnvironment } from '@srljs/core';

useEnvironment(
  requestEnvironment({
    url: 'https://shop.example/orders?lang=it',
    headers: new Headers({ 'Accept-Language': 'it-CH, en;q=0.5' }),
  }),
);
// …
useEnvironment(); // the browser's again
```

`requestEnvironment` describes a request to code that runs in Node without a page.
[Rendering on a server](rendering.md#rendering-on-a-server) builds a whole page. ADR-0147.

## The application scope

The injector, the manifest, the locale and its messages, the theme, the router,
the preferences configuration and the page environment live in one application
scope. A browser has one per tab, and an application there never names it.

A server has one per request, and [the renderer](rendering.md#rendering-on-a-server)
gives each page its own. Your code only has to keep a visitor's state inside it.

Code that uses the library's modules in Node without the renderer installs an
`AsyncLocalStorage` once and runs each request in a scope of its own.

```js
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestEnvironment, runInScope, startApplication, useScopeCarrier } from '@srljs/core';

useScopeCarrier(new AsyncLocalStorage());

/** @param {Request} request */
function start(request) {
  return runInScope(() => startApplication({ environment: requestEnvironment(request) }));
}
```

A new scope is empty, so each request installs its own providers. Compiled
templates and component definitions stay one per process, because they are the
same for every visitor.

A module-level variable or signal of the application is shared between requests.
Keep state that follows the visitor in a service, or declare it with `scoped()`
or `scopedSignal()`.

```js
import { scopedSignal, signal } from '@srljs/core';

export const draft = scopedSignal(() => signal(''));
```

On a server `startApplication` never returns, because the renderer starts the
application once per page. Put what a tab does afterwards, such as
`registerServiceWorker()`, after the call. Put what every page needs in a hook.
[ADR-0152](../adr/0152-one-scope-holds-an-applications-module-state.md) records the
scope and [ADR-0162](../adr/0162-a-thread-renders-pages-over-a-dom-of-its-own.md) the
renderer.

## The manifest

`app.manifest.json` sits beside `index.html`. Every section is optional, so an
application with one locale, no remotes and no API can ship this much.

```json
{
  "$schema": "../node_modules/@srljs/core/lib/core/remotes/app.manifest.schema.json",
  "i18n": { "defaultLocale": "en", "bundles": ["/i18n/{locale}.json"] }
}
```

| Section | Holds | When absent |
|---|---|---|
| `i18n` | `defaultLocale`, `supportedLocales`, `bundles` URL patterns | One locale, `en`, with no bundles |
| `auth` | `apiBaseUrl`, the root-relative base of the application API | `manifest.auth` is undefined |
| `remotes` | One entry per micro-frontend, described in [authentication and remotes](auth-and-remotes.md) | No remotes |
| `templateBundle`, `templateGroups`, `templateFiles` | Template delivery, written by `srl build` | Templates load on demand |

`defaultLocale` and `supportedLocales` stand in for each other. With only
`defaultLocale`, that locale is the only one supported. With only
`supportedLocales`, the first one is the default.

Admission refuses a key it does not know, so a misspelled section fails at
startup and does not read as an absent one. A key starting with `$` is an
annotation, as `$schema` and `$comment` are. A present section is checked in
full, and a bad value is refused, never replaced by its default.

`$schema` points an editor at the JSON Schema the library ships, which gives
completion and underlines a wrong key as you type. The schema is generated
from the admission policy. Admission still has the final word, because some
rules, such as the import map pin and two remotes on one mount, need the whole
document and the page.

## Template loading

The manifest chooses how templates enter the cache.

- `templateBundle` fetches a combined bundle. A missing bundle slows startup
  but does not stop it.
- `templateGroups` starts the entry group early. Other groups start when a
  component in their chunk first asks for a template.
- `templateFiles` starts the development templates without chunk grouping.

With `--templates split-lazy`, the manifest carries none of these keys and the
step has no template work.

## Timings and failure

The return value lists the steps that ran and their durations.

```js
const started = await startHostedApplication({ /* … */ });
started.steps; // [{ name: 'configure', duration: 0.6 }, …]
```

Each step also emits a `srl:startup:<step>`
[User Timing](https://developer.mozilla.org/en-US/docs/Web/API/Performance_API/User_timing)
measure. Profilers and benchmarks can read it without the return value.

`ApplicationStartupError` names the failed step and preserves the original
error as `cause`. Its `code` is `runtime/startup`. Root mounting uses the same
definition check as routes and outlets.

## Failures during development

`srl serve` prints what fails in the page, so a blank page has a reason in the
terminal. The page reports four kinds of failure.

| Code | Severity | Cause |
|---|---|---|
| `runtime/startup` | error | A startup step failed. |
| `runtime/module-load` | error | A module, or one it imports, did not load. |
| `runtime/uncaught` | error | An error with no code of its own reached the page. |
| `runtime/unknown-binding` | warning | A template read a name nothing answers. |

An error whose `cause` carries a catalogued code is printed under that code,
such as `templates/expression-syntax` for a binding that does not parse. Each
line names the file the failing URL is served from. Errors also appear in a
panel at the bottom of the page.

The server prints a report only when a page on its own origin posts it as
JSON. Each report prints as one line, with control characters written as
escapes such as `\x1b`, so a page can't drive the terminal.

```text
  FAIL runtime/startup  node_modules/@srljs/core/lib/core/application/runtime.js:156:11: Application startup failed at step "manifest": /app.manifest.json has a key admission does not know, "remots". …
```

A startup failure is thrown inside the library, so its place is the library's
file, and the message names the step and the cause.

The reporting is injected by the development server. The file on disk and the
production build carry none of it. A suite or a staging build can install its
own reporter for unknown names with `reportUnknownNames` from `@srljs/core`.
