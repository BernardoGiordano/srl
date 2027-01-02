# ADR-0169: Only a rendered page loads the rules for one

- Status: accepted
- Date: 2027-01-02
- Affects: `source/lib/core/elements/carried.js`, `source/lib/core/elements/takeover.js`, `source/lib/core/application/runtime.js`, `source/package.json`, `cli/delivery/document-head.mjs`, `cli/delivery/artifact-report.mjs`, `cli/delivery/document-reader.mjs`, `cli/package/interface.mjs`, `cli/package/entry.mjs`, `tools/delivery/package-bundle.mjs`

## Context

The rules for a page that arrives rendered (ADR-0150, ADR-0161) were part of the library, so an
application without documents shipped them too. They are the routed chain, the visitor's input
and the marks a loss leaves. Together they were 2.4 KB of the 46.0 KB of JavaScript and HTML a
page of a fresh `srl new` application loads, minified with gzip.

A chunk for them has two risks. A rendered page makes one more request, and ADR-0156 measured
about 10 ms for one on slow 4G. The visitor's input is also held later, and a click nobody
holds is lost.

Each layout below was built and measured. Sizes are gzip, and the times are differences from
the library that held everything, at 150 ms, 1.6 Mbit/s and a 4x CPU slowdown. The two times
are a fresh application's home page and the `artifact-routes` fixture, as medians of paired
loads. "Held" is when input is first held, and "live" when the last host has taken over.

| Layout | Application | Bundle | Held | Live |
|---|---|---|---|---|
| Startup imports the chunk | -2.3 KB | -1.8 KB | about +155 and +165 ms | about +150 and +160 ms |
| The same, with a `modulepreload` | -2.3 KB | -1.8 KB | +5 and +3 ms | 0 and +3 ms |
| The listeners stay in the library | -1.6 KB | -1.2 KB | +7 and +10 ms | +8 and +8 ms |
| This decision | -2.4 KB | -2.0 KB | -199 and -190 ms | +1 and +2 ms |

The 95% interval of the decision's "live" is -3 to +8 ms and -1 to +7 ms. On 40 ms and
10 Mbit/s without the CPU slowdown, input is held 34 ms sooner, and the page is live at the
same time within the noise. A page of an application without documents shows its first view
13 ms sooner on slow 4G.

About 0.2 KB of the application's saving comes from the bundler, which then merges its own
helper for dynamic imports into the library chunk.

Seven alternatives lost.

- **Import the chunk at startup.** The browser learns of it once the entry runs, a round trip
  too late.
- **The same, hinted by the document.** The listeners still arrive 4 ms after startup at best,
  and as late as the chunk does. A click in that gap is lost, and a submit loads the page again
  with its fields in the URL.
- **Keep the listeners in the library.** It has no gap, but it saves a third less, and the
  rendered page is live later.
- **Move only the input rules.** That saves 1.9 KB, and the pages that need the routed chain
  are the same ones.
- **Shorten the messages of the marks.** That saves 0.2 KB, and a beacon would have to
  translate them.
- **Move the rules for a host too.** A clone of a live host holds an earlier render on any
  page, and its connect can't wait for a request. They are 0.6 KB.
- **A build flag that leaves the rules out.** `srl prerender` and a server render a build that
  is already finished, and it may have been built without them.

## Decision

`carried.js` holds the rules, and `takeover.js` keeps what every page needs, which is when a
host may connect and what it keeps of its earlier render.

- Every rendered document runs the chunk as a module script of its own, right ahead of the
  entry. Module scripts run in document order, so input is held before the library has arrived.
- The module imports nothing, because anything it imported would have to arrive first. It
  repeats two attribute names and the name of the mark.
- The two modules meet on `globalThis[Symbol.for('srl.takeover')]`. Each adds its functions
  when it runs, and neither has to run first.
- The script names its own pin. The browser requests it before it has read the import map, and
  without the attribute it downloads the file again to check it.
- No other document names the chunk. It stays out of the entry's hints, of the `entry`
  template group and of the worker's precache, even where the entry chunk holds the library.
- `startApplication` imports the module itself when the page holds a render and nothing loaded
  the rules. That is how source delivery and a snapshot no build wrote get them.
- A page judged by `verify-http` or a refresh must run the script with the build's pin
  (ADR-0159).

`srl.bundles` in `source/package.json` lists the module under `deferred`. Neither barrel holds
a deferred module, and the package publishes it as `dist/srl-core-carried.js` and
`dist/srl-core-carried.min.js` beside the bundle.

## Consequences

- A click between the chunk and the library is held, where it used to be lost. The same goes
  for a submit, which used to load the page again.
- A page whose chunk fails to load still goes live. Its routed views are drawn again and
  nothing it held is repeated. It leaves no mark, and the browser reports the request.
- A page that arrives rendered, runs no script of ours and calls `attachRouter` without
  `startApplication` draws its routed views again. A test that wants the rules imports
  `@core/elements/carried.js`.
- The rules are 2.9 KB as a file of their own, so a rendered page transfers about 0.5 KB more
  than it did.
- Whoever copies `dist/srl-core.min.js` to a host by hand needs the file beside it only for
  pages that arrive rendered.
- Reopen this if the rules shrink below about 2 KB, which is what a request costs on slow 4G,
  or if every page needs one of them.
