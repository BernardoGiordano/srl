# ADR-0083: A locale bundle is hash-named and immutable

- Status: accepted
- Date: 2026-08-30
- Affects: `cli/delivery/build.mjs`, `source/lib/core/remotes/manifest-policy.js`, `source/lib/core/localization/i18n.js`

## Context

Startup waits for the locale before the first render, because a component would otherwise
show untranslated text first. A bundle at a fixed URL has to be revalidated on every load,
so each repeat visit would wait for that answer.

A bundle is declared as a URL pattern with `{locale}` in it. Two locales have different
bytes and so different hashes, and no substitution produces those. Something has to say
which file answers for each resolved URL.

Two alternatives lost.

- The build can't rewrite the pattern as it rewrites template URLs. Those sit in modules the
  build transforms, and a locale bundle is declared in `app.manifest.json`, which the
  runtime fetches as data.
- A list of locale files, as `templateFiles` is, lacks the pairing. The runtime starts every
  URL on that list. For a locale it computes one URL and has to find that URL's file, so it
  would work out what the build already knew.

## Decision

- The build emits each bundle under `assets/`, and the path mirrors the declared one.
  `/i18n/en.json` becomes `/assets/i18n/en-<hash>.json`, which the rule for `assets/`
  already makes immutable.
- `i18n.bundleFiles` in the emitted manifest maps each declared URL to its file.
- The declared URL stays the bundle's identity. `load()` keys its cache on it, and only the
  `fetch` reads `bundleFiles`. Development has no such field, because the declared URL is
  the file there.
- Admission checks the mapping with the rest of the document (ADR-0010). A key has to be a
  URL that `bundles` and `supportedLocales` resolve to, and a value has to carry the page's
  pin ([ADR-0129](0129-one-pin-table-for-every-byte-the-page-runs.md)).
- The build proves the mapping before it publishes. Each file must exist, be hash-named and
  hold the bytes its hash names. A wrong one would be a locale that loads empty behind a
  year-long cache. Composition runs the same check.
- A Remote's locale files keep their declared names. Their base carries the Remote's
  release, so their URLs change with each deploy. `registerMessages` takes a pattern and
  nothing else, and a mapping would widen that interface. Those files are pinned instead
  (ADR-0129).

## Consequences

- A locale that didn't change isn't fetched again after a deploy.
- The fallback preloads no locale. `preferredLocale()` chooses from a stored preference and
  the browser's languages, so a hint for the default would cost some visitors a bundle they
  never read. A prerendered document hints the locale its page read
  ([ADR-0153](0153-a-prerendered-document-has-its-own-head.md)).
- Reopen this for an application with one locale, where nothing has to be predicted and the
  hint would be free.
