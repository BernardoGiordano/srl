# Architecture map

## Glossary

These terms describe the boundaries used throughout the guide.

| Term | Meaning here |
|---|---|
| **Module** | An implementation behind one interface |
| **Interface** | Everything callers and tests must know: exports, configuration, ordering, errors and performance characteristics |
| **Depth** | How much behaviour and leverage sit behind an interface |
| **Seam** | A place where behaviour can vary without editing the caller |
| **Adapter** | A concrete implementation satisfying an interface at a seam |
| **Leverage** | What each caller gains from one implementation |
| **Locality** | Change, knowledge, bugs and verification concentrated in one place |
| **Element** | A custom element defined with `defineComponent` |
| **Application** | Any root directory holding an `index.html`; the tools discover them |
| **Remote** | A separately deployed micro-frontend, admitted by `app.manifest.json` |

## The dependency rule

```
application  ->  components  ->  { host }  ->  { core, auth }
                                                 auth -> core
```

Dependencies point in one direction. `core/` never imports `auth/`. The remote
module asks the injector for `REMOTE_HOST`, and `host/runtime.js` installs the
default provider. An application can replace that provider with its own policy
without changing core.

`npm run verify` also rejects application imports inside `source/`. This keeps
the published library independent of the example application.

## Replaceable boundaries

Each row shows the interface and the implementations that exercise it. Some
boundaries have one production implementation and a test adapter.

| Seam | Interface | Adapters |
|---|---|---|
| UI preference storage | `configurePreferences({ storage })`, `createMemoryStorage()` | browser `localStorage`, memory, a write-counting spy in the table suite |
| Page environment | `PageEnvironment` in `core/foundation/types.d.ts`, installed with `useEnvironment()` or `startApplication({ environment })` | the live tab (`browserEnvironment()`) and an incoming request (`requestEnvironment()`), the second also run in Node. ADR-0147 |
| Application scope | `ScopeCarrier` in `core/foundation/types.d.ts`, installed with `useScopeCarrier()` | one scope per tab (default), Node's `AsyncLocalStorage` with one scope per request, and the harness's `freshScope()`. ADR-0152 |
| Collection standard text | `configureCollectionText({ resolve })` | the message table (default), an application resolver, the suites' dictionary |
| Auth token storage | `TokenStore` in `auth/types.d.ts`, built against `auth/session-policy.js` | supplied by the application: `example/src/auth/` carries three (`MemoryTokenStore`, `BffCookieTokenStore`, `DpopTokenStore`). The library ships none, because a store is where a backend's endpoints and field names live |
| Dependency injection | `token()`, `provide()`, `inject()` | every service an application or a suite provides |
| Template grammar and DOM sinks | `core/template/dialect.js` | the runtime compiler and the static template checker |
| Template tree | `TreeAdapter` in `core/template/types.d.ts`, read by `core/template/reader.js` | the browser's `<template>` (`core/template/dom-tree.js`) and parse5 (`cli/checks/template-tree.mjs`), held to one fixture table. ADR-0146 |
| Table row matching | `ui-table.filterPredicate` | the built-in matcher and an application predicate |
| Remote host context | contract in `core/remotes/mfe.js`, adapter `createRemoteHostProvider()` | one shipped adapter plus the fakes in three suites. Load-bearing at one: the seam exists to keep `core/` from importing `auth/` |
| Outbound HTTP transport | `new ApiClient(baseUrl, { fetch })` in `core/http/client.js` | `sessionFetch` (the signed-in path, in `auth/`), a remote's `host.auth.fetch`, and the recorded transport in the library suite. Same reason as the row above: the client is `core/` and the session is not |
| Reactive primitives | `@core/foundation/reactive.js` | one, the vendored `@preact/signals-core`. One on purpose: the module is the replacement point for the day signals change, and `vendor/provenance.json` names it as the only importer |

## Where to change X

| Change | File |
|---|---|
| The template grammar, a directive, an attribute-to-sink mapping | `source/lib/core/template/dialect.js`, which also generates `docs/reference/template-dialect.md` |
| How template markup is read and compiled | `source/lib/core/template/reader.js` (lift and tree), `compiler.js` (the walk, Node-safe), `template.js` (linking to lit) |
| What a binding expression may say | `source/lib/core/template/expression-parser.js`, `expression.js` |
| Sanitisation or a Trusted Types policy | `source/lib/core/template/security.js` |
| How a tag, class and template relate | `source/lib/core/elements/component.js` |
| Which markup an Element's stylesheet reaches | `source/lib/core/elements/style-scope.js` — the one rewrite the browser, the build and the project model share; `stylesheet.js` adopts it during source delivery |
| How anything is put on screen on demand | `source/lib/core/elements/mount.js` |
| Route matching, guards, child routes, link interception | `source/lib/core/navigation/router.js` |
| What a route writes into the document's head | `source/lib/core/navigation/head.js`, and `cli/delivery/document-head.mjs` for a prerendered document |
| The order of application startup | `source/lib/core/application/runtime.js` |
| What startup reads about the page | `source/lib/core/foundation/environment.js`, both adapters |
| What a remote may do | `source/lib/core/remotes/mfe.js` (contract), `source/lib/host/remote-host.js` (adapter) |
| What `app.manifest.json` may hold, and what an absent section means | `source/lib/core/remotes/manifest-policy.js`, which `tools/checks/manifest-schema.mjs` turns into the published JSON Schema |
| Where a UI preference is stored | `source/lib/core/preferences/persistence.js` |
| How an application talks to its API | `source/lib/core/http/client.js` (the client), `source/lib/auth/session-fetch.js` (the authorized transport) |
| Locale negotiation, plurals, formatters | `source/lib/core/localization/i18n.js` |
| Staleness, abort and failure state of one asynchronous read | `source/lib/core/foundation/resource.js` |
| Identity, refresh and reader lifetime of the example's shared order | `example/src/state/order-records.js` |
| The collection's own strings | `source/components/internal/text.js` |
| What "filtered" means | `source/components/data/filter-descriptor.js` |
| Which names `@srljs/core` offers, in a bundle and in an import map | `cli/package/door.mjs` decides, `tools/delivery/package-bundle.mjs` writes `dist/srl-core.js`, and `cli/package/entry.mjs` writes `source/lib/srl-core.js` |
| The mounts `/lib/`, `/components/` and the specifiers they serve | `source/package.json` — the library declares them; `cli/package/interface.mjs` reads them for the dev server, the test runner, the benchmark origin and the delivery tooling |
| How a prerendered page becomes live, and what it loses | `source/lib/core/elements/takeover.js` on every page, and `carried.js` beside it, which only a rendered document runs |
| What a host sends with a built artifact, and which document answers a URL no file has | `cli/server/host.mjs` reads it from the artifact's report; `srl preview`, a production Node server, the artifact test origin and the benchmark origin serve by it |
| What a page's render is, whichever renderer runs it | `cli/delivery/page-render.mjs` — the interface, which render may become a document, and how the document is written; `chrome-renderer.mjs` beside it and `cli/server/pool.mjs` are its two adapters |
| Which pages an application has | `pages` on a route in `source/lib/core/navigation/types.d.ts`; `cli/delivery/page-list.mjs` asks for them inside the running page, and the build, a refresh, `srl pages` and `verify-http` read the answer |
| How a page renders without a browser | `cli/server/` — `dom.mjs` (the DOM), with `controls.mjs`, `overlays.mjs`, `events.mjs`, `names.mjs`, `selectors.mjs`, `style.mjs` and `trusted-types.mjs`; `page.mjs` (one page's globals) and `cookies.mjs`; `worker.mjs` (one thread), `pool.mjs` (all of them), `renderer.mjs` (a server's answers) |
| Where a page rendered in Node may differ from Chrome's | `GAPS` in `cli/test/renderer-parity.test.mjs` |
| How a request reaches an upstream | `cli/origin/forwarding.mjs` — an origin's `route`, and `forwardRead` for a page rendered in Node |
| How a URL becomes a file, and what may answer a request that has none | `cli/origin/index.mjs` — mounts, the traversal refusal, the directory index and the history fallback; the dev server, the host of a built artifact, the prerender, the benchmark origin, the artifact test origin and the test runner preset are adapters over it |
| How a project's component tests reach the library and the application | `cli/testing/web-test-runner.mjs`, the preset `srl new` projects and this repository both run |
| Which directories are applications, and where the repository's root is | `cli/layout.mjs` |
| What a saved file does to a page that is already open | `cli/dev/updates.mjs` owns the watching, the URL identity and the delivery; `cli/dev/update-client.js` decides whether a change is a template revision, a component stylesheet revision, a stylesheet swap or a reload |
| What a failure in the page tells the terminal | `cli/dev/update-client.js` turns it into a diagnostic and posts it; `cli/dev/updates.mjs` maps its URL to a file and prints it |
| What a correct srl project, application and component are made of | `cli/scaffold/` — `project.mjs` for `srl new`, `application.mjs` and `component.mjs` for `srl generate`; `tools/fixtures/installed-layout.mjs` owns the dependency set its installed adapters prove |
| What a package ships besides its source | `tools/delivery/package-bundle.mjs` writes `source/dist/`; `tools/delivery/package-types.mjs` writes `cli/dist/`; `tools/delivery/package-docs.mjs` copies `docs/` and writes `llms.txt` |
| What static discovery knows about the project | `cli/project-model/` |
| How public inputs, internal state, inherited declarations, events and projection names become one Element | `cli/project-model/parse.mjs`, resolved by `cli/project-model/index.mjs` |
| What a message is, which bundle answers for a file, and whether a reference resolves | `cli/message-catalog/` — the verifier, `cli/checks/message-check.mjs` and the editor are adapters over it |
| How an editor consumes the project model and template checker | `cli/language-server/`; editor launchers live under `editors/` |
| How an agent or an ecosystem tool reads the project | `cli/mcp/server.mjs` over the check runner, the model and the shipped docs; `cli/project-model/custom-elements.mjs` writes the Custom Elements Manifest |
| What one editor session owns, and when it starts, stops or restarts | `editors/vscode/session.cjs`; the watchers it needs are registered by `cli/language-server/server.mjs` |
| How an incomplete editor template becomes context, scope, typed members and edit ranges | `cli/language-server/semantics.mjs` |
| Which authoring form a document is written in, what each editor feature may ask of it, and the binding syntax the answer is written in | `cli/language-server/authoring.mjs` — one view over an external srl template or a module's inline Lit templates |
| What a command takes, and what it says to a mistyped flag | `cli/commands/table.mjs` declares it; `index.mjs` beside it reads a command line, `help.mjs` prints `--help`, and `tools/checks/command-reference.mjs` writes the reference page |
| A dependency or layering rule | `tools/checks/verify-deps.mjs` |
| Whether an application's import map still matches the library it installed | `cli/checks/importmap-check.mjs`, which a consumer runs because the failures are blank pages |
| Which checks `srl check` and the build run, and the one list they report | `cli/checks/index.mjs`; each check returns `Diagnostic[]` and `cli/diagnostics/` prints them |
| What each diagnostic code means | `cli/diagnostics/catalog.mjs`, printed by `srl check --codes` |
| What tsc has to know to resolve `@core/` | `source/tsconfig.base.json` — published, extended rather than copied, resolves into the declaration tree; `source/tsconfig.source.json` resolves the same prefixes into the source for this repository |
| Whether the published tarballs work when installed | `tools/checks/pack-check.mjs` — runs `srl new` from an installed CLI, installs the project it wrote, generates a component, commits, and runs the scaffolded check and build scripts |
| Whether an installed editor does what the plugins claim | `tools/conformance/` — installs the packed extension into a real editor and drives one scenario list through it |
| A performance budget | `tools/benchmark/budgets.json` |
