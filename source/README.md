# @srljs/core

**srl** (**s**ource **r**uns **l**ive) is an Angular-inspired library for reactive
web components. It includes signals, templates, routing, forms, localization,
authentication, remote applications, and a component collection.

The browser can load the library and your application as source files through
an import map. Types and templates can be checked without compiling the app.
A separate production build is available through [`@srljs/cli`](https://www.npmjs.com/package/@srljs/cli).

## Install

```bash
npm install @srljs/core
```

For a project on an earlier release, the
[upgrade guide](https://github.com/BernardoGiordano/srl/blob/main/docs/guide/upgrading.md)
lists what the application and its host change.

### Direct browser loading

Serve these package directories from the same origin as your application.

```text
node_modules/@srljs/core/lib/          -> /lib/
node_modules/@srljs/core/components/   -> /components/
```

Copy the JSON from `node_modules/@srljs/core/lib/importmap.json` into an
`<script type="importmap">` element. It maps the browser specifiers and pins
the vendored runtime files with integrity hashes. The CLI scaffold writes
this setup for you. The [example document](https://github.com/BernardoGiordano/srl/blob/main/example/index.html)
shows a complete import map.

Your source then imports the library under the name a bundler uses.

```js
import { defineComponent, SignalElement } from '@srljs/core';
import { UiTable } from '@components/data/ui-table.js';
```

The import map sends `@srljs/core` to `lib/srl-core.js`, which re-exports the
same names as the core bundle from the modules under `lib/`. A deep path such
as `@core/elements/component.js` loads the same module, so mixing the two
keeps one element registry. Import each component by path, because loading a
component's module registers its tag.

An application can map other npm packages too. The CLI's development server serves the
ones the import map names under `/npm/`, and the
[delivery guide](https://github.com/BernardoGiordano/srl/blob/main/docs/guide/delivery.md#browser-packages-from-npm)
shows the entry to add.

### Node.js or a bundler

Use the package exports when an import map is unavailable.

```js
import { defineComponent, SignalElement } from '@srljs/core';
import { UiTable } from '@srljs/core/components';
```

The component bundle imports the core bundle, so both use the same element
registry. The bundles include component templates. Direct browser loading
fetches each template beside its component module.

## A component

```js
import { defineComponent, SignalElement } from '@srljs/core';

export class GreetingCard extends SignalElement {
  name = 'world';
}

await defineComponent({
  tag: 'greeting-card',
  element: GreetingCard,
  module: import.meta.url,
});
```

The sibling `greeting-card.html` contains its template.

```html
<h1>Hello, {{ name }}</h1>
```

The template checker checks bindings against the class. The
[component guide](https://github.com/BernardoGiordano/srl/blob/main/docs/guide/components.md)
explains dependencies, styles, and data loading.

## Types

The source modules carry JSDoc types, and the package ships declarations
generated from them. Package exports resolve to their declarations without
extra configuration. For direct browser imports, extend the published base
configuration from your repository root.

```json
{
  "extends": "@srljs/core/tsconfig.base.json",
  "include": ["web/**/*.js"]
}
```

The base configuration resolves `@core/` and `@components/` for the type
checker. The CLI scaffold writes this file too.

## Tools and documentation

`npx @srljs/cli new my-app` writes a project that depends on this package. The
CLI also serves source with live updates, checks templates, and builds a
production artifact.

Pages render in the browser unless you ask for more. The CLI can prerender a route at
build time or render it on a server, and the
[rendering guide](https://github.com/BernardoGiordano/srl/blob/main/docs/guide/rendering.md)
helps you choose.

This package ships the documentation for its version. `llms.txt` at the package
root lists every guide, reference page, and decision record under `docs/`. A
source comment that cites `ADR-0002` refers to `docs/adr/0002-*.md`. The
[repository](https://github.com/BernardoGiordano/srl) holds the same pages and a
working example.

## Runtime dependencies and license

The runtime uses Lit 3.3.3 and `@preact/signals-core` 1.14.4. Their browser
files are also committed under `lib/vendor/`. That directory includes
`@tailwindcss/browser` 4.3.3 for development pages that use it. The package
records licenses in `lib/vendor/LICENSES.md` and file provenance in
`lib/vendor/provenance.json`.

The package is MIT licensed. See [LICENSE](LICENSE).
