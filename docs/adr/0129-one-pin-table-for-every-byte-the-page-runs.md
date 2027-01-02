# ADR-0129: One pin table answers for every byte the page runs

- Status: accepted
- Date: 2026-10-06
- Affects: `source/lib/core/foundation/pins.js`, `source/lib/core/elements/stylesheet.js`, `source/lib/core/remotes/manifest-policy.js`, `source/lib/core/remotes/mfe.js`, `source/lib/core/template/template.js`, `source/lib/core/application/runtime.js`, `source/lib/core/localization/i18n.js`, `source/lib/host/remote-host.js`, `cli/delivery/build.mjs`, `cli/delivery/service-worker.mjs`, `cli/delivery/remote-release.mjs`, `cli/delivery/activate-release.mjs`, `cli/package/interface.mjs`, `cli/checks/importmap-check.mjs`, `tools/checks/verify-deps.mjs`

## Context

A template is executable. Its bindings run against the component, and its static markup can
frame a page or post a form. Whoever can write a remote's folder, a CDN or the manifest
would reach script in the page through a template nobody checks, and a remote's bundle could
seed the shell's login template. `app.manifest.json` is fetched with `no-cache` and can
change after the document did.

Browsers apply import-map pins to modules only, and an engine may ignore them. WebKit has
imported a module whose pin didn't match, and nothing on the page noticed.

Six alternatives lost.

- Digests in the manifest vouch for nothing, because an attacker in this model can rewrite
  the manifest.
- A second inline table, such as a JSON data block, would be a second place to keep in step
  with the import map, and a second answer to whether the CSP covers it. The import map
  already holds pins, sits in the document and is admitted by hash.
- A check of the user agent names an engine and no behaviour, and its list is wrong the day
  an engine changes.
- A remote module can't be verified in script before it is imported. The CSP refuses `blob:`
  scripts, and a verified copy would break the remote's relative imports.
- Refusing `<iframe>` in templates would remove a supported sink and close nothing a pin
  doesn't. Its `[src]` and `[srcdoc]` go through sinks, and ADR-0128 refuses a static
  `srcdoc`.
- Refusing every stylesheet from another origin would push an application to load its web
  font's stylesheet from script, which pins nothing. Some free font licences forbid hosting
  the files.

## Decision

The integrity block of the page's import map is the page's one pin table.
`@core/foundation/pins.js` reads it, and every loader fetches under `pinned(url)`, so
changed bytes fail their request.

- The build pins every chunk, template file, template bundle and locale file, the
  stylesheet, and every asset a composed remote publishes. The stylesheet's `<link>` repeats
  its pin, because browsers read a stylesheet's integrity only from the element.
- A stylesheet on another `https:` origin stays when its `<link>` carries a SHA-2
  `integrity` and a `crossorigin`. The browser checks that pin, the build never fetches the
  file, and the reported CSP adds the origin to `style-src`. Any other stylesheet outside
  `/assets/` is refused, and the message names both attributes.
- Remote pins come last in the block. Composition removes and appends them, so a recomposed
  shell keeps its order, and a rollback restores the same bytes.
- Admission requires every remote asset, whatever its type, to match the page's pin. It
  requires a pin for every template file a remote announces, for the shell's
  `templateBundle` and for every `i18n.bundleFiles` value. A built remote publishes an asset
  record for each split template and each locale file, which is how composition learns their
  digests.
- A remote's template bundle seeds only URLs under its entry's directory. A remote's locale
  bundle merges only keys under the remote's name, and loads a file only when the page pins
  it.
- A shell bundle that fails its pin seeds nothing, and each template then loads under its
  own pin. A remote bundle that fails its pin fails the remote.
- The service worker precaches against these pins, and stores a file under `/assets/` only
  when its request carried integrity
  ([ADR-0088](0088-the-service-worker-is-generated-from-the-artifact-report.md)).
- Release activation verifies the release's bytes before it moves the pointer.
- The production CSP sets `form-action 'self'`. Templates refuse `<object>` and `<embed>`,
  which `object-src 'none'` blocks in a built artifact.

Before the first remote loads, `pinsEnforced()` proves that this engine enforces the pins.

- Every import map carries three fixed `data:text/javascript` URLs. Two hold
  `export const probe = true;` and differ only in their fragments. One of them has the
  matching digest. `@core/foundation/pin-probe.js` resolves to the other, pinned to the
  digest of zero bytes. The third URL holds no bytes and carries that empty digest as its
  match.
- All three pins must be there, and `import.meta.resolve()` must return each URL unchanged,
  so no remapping can put a network resource in their place.
- Both matching controls must import and return the exports they should. That proves that
  the CSP permits both digests. Only then does a `TypeError` from the mismatch prove
  enforcement. A rejected import alone is never proof, because a transport, a MIME type or a
  syntax error could cause it. The fixed URLs have none of those.
- A missing or edited pin, a remapped URL, a failed control or any other rejection refuses
  remotes, and the next remote asks again. An engine that imports the mismatch refuses them
  for the life of the page, and the error names the engine.
- The production CSP admits the controls by their exact hashes, so it needs no `data:` or
  `blob:` script source. `srl check importmap` reports both hashes beside the inline map's
  for a source deployment.

Under source delivery, `npm run verify` walks each remote's import graph. It requires a pin
for every module, Element stylesheet, announced template and locale file it reaches, also
outside the entry's directory. The stylesheets come from the project model's `styles: true`
declarations. An Element's stylesheet is fetched under its pin before its rules are adopted
or its tag is defined.

## Consequences

- A changed template, bundle, locale file, stylesheet or remote asset fails its request and
  never reaches the page.
- On Chromium, every page that mounts a remote logs the probe's refusal as a console error.
- An engine that ignores import-map pins runs no remotes. The shell still runs there, and
  its own chunks go unverified.
- The author of a pinned external stylesheet updates the digest when the service changes its
  bytes. Until then the page falls back to the next font. The service has to answer with
  CORS headers.
- Fonts and images such a stylesheet loads aren't pinned. The build can't see them, so a
  deployment adds their origin to `font-src` itself.
- Under source delivery, an edit to a remote's files means a new pin in `index.html`. The
  shell's own templates and Element stylesheets stay unpinned there, like its `/src/`
  modules.
- Under source delivery without `bundleFiles`, a changed manifest can still point the
  shell's `i18n.bundles` at another same-origin JSON file. `t()` renders text, so that
  reaches words and no markup.
- An engine signal for import-map integrity, or a CSP directive that requires integrity on
  every subresource, would replace the probe or the per-loader pins.
- Reopen this if the build should fetch and pin an external stylesheet itself.
