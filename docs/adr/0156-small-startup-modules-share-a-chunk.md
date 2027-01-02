# ADR-0156: Small startup modules share a chunk

- Status: accepted
- Date: 2026-12-20
- Affects: `cli/delivery/startup-group.mjs`, `cli/delivery/build.mjs`

## Context

The bundler gives each set of modules that different pages share its own chunk. An
entry that provides eight services, each used by some route, starts with eight chunks
under a kilobyte. Every page loads all of them. Each one costs a request, a hint and an
import-map pin in every document (ADR-0080, ADR-0129).

Measured on santella.dev's `/projects`, at 150 ms, 1.6 Mbit/s and a 4x CPU slowdown.
Takeover is in milliseconds, median of six loads. The deploy changed one line of one
service.

| Layout | Startup chunks | First visit | First visit after the deploy |
|---|---|---|---|
| The bundler's own | 14 | 1,246 | 532 |
| Every application module together | 5 | 1,152 | 578 |
| This decision | 6 | 1,163 | 500 |

A blog post took over at 1,484 ms instead of 1,585 on a first visit.

At 40 ms and 10 Mbit/s, without the CPU slowdown, the first visit took over 7 to 10 ms
sooner. The visit after the deploy took over 3 to 8 ms later. The first paint didn't
move, because a prerendered document paints without JavaScript (ADR-0153).

Five alternatives lost.

- **Group every application module.** santella.dev's icons are two thirds of that
  chunk. A visitor would download them again after each change to a service.
- **Put the root module in the group.** Its chunk would run before startup restored the
  session. The root module defines its Element when it is evaluated.
- **Group the library too.** An application that imports `@srljs/core` already gets the
  library as one chunk. The bundler's module graph also lists re-exports the entry
  never uses, and the group moved the forms modules into startup.
- **Select the modules with the bundler's `$initial` tag.** It covers every entry, and
  a module shared with remotes is an entry. Startup would load what only a remote uses.
- **Bundle twice, and group the chunks the first pass put in startup.** It finds
  exactly what startup uses, at the cost of a second pass in every build.

## Decision

`cli/delivery/startup-group.mjs` names the modules of one chunk, `startup`. The shell
build gives that rule to the bundler.

- The chunk holds the application's modules that the entry imports statically, directly
  or not.
- The entry, the library and other packages stay out.
- A module over 10 KB of source stays out. A chunk costs a first visit on slow 4G about
  10 ms, which is the time 2 KB takes to transfer.
- Whatever a module left out imports stays out too. The group would otherwise import a
  chunk that imports the group, and a module in that loop can run before the one it
  needs.
- The shell build sets `preserveEntrySignatures` to `allow-extension`, which the bundler
  requires for a group that leaves its dependencies out. The entries shared with remotes
  came out byte for byte the same.
- A remote's build is unchanged.

## Consequences

- Changing one service makes a returning visitor download the startup chunk again, and
  every page chunk that imports it. santella.dev's startup chunk is 3.2 KB compressed.
- santella.dev's `/projects` document is 0.7 KB smaller, because it has eight fewer pins
  and hints.
- A small module that the entry's imports reach but never use loads at startup, when a
  route uses it. This happens through a file that re-exports several modules.
- An application that imports `@core/` modules one by one still starts with one chunk
  per shared set of them. The example application starts with 19 chunks, down from 27.
- Reopen this when a startup chunk is large enough that a deploy costs returning
  visitors more than the requests it saves.
