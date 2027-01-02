# ADR-0165: A pool owns the threads that render

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/server/pool.mjs`, `cli/server/chunk-copy.mjs`, `cli/server/worker.mjs`, `cli/server/page.mjs`, `cli/server/renderer.mjs`, `cli/server/host.mjs`, `cli/delivery/prerender.mjs`, `source/lib/core/template/template.js`, `source/lib/core/foundation/scope.js`, `source/lib/core/appearance/theme.js`

## Context

A render thread can break and still answer. Node keeps a module that failed, so one failed
load of the application, or of a lazy chunk, would fail every later page that needs it. A
page that never yields holds up every page beside it. One thread also uses one core, and a
server has to limit how many pages wait.

Nine alternatives lost.

- Loading the application again in the same thread, from a new copy, leaves the failed
  copy's modules, timers and custom elements there. A chunk that fails after it defined its
  element can't evaluate twice.
- Evaluating only the failed chunk again, under another URL, isn't enough. The chunks it
  imports may have failed with it, so their import statements would have to be rewritten
  too.
- Rendering every page of a stopped thread again, one at a time, finds the page at fault
  with certainty. With a slow API one bad page then holds up fifteen others for as long as
  all of them take together.
- Failing the page that ran last at once would act on a guess. The thread notes that page
  when it uses a global, which is no proof.
- How busy a thread's event loop is tells nothing. A thread that renders many pages and one
  that never yields both look fully busy. Only an unanswered message tells them apart.
- One thread for each core, always, would mean eight copies of the application on eight
  cores, often beside its API and its database.
- A process in place of each thread adds nothing. A thread that runs out of memory leaves
  the server alive, and can be stopped while it computes.
- A template cache that forgets an aborted read still fails the page that shares the read,
  and a page that has ended can start the next one.
- An origin for `createRenderer`, so that templates have one address, would leave the fault
  to every other caller of the cache.

## Decision

`renderPool(job, limits)` in `cli/server/pool.mjs` starts, limits, retires and replaces the
threads. It is a `PageRenderer` like every other
([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)). `createRenderer` and
`srl prerender --renderer node` both render through it.

### Starting

- A thread loads the application before it gets a page, so no page starts after its timeout.
- The first page starts the first thread. Another starts when a page waits or when every
  thread has four pages, one at a time, up to `threads`. The pool doesn't shrink.
- A thread renders up to 16 pages at once. They wait for their reads most of the time.
- [The guide](../guide/rendering.md#threads-and-load) lists `threads`, `queue` and `memory`
  with their defaults.

### What each failure does

| Failure | What the pool does | What the visitor gets |
|---|---|---|
| The application doesn't load | Tries once more at once, then at most every 5 s and only when a page asks. Threads that loaded go on. | The page when the second try works. Otherwise a 500 at once. |
| The application is still loading 2 s after the `timeout` | The same, without the first retry | 500 |
| A lazy chunk fails, or isn't done within the `timeout` | Replaces the thread, which serves until the new one has loaded | That page is a 500. So is the next one that needs the chunk, until the new thread is there. |
| A page holds its thread for 2 s | Stops the thread and renders its pages again. The page that ran last gets a thread to itself. | That page is a 500 if the second thread stops too. The others get their page. |
| A thread exits or runs out of memory | The same | The same |
| The queue is full, or a page waited 4 s longer than the `timeout` | Nothing | 503 with `Retry-After` and the fallback, which the browser can start |
| The visitor leaves | Ends the page, whose reads abort | Nothing |
| The pool closes | Ends every thread and removes the copy | 500 |

- A render only reads (ADR-0149), so a second one is safe. A page fails after three threads
  stopped under it, whichever page was at fault.
- The pool asks a busy thread every 500 ms whether it still turns. After one unanswered
  message the thread gets no new page, and after four it is stopped.
- A thread is worn when a full collection leaves half its `memory` in use. Its replacement
  loads first, then the old thread finishes its pages and ends. A thread isn't replaced in
  its first 5 s, so a chunk that always fails costs one start every 5 s.
- The pool logs each failed load and each thread that stopped. No response says either
  (ADR-0163).

### The copy of the chunks

- `chunk-copy.mjs` writes the chunks once to the temporary directory, and every thread of
  the pool runs that copy. It is checked before each start and written again if a file is
  gone, because systems clean that directory.
- It goes when the pool closes or the process exits. The directory's name holds the machine
  and the process, so the next pool removes the copy of a process that was killed.

### What a page leaves

- An error in a page's own `queueMicrotask` fails that page. `setImmediate` and
  `MessageChannel` end with their page, as its timers do.
- After a page has ended, its first three reads reject, each after a second. Code that
  catches the error and reads again at once would otherwise never yield. A later read never
  settles, so such code stops and leaves memory.
- A template's source is read outside every page, by `outsideScope` in `scope.js`, and kept
  under its path. Every page shares it, so it must not abort with the page that asked first,
  and a new host name must not add a copy.
- `resolvedTheme` builds again after a read that failed for want of an environment.

`isolated` renders one page at a time in one thread, with its own copy of the modules for
each page, and ends the thread after 20. It has no heap limit, and a page may hold its
thread for as long as its timeout.

## Consequences

- One bad page delays the pages beside it by about 2.5 s. Somebody who asks for it again and
  again can still keep every thread busy. The pool doesn't remember URLs, so the fix is in
  the application.
- A replacement runs beside the thread it replaces, so a server needs room for `threads` + 1
  times `memory`.
- A page that waits for a thread and then takes its whole `timeout` answers after about twice
  that.
- A value an application's module keeps, such as a cache or a counter, differs between
  threads and is lost when one is replaced.
- No page reads a template itself, so a page's head hints none. `stylesheet.js` needs no
  such care, because a build puts every Element's styles in the application's stylesheet.
- Reopen this if a page needs more than one core, or if Node can unload a module.
