# ADR-0169: Only a rendered page loads the rules for one

- Status: accepted
- Date: 2027-01-02
- Affects: `source/lib/core/elements/carried.js`, `source/lib/core/elements/takeover.js`, `source/lib/core/application/runtime.js`, `source/package.json`, `cli/delivery/document-head.mjs`, `cli/delivery/artifact-report.mjs`, `cli/delivery/document-reader.mjs`, `cli/package/interface.mjs`, `cli/package/entry.mjs`, `tools/delivery/package-bundle.mjs`

## Context

The rules for a page that arrives rendered are the routed chain, the visitor's input and the
marks a loss leaves (ADR-0150, ADR-0161). An application without documents never needs them,
and they are about 2.4 KB of its JavaScript, minified with gzip.

A chunk for them has two risks. A rendered page makes one more request, and ADR-0156
measured about 10 ms for one on slow 4G. The visitor's input is also held later, and a click
nobody holds is lost.

Two layouts were built and measured against a library that holds everything, at 150 ms, 1.6
Mbit/s and a 4x CPU slowdown. "Held" is when input is first held on a fresh application's
home page, and "live" when the last host has taken over.

| Layout | Application | Held | Live |
|---|---|---|---|
| Startup imports the chunk, with a `modulepreload` | -2.3 KB | +5 ms | 0 ms |
| This decision | -2.4 KB | -199 ms | +1 ms |

Seven alternatives lost.

- Without a hint, startup's import of the chunk comes a round trip too late, because the
  browser learns of it once the entry runs.
- With a hint, the listeners still arrive after startup at best, and as late as the chunk
  does. A click in that gap is lost, and a submit loads the page again with its fields in
  the URL.
- Keeping the listeners in the library leaves no gap. It saves a third less, and the
  rendered page is live later.
- Moving only the input rules saves less, and the pages that need the routed chain are the
  same ones.
- Shorter messages in the marks save 0.2 KB, and a beacon would have to translate them.
- The rules for a host can't move too. A clone of a live host holds an earlier render on any
  page, and its connect can't wait for a request.
- A build flag that leaves the rules out would break later renders. `srl prerender` and a
  server render a build that is already finished, and it may have been built without them.

## Decision

`carried.js` holds the rules. `takeover.js` keeps what every page needs, which is when a
host may connect and what it keeps of its earlier render.

- Every rendered document runs the chunk as a module script of its own, ahead of the entry.
  Module scripts run in document order, so input is held before the library has arrived.
- The module imports nothing, because anything it imported would have to arrive first. It
  repeats two attribute names and the name of the mark.
- The two modules meet on `globalThis[Symbol.for('srl.takeover')]`. Each adds its functions
  when it runs, and neither has to run first.
- The script names its own pin. The browser requests it before it has read the import map,
  and without the attribute it downloads the file again to check it.
- No other document names the chunk. It stays out of the entry's hints, of the `entry`
  template group and of the worker's precache, even where the entry chunk holds the library.
- `startApplication` imports the module itself when the page holds a render and nothing
  loaded the rules. That is how source delivery and a snapshot no build wrote get them.
- A page judged by `verify-http` or a refresh must run the script with the build's pin
  (ADR-0159).

`srl.bundles` in `source/package.json` lists the module under `deferred`. Neither barrel
holds a deferred module, and the package publishes it as `dist/srl-core-carried.js` and
`dist/srl-core-carried.min.js` beside the bundle.

## Consequences

- A page whose chunk fails to load still goes live. Its routed views are drawn again and
  nothing it held is repeated. It leaves no mark, and the browser reports the request.
- A page that arrives rendered, runs no script of ours and calls `attachRouter` without
  `startApplication` draws its routed views again. A test that wants the rules imports
  `@core/elements/carried.js`.
- A rendered page transfers about 0.5 KB more than it would with the rules in the library.
- Whoever copies `dist/srl-core.min.js` to a host by hand needs the file beside it only for
  pages that arrive rendered.
- Reopen this if the rules shrink below about 2 KB, which is what a request costs on slow
  4G, or if every page needs one of them.
