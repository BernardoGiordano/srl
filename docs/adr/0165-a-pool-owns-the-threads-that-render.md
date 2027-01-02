# ADR-0165: A pool owns the threads that render

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/server/pool.mjs`, `cli/server/chunk-copy.mjs`, `cli/server/worker.mjs`, `cli/server/page.mjs`, `cli/server/renderer.mjs`, `cli/server/host.mjs`, `cli/delivery/prerender.mjs`, `source/lib/core/template/template.js`, `source/lib/core/foundation/scope.js`, `source/lib/core/appearance/theme.js`

## Context

ADR-0162 rendered every page in one thread, and three files each owned a part of its life.
Nothing replaced a thread that was broken but still answering.

- If the application's first load failed once, every page answered 500 until the process
  restarted. A lazy chunk that failed once did the same to the pages that import it.
- A page that never yielded failed every page in flight, 32 s later.
- One thread uses one core, and nothing limited how many requests waited.
- A visitor who left kept their render going.
- A thread copied the chunks to the temporary directory, and the copy stayed unless
  `close()` ran.

Nine alternatives lost.

- **Load the application again in the same thread, from a new copy.** The failed copy's
  modules, timers and custom elements stay, and a chunk that fails after it defined its
  element can't evaluate twice.
- **Evaluate only the chunk that failed again,** under another URL. The chunks it imports may
  have failed with it, so their import statements would have to be rewritten too.
- **Render again every page of a thread that stopped, one at a time.** That finds the page at
  fault with certainty. With a slow API one bad page then holds up fifteen others for as long
  as all of them take together.
- **Fail the page that ran last at once.** The thread notes that page when it uses a global,
  which is a good guess and no proof.
- **Ask each thread how busy its event loop is.** A thread that renders many pages and one
  that never yields both look fully busy. Only an unanswered message tells them apart.
- **One thread for each core, always.** Eight cores would mean eight copies of the
  application, often beside its API and its database.
- **A process in place of each thread.** A thread that runs out of memory already leaves the
  server alive, and can be stopped while it computes.
- **Let the template cache forget an aborted read.** The page that shares the read still
  fails, and a page that has ended can start the next one.
- **An origin for `createRenderer`,** so that templates have one address. Every other caller
  of the cache would keep the fault.

## Decision

`renderPool(job, limits)` in `cli/server/pool.mjs` starts, limits, retires and replaces the
threads. Its interface is the one every renderer has, `render(request, signal)` and `close()`
([ADR-0166](0166-chrome-and-node-are-adapters-of-one-renderer.md)). `createRenderer` and
`srl prerender --renderer node` both render through it.

**Starting**

- A thread loads the application before it gets a page, so no page starts after its timeout.
- The first page starts the first thread. Another starts when a page waits or when every
  thread has four pages, one at a time, up to `threads`. The pool doesn't shrink.
- A thread renders up to 16 pages at once. They wait for their reads most of the time.

| Option | Default | Meaning |
|---|---|---|
| `threads` | One for each core, up to 4, and no more than one for each GB of memory | How many threads may render |
| `queue` | 128 | How many pages may wait for a thread |
| `memory` | 256 | How many MB of heap a thread may use |
| `timeout` | 30000 | How many milliseconds a page may take once a thread has it |

**What each failure does**

| Failure | What the pool does | What the visitor gets |
|---|---|---|
| The application doesn't load | Tries once more at once, then at most every 5 s and only when a page asks. Threads that loaded go on. | The page when the second try works. Otherwise a 500 at once. |
| The application is still loading 2 s after the `timeout` | The same, without the first retry | 500 |
| A lazy chunk fails, or isn't done within the `timeout` | Replaces the thread, which serves until the new one has loaded | That page is a 500. So is the next one that needs the chunk, until the new thread is there. |
| A page holds its thread for 2 s | Stops the thread and renders its pages again. The page that ran last gets a thread to itself. | That page is a 500 if the second thread stops too. The others get their page. |
| A thread exits or runs out of memory | The same | The same |
| The queue is full, or a page waited 4 s longer than the `timeout` | Nothing | 503 with `Retry-After: 5` and the fallback, which the browser can start |
| The visitor leaves | Ends the page, whose reads abort | Nothing |
| The pool closes | Ends every thread and removes the copy | 500 |

- A render only reads (ADR-0149), so a second one is safe. A page fails after three threads
  stopped under it, whichever page was at fault.
- The pool asks a busy thread every 500 ms whether it still turns. After one unanswered
  message the thread gets no new page, and after four it is stopped.
- A thread is worn when a full collection leaves half its `memory` in use. Its replacement
  loads first, then the old thread finishes its pages and ends. A thread isn't replaced in its
  first 5 s, so a chunk that always fails costs one start every 5 s.
- The pool logs each failed load and each thread that stopped. No response says either
  (ADR-0163).

**The copy**

- `chunk-copy.mjs` writes the chunks once, and every thread of the pool runs that copy. The
  copy is checked before each start and written again if a file is gone, because systems clean
  their temporary directory.
- It goes when the pool closes or the process exits. The directory's name holds the machine
  and the process, so the next pool removes the copy of a process that was killed.

**What a page leaves**

- An error in a page's own `queueMicrotask` fails that page. Before, it reached the process
  without its page and failed every open one.
- `setImmediate` and `MessageChannel` end with their page, as its timers do.
- After a page has ended, its first three reads reject, each after a second. A later one never
  settles, so code that reads again whatever comes stops and leaves memory.
- A template's source is read outside every page, by `outsideScope` in `scope.js`, and kept
  under its path. Every page shares it, so it must not abort with the page that asked first,
  and a new host name must not add a copy. `ScopeCarrier` has an optional `exit` for it, which
  an `AsyncLocalStorage` already has.
- `resolvedTheme` builds again after a read that failed for want of an environment.

`isolated` renders one page at a time in one thread, with its own copy of the modules for each
page, and ends the thread after 20. Its documents and records are the same as before. It has no
heap limit, and a page may hold its thread for as long as its timeout.

Measured on santella.dev's artifact, 13 routes, an API that answers after 5 ms, Node 22.14 on
an 8-core M3 with 16 GB. Memory is the peak of the whole process, the measuring client
included.

| Requests at once | One thread before | The pool, one thread | The pool, four threads (the default there) |
|---|---|---|---|
| 1 | 49 pages/s, p50 20 ms, 196 MB | 49 pages/s, p50 20 ms, 166 MB | 49 pages/s, p50 20 ms, 166 MB |
| 8 | 179 pages/s, p50 44 ms, 333 MB | 172 pages/s, p50 45 ms, 211 MB | 303 pages/s, p50 26 ms, 354 MB |
| 128 | 213 pages/s, p50 590 ms, 892 MB | 193 pages/s, p50 659 ms, 248 MB | 524 pages/s, p50 240 ms, 605 MB |

At 400 requests at once, one thread answers 186 pages/s with a p95 of 811 ms, and refuses the
rest at once. The heap limit costs the one thread about a tenth of its speed at 128. 50 routes
prerender in 2.5 s before and after.

## Consequences

- One bad page delays the pages beside it by about 2.5 s. Somebody who asks for it again and
  again can still keep every thread busy. The pool doesn't remember URLs, so the fix is in the
  application.
- A page may compute for up to 2 s at a stretch. One that needs more fails.
- A replacement runs beside the thread it replaces, so memory holds one thread more for a
  while. Plan for `threads` + 1 times `memory`.
- An application whose modules alone fill half of `memory` has its threads replaced every 5 s.
  Raise `memory`.
- A page that waits for a thread and then takes its whole `timeout` answers after about twice
  that.
- A module of the application evaluates once in each thread. A value it keeps, such as a cache
  or a counter, differs between threads and is lost when one is replaced.
- Code that waits only on promises can't be stopped. If it never yields, its thread is
  replaced.
- A read that an application starts after its page has ended, and keeps in a module-level
  variable, can stay pending for later pages.
- A template gets no hint in a page's head, because no page reads it.
- `stylesheet.js` has a cache like the templates'. A build puts every Element's styles in the
  application's stylesheet, so no rendered page reads it, and it stays as it is.
- Reopen this if a page needs more than one core, or if Node can unload a module.
