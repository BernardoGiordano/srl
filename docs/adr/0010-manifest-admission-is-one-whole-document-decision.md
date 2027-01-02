# ADR-0010: Manifest admission is one whole-document decision

- Status: accepted
- Date: 2026-08-12
- Affects: `source/lib/core/remotes/manifest-policy.js`, `source/lib/core/remotes/types.d.ts`, `source/lib/core/remotes/app.manifest.schema.json`, `tools/checks/verify-deps.mjs`, `tools/checks/manifest-schema.mjs`, `cli/scaffold/application.mjs`

## Context

The browser fetches `app.manifest.json` on every load. The manifest decides where code is imported from, where the API lives, which path each remote owns and which files seed the locale and template caches.

Checking fields one at a time misses the dangerous cases, because each of them is valid on its own. An API base on another origin is a valid string. Two remotes claiming `/billing` are two valid entries. A mount that swallows another remote's subtree only misbehaves later, inside the router.

An application with no remote and no API has nothing to say in those sections. Once a section may be absent, a misspelled `remotes` would read as "no remotes" and start a page without them.

## Decision

`manifest-policy.js` admits the whole document before anything reads it. Code downstream reads the admitted value, which is normalized, checked for collisions and frozen. No other module parses the raw manifest.

- Every URL in the manifest must be a same-origin, root-relative path. Admission rejects anything else and never repairs it, because a repaired URL is a tampered file that loaded anyway. Remote code runs in the shell's realm and the API base receives authorization, so neither may leave the origin.
- Every section is optional. Admission owns every default. `startApplication` fills in nothing before it, because policy would then sit in two places. A default stands in for a missing section and never for a bad value.
- Admission refuses a key it does not know, so a misspelled section fails at startup. A key that starts with `$` is an annotation, and every object with a fixed set of keys allows it.
- A plain application and a host share one manifest shape. Two shapes would split admission, and an application that adds a remote would have to change shapes.
- `tools/checks/manifest-schema.mjs` generates the JSON Schema from `MANIFEST_KEYS`, because a handwritten one drifts when admission learns a key.

The module's one import is `foundation/paths.js`, which imports nothing. `npm run verify` loads it in Node and admits every checked-in manifest with the rules the browser applies, so a bad manifest fails in CI before it fails in production.

## Consequences

- A new manifest key needs an admission rule, an entry in `MANIFEST_KEYS` and a schema entry. Generation fails until they agree.
- The schema can't express a rule that needs the whole document or the page, such as an import map pin or two remotes on one mount. Admission keeps those rules.
- An application that calls an API decides what an absent `manifest.auth` means to it.
- Cross-origin authentication can't be expressed in the manifest. It belongs to the deployment, with CORS, a token for that audience and a CSP that allows it.
- A manifest compiled into the build instead of fetched at runtime would reopen this, because it has a different threat model. So would a section that admission can't default safely.
