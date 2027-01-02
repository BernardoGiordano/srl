# ADR-0156: Small startup modules share a chunk

- Status: accepted
- Date: 2026-12-20
- Affects: `cli/delivery/startup-group.mjs`, `cli/delivery/build.mjs`

## Context

The bundler gives each set of modules that different pages share its own chunk. An entry
that provides eight services, each used by some route, would start with eight chunks under a
kilobyte. Every page loads all of them, and each one costs a request, a hint and an
import-map pin in every document (ADR-0080, ADR-0129).

Measured on a site with prerendered pages, at 150 ms, 1.6 Mbit/s and a 4x CPU slowdown. The
times are milliseconds until the page is live. The deploy changed one line of one service.

| Layout | Startup chunks | First visit | First visit after the deploy |
|---|---|---|---|
| The bundler's own | 14 | 1,246 | 532 |
| Every application module together | 5 | 1,152 | 578 |
| This decision | 6 | 1,163 | 500 |

Five alternatives lost.

- A group of every application module makes a visitor download the large ones again after
  each change to a service.
- The root module can't be in the group. It defines its Element when it is evaluated, and
  the chunk would run before startup restored the session.
- Grouping the library too gains little. An application that imports `@srljs/core` already
  gets it as one chunk, and the bundler's module graph also lists re-exports the entry never
  uses.
- The bundler's `$initial` tag covers every entry, and a module shared with remotes is an
  entry. Startup would load what only a remote uses.
- Bundling twice, and grouping the chunks the first pass put in startup, finds exactly what
  startup uses. It costs a second pass in every build.

## Decision

`cli/delivery/startup-group.mjs` names the modules of one chunk, `startup`, and the shell
build gives that rule to the bundler.

- The chunk holds the application's modules that the entry imports statically, directly or
  not.
- The entry, the library and other packages stay out.
- A module over 10 KB of source stays out. A chunk costs a first visit on slow 4G about
  10 ms, which is the time 2 KB takes to transfer.
- Whatever a module left out imports stays out too. The group would otherwise import a chunk
  that imports the group, and a module in that loop can run before the one it needs.
- The shell build sets `preserveEntrySignatures` to `allow-extension`, which the bundler
  requires for a group that leaves its dependencies out.
- A remote's build has no such group.

## Consequences

- Changing one service makes a returning visitor download the startup chunk again, and every
  page chunk that imports it.
- A small module that the entry's imports reach and never use loads at startup when a route
  uses it. This happens through a file that re-exports several modules.
- An application that imports `@core/` modules one by one still starts with one chunk for
  each shared set of them.
- Reopen this when a startup chunk is large enough that a deploy costs returning visitors
  more than the requests it saves.
