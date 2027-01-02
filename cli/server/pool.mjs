/**
 * The renderer that runs pages in Node, and the threads it runs them in. ADR-0165, ADR-0166.
 *
 * `render` answers one page and `close` ends everything. The pool decides the rest, which
 * is when a thread starts, which page it gets, when it is replaced and what becomes of its
 * pages when it stops.
 *
 * - Threads start when pages ask for them, one at a time, up to `threads`. Each loads the
 *   application before it gets a page.
 * - A thread that stops under its pages gives them back, and they are rendered again. A
 *   render only reads, so a second one is safe. The page that ran last is the likely cause,
 *   so it gets a thread to itself, and fails if that one stops too.
 * - A thread that is worn goes on rendering until its replacement has loaded, then
 *   finishes its pages and ends.
 */

import { Worker } from 'node:worker_threads';

import { PageError, PageLeftError } from '../delivery/page-render.mjs';
import { chunkCopy } from './chunk-copy.mjs';

/** @import { PageListing } from '../delivery/page-list.mjs' */
/** @import { PageRender, PageRenderer, PageRequest } from '../delivery/page-render.mjs' */
/** @import { Upstream } from '../origin/forwarding.mjs' */
/** @import { RenderJob } from './worker.mjs' */

/** How often a busy thread is asked whether it still turns. */
const BEAT_MS = 500;

/** How many beats in a row a thread may leave unanswered. */
const SILENT_BEATS = 4;

/** From how many on it gets no new page. One may still be on its way. */
const QUIET_BEATS = 2;

/** How many pages a thread renders at once. They wait for their reads most of the time. */
const PAGES_AT_ONCE = 16;

/** How many pages every thread must have before another one starts. */
const BUSY = 4;

/**
 * How long an application that fails is left alone. A load that failed twice isn't tried
 * again sooner, and neither is a thread that wears out as soon as it starts.
 */
const SPACING_MS = 5_000;

/** How much longer than a page's timeout its application may take to load. */
const GRACE_MS = 2_000;

/** How many threads may stop under a page before it fails, whichever page ran last. */
const STOPS = 3;

/** How many pages load their own modules in one thread, because Node keeps each copy. */
const ISOLATED_PAGES = 20;

/** The pool has no room for a page, or had none for too long. */
export class PoolBusyError extends Error {}

/**
 * One page a caller waits for. `lists` says that it only has to say which pages the
 * application has. `stops` counts the threads that stopped under it, and `alone` says it ran
 * last on one. `left` says nobody waits for it any more, though its
 * thread may still be busy with it.
 *
 * @typedef {{
 *   request: PageRequest,
 *   lists: boolean,
 *   resolve: (answer: PageRender | PageListing) => void,
 *   reject: (error: unknown) => void,
 *   stops: number,
 *   alone: boolean,
 *   left: boolean,
 *   late: NodeJS.Timeout | undefined,
 *   on: { thread: Thread, id: number } | null,
 * }} WaitingPage
 */

/**
 * `ran` holds the number of the page whose code ran last, which the thread writes and the
 * pool reads once the thread stopped. `worn` says another thread should take over, and
 * `replaces` is the worn thread this one takes over from. A thread is `leaving` once it
 * gets no more pages.
 *
 * @typedef {{
 *   worker: Worker | null,
 *   state: 'loading' | 'serving' | 'leaving',
 *   pages: Map<number, WaitingPage>,
 *   ran: Int32Array<SharedArrayBuffer>,
 *   alone: boolean,
 *   worn: boolean,
 *   replaces: Thread | null,
 *   started: number,
 *   rendered: number,
 *   silent: number,
 *   beat: NodeJS.Timeout | undefined,
 * }} Thread
 */

/** @typedef {Omit<RenderJob, 'upstreams' | 'directory' | 'memory' | 'ran'> & { upstreams: readonly Upstream[] }} PoolJob */

/**
 * With `isolated`, one thread renders one page at a time, and a new one takes over every
 * 20 pages.
 *
 * @param {PoolJob} job
 * @param {{ threads?: number, queue?: number, memory?: number | null }} [limits] How many
 *   threads may run, how many pages may wait for one, and how many MB of heap each may use.
 * @returns {PageRenderer}
 */
export function renderPool(job, { threads: most = 1, queue = Infinity, memory = null } = {}) {
  const atOnce = job.isolated ? 1 : PAGES_AT_ONCE;
  const silentBeats = SILENT_BEATS + (job.isolated ? Math.ceil(job.timeout / BEAT_MS) : 0);
  const loadLimit = job.timeout + GRACE_MS;
  // Longer than a load may take, so a page that waits for one learns how it ended.
  const waitLimit = loadLimit + GRACE_MS;
  const copy = chunkCopy(job);

  /** @type {Set<Thread>} */
  const threads = new Set();
  /** Pages no thread has had yet. @type {Set<WaitingPage>} */
  const waiting = new Set();
  /** Pages that ran last on a thread that stopped. @type {Set<WaitingPage>} */
  const suspects = new Set();
  /** Threads on their way out. @type {Set<Promise<unknown>>} */
  const ending = new Set();

  let ids = 0;
  /** How many loads failed in a row, when the next one may start, and why the last one failed. */
  const failed = { loads: 0, until: 0, reason: new Error('the application did not load') };
  /** @type {Promise<void> | null} */
  let closing = null;

  /** @param {Thread} thread */
  const end = (thread) => {
    threads.delete(thread);
    clearInterval(thread.beat);
    const ended = Promise.resolve(thread.worker?.terminate()).finally(() => ending.delete(ended));
    ending.add(ended);
  };

  /**
   * A thread stopped by itself, or had to be.
   *
   * @param {Thread} thread
   * @param {unknown} cause
   */
  const lose = (thread, cause) => {
    if (!threads.has(thread)) return;
    end(thread);
    const reason = cause instanceof Error ? cause : new Error(String(cause));
    if (thread.state === 'loading') {
      failed.loads += 1;
      failed.reason = new Error(`the application did not load, because ${reason.message}`);
      // The first failure may have passed, and the pages that wait then never notice. They
      // have waited enough when the load never finished.
      const now = performance.now();
      if (failed.loads > 1 || now - thread.started >= loadLimit) failed.until = now + SPACING_MS;
      console.error(`render: ${failed.reason.message}`);
    }

    const last = thread.pages.get(Atomics.load(thread.ran, 0));
    const behind = [...waiting];
    waiting.clear();
    let again = 0;
    for (const page of thread.pages.values()) {
      page.on = null;
      page.stops += 1;
      if (page.left) continue;
      if (page.alone || page.stops >= STOPS) {
        page.reject(new Error(`its thread stopped, because ${reason.message}`));
        continue;
      }
      page.alone = page === last;
      queueUp(page, page.alone ? suspects : waiting);
      again += 1;
    }
    for (const page of behind) waiting.add(page);
    if (again > 0) console.error(`render: a thread stopped, because ${reason.message}. ${String(again)} of its pages are rendered again.`);
    schedule();
  };

  /** Ask a busy thread, again and again, whether it still turns. @param {Thread} thread */
  const listen = (thread) => {
    if (thread.beat !== undefined) return;
    thread.silent = 0;
    thread.beat = setInterval(() => {
      if (thread.state === 'loading') {
        if (performance.now() - thread.started < loadLimit) return;
        lose(thread, new Error(`it was not done within ${String(loadLimit)} ms`));
        return;
      }
      if (thread.silent >= silentBeats) {
        lose(thread, new Error(`a page held it for ${String(silentBeats * BEAT_MS)} ms`));
        return;
      }
      thread.silent += 1;
      thread.worker?.postMessage({ beat: true });
    }, BEAT_MS);
  };

  /** @param {Thread | null} replaces */
  const start = (replaces) => {
    /** @type {Thread} */
    const thread = {
      worker: null,
      state: 'loading',
      pages: new Map(),
      ran: new Int32Array(new SharedArrayBuffer(4)),
      alone: false,
      worn: false,
      replaces,
      started: performance.now(),
      rendered: 0,
      silent: 0,
      beat: undefined,
    };
    threads.add(thread);
    listen(thread);
    copy
      .write()
      .then((directory) => {
        if (!threads.has(thread)) return;
        const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
          workerData: {
            ...job,
            directory,
            memory,
            ran: thread.ran,
            upstreams: job.upstreams.map(({ prefix, origin }) => ({ prefix, origin: origin.href })),
          },
          env: { NODE_ENV: 'production' },
          resourceLimits: memory === null ? {} : { maxOldGenerationSizeMb: memory },
        });
        thread.worker = worker;
        worker.on('message', (message) => {
          hear(thread, message);
        });
        // A thread alone doesn't keep the process alive, and a page does by the beat. The
        // listener above holds the process, so this comes after it.
        worker.unref();
        worker.on('error', (error) => {
          lose(thread, error);
        });
        worker.on('exit', () => {
          lose(thread, new Error('it exited'));
        });
      })
      .catch((/** @type {unknown} */ error) => {
        lose(thread, error);
      });
  };

  /**
   * @param {Thread} thread
   * @param {import('./worker.mjs').ThreadMessage} message
   */
  const hear = (thread, message) => {
    if (!threads.has(thread)) return;
    thread.silent = 0;
    if ('failed' in message) {
      lose(thread, new Error(message.failed));
      return;
    }
    if ('loaded' in message) {
      thread.state = 'serving';
      failed.loads = 0;
      failed.until = 0;
      if (thread.replaces !== null) {
        thread.replaces.state = 'leaving';
        rest(thread.replaces);
        thread.replaces = null;
      }
    }
    if ('worn' in message && !thread.worn) {
      thread.worn = true;
      setTimeout(schedule, Math.max(0, SPACING_MS - (performance.now() - thread.started))).unref();
    }
    if ('id' in message) {
      const page = thread.pages.get(message.id);
      thread.pages.delete(message.id);
      thread.alone = false;
      if (message.result !== undefined) page?.resolve(message.result);
      else page?.reject(errorFrom(message));
    }
    rest(thread);
    schedule();
  };

  /** A thread without pages isn't watched, and one that should go goes. @param {Thread} thread */
  const rest = (thread) => {
    if (thread.pages.size > 0 || thread.state === 'loading' || !threads.has(thread)) return;
    clearInterval(thread.beat);
    thread.beat = undefined;
    if (thread.state === 'leaving' || (job.isolated && thread.rendered >= ISOLATED_PAGES)) end(thread);
  };

  /** @param {Thread} thread @param {WaitingPage} page */
  const send = (thread, page) => {
    clearTimeout(page.late);
    waiting.delete(page);
    suspects.delete(page);
    ids += 1;
    page.on = { thread, id: ids };
    thread.alone = page.alone;
    thread.rendered += 1;
    thread.pages.set(ids, page);
    thread.worker?.postMessage({ id: ids, request: page.request, lists: page.lists });
    listen(thread);
  };

  /** @param {WaitingPage} page @param {Set<WaitingPage>} queued */
  const queueUp = (page, queued) => {
    queued.add(page);
    page.late = setTimeout(() => {
      queued.delete(page);
      page.reject(new PoolBusyError(`no thread was free within ${String(waitLimit)} ms`));
    }, waitLimit);
  };

  /** Give the pages to the threads that have room, and start a thread when one is due. */
  const schedule = () => {
    if (closing !== null) return;
    const staying = [...threads].filter(({ state }) => state !== 'leaving');
    const loading = staying.some(({ state }) => state === 'loading');
    let open = staying.filter(({ state, alone, silent }) => state === 'serving' && !alone && silent < QUIET_BEATS);

    for (const page of suspects) {
      const idle = open.find(({ pages }) => pages.size === 0);
      if (idle === undefined) break;
      send(idle, page);
      open = open.filter((thread) => thread !== idle);
    }
    // No thread will be idle soon, so the one with the fewest pages gets no more until it is.
    if (suspects.size > 0 && !loading && !staying.some(({ alone }) => alone)) {
      const next = leastBusy(open);
      open = open.filter((thread) => thread !== next);
    }
    for (const page of waiting) {
      const thread = leastBusy(open);
      if (thread === undefined || thread.pages.size >= atOnce) break;
      send(thread, page);
    }

    const now = performance.now();
    if (now < failed.until) {
      if (staying.length > 0) return;
      for (const page of [...suspects, ...waiting]) page.reject(failed.reason);
      suspects.clear();
      waiting.clear();
      return;
    }
    if (loading) return;
    const least = leastBusy(staying);
    const wanted = waiting.size + suspects.size > 0 || (least !== undefined && least.pages.size >= BUSY);
    if (wanted && staying.length < most) {
      start(null);
      return;
    }
    const worn = staying.find((thread) => thread.worn && now - thread.started >= SPACING_MS);
    if (worn !== undefined) start(worn);
  };

  /**
   * @param {PageRequest} request
   * @param {boolean} lists
   * @param {AbortSignal} [signal]
   * @returns {Promise<PageRender | PageListing>}
   */
  const ask = async (request, lists, signal) => {
    if (closing !== null) throw new Error('the renderer closed');
    signal?.throwIfAborted();
    if (waiting.size >= queue) throw new PoolBusyError(`no thread is free, and ${String(queue)} other page(s) wait for one`);

    /** @type {WaitingPage | undefined} */
    let page;
    const leave = () => {
      if (page === undefined) return;
      page.left = true;
      waiting.delete(page);
      suspects.delete(page);
      page.on?.thread.worker?.postMessage({ leave: page.on.id });
      page.reject(signal?.reason);
    };
    signal?.addEventListener('abort', leave, { once: true });
    try {
      return await new Promise((resolve, reject) => {
        page = { request, lists, resolve, reject, stops: 0, alone: job.isolated, left: false, late: undefined, on: null };
        queueUp(page, waiting);
        schedule();
      });
    } finally {
      clearTimeout(page?.late);
      signal?.removeEventListener('abort', leave);
    }
  };

  return {
    /**
     * Render one page. It rejects with a `PoolBusyError` when too many pages wait, and with
     * the signal's reason once its visitor has left, which ends the page.
     *
     * @param {PageRequest} request
     * @param {AbortSignal} [signal]
     */
    render: async (request, signal) => /** @type {PageRender} */ (await ask(request, false, signal)),

    /** @param {PageRequest} request */
    pages: async (request) => /** @type {PageListing} */ (await ask(request, true)),

    /** End every thread and remove what they ran. The pages under way are rejected. */
    close: () => {
      closing ??= (async () => {
        const pages = [...waiting, ...suspects, ...[...threads].flatMap((thread) => [...thread.pages.values()])];
        for (const page of pages) page.reject(new Error('the renderer closed'));
        for (const thread of [...threads]) end(thread);
        await Promise.all(ending);
        await copy.remove();
      })();
      return closing;
    },
  };
}

/** A page's error as its thread threw it. @param {{ error: string, left: string | null, cookies: readonly string[] }} message */
function errorFrom({ error, left, cookies }) {
  const failure = left === null ? new PageError(error) : new PageLeftError(left);
  failure.cookies = cookies;
  return failure;
}

/** @param {readonly Thread[]} threads */
function leastBusy(threads) {
  return threads.reduce(
    (/** @type {Thread | undefined} */ least, thread) =>
      least === undefined || thread.pages.size < least.pages.size ? thread : least,
    undefined,
  );
}
