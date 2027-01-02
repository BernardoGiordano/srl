# ADR-0118: A record keyed by outside data has no prototype

- Status: accepted
- Date: 2026-09-14
- Affects: `source/lib/core/localization/i18n.js`, `source/lib/core/remotes/manifest-policy.js`, `source/lib/core/http/client.js`, `source/lib/core/forms/group.js`, `source/lib/test/localization/i18n.test.js`, `source/lib/test/remotes/manifest-policy.test.js`, `source/lib/test/http/client.test.js`, `source/lib/test/forms/forms.test.js`

## Context

`JSON.parse` turns `"__proto__"` into an ordinary own key. When such a key meets a plain
object, a write with an object value replaces that object's prototype, and a string is
discarded. A read of `constructor` or `toString` finds a member of `Object.prototype` that the
data never declared. Both happen without an error.

Three alternatives lost.

- A list of refused names at each site would have to track `Object.prototype`, and it would
  refuse keys that are legitimate data. `cli/message-catalog/` keeps a message named
  `__proto__`, so the checker and the runtime would disagree.
- A `Map` would change `AppManifest.templateGroups`, `ApiError.fields` and `messageTable`, which
  applications read with property access.
- `Object.hasOwn` at every read of a record the runtime hands out is a guard each consumer has to
  remember.

## Decision

- A record the runtime builds from keys it did not author is created with `Object.create(null)`.
  The template groups, every message table in `i18n.js` and `ApiError.fields` are such records.
- A record the author supplies is read through its own keys when the key is data.
  `FormGroup.patch` and `FormGroup.leafAt` check `Object.hasOwn(this.fields, name)` first.
- A new site that builds a record from outside keys follows this rule.

Three sites need nothing more.

- `admitBundleFiles` accepts only URLs the admitted patterns resolve to.
- Route definitions name the router's parameters, and the author writes those.
- `createElement` writes each prop through the property sink, which refuses `__proto__`,
  `constructor` and `prototype` (ADR-0128).

## Consequences

- Property access, `Object.keys`, `Object.entries`, spread and `JSON.stringify` work as usual on
  such a record. `record.hasOwnProperty(key)` throws, and so does interpolating the record into a
  string. `messageTable` is exported, so its readers use `Object.hasOwn`.
- A consumer with a real need for a prototype method on one of these records would reopen this.
