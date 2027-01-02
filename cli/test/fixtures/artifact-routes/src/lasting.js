/** Work that goes on after a page has its answer, by the path that starts it. */

/** What a page found once it had ended, for a test. @type {string[]} */
const found = [];

export const ended = () => found.join(', ');

/** Reads again 10 ms after each answer. */
async function pollByTimer() {
  await fetch('/api/tick?by=timer');
  setTimeout(pollByTimer, 10);
}

/** Reads again as soon as each answer comes. */
async function pollByRead() {
  for (;;) await fetch('/api/tick?by=read');
}

/** Reads again whatever comes. */
async function retry() {
  for (;;) {
    try {
      await fetch('/api/tick?by=retry');
    } catch {
      // The next turn reads again.
    }
  }
}

/** One read the API never answers. */
async function hold() {
  await fetch('/api/held');
}

/** Waits for the page's end, then starts everything a page can. */
async function outlive() {
  const own = new AbortController();
  await fetch('/api/held', { signal: own.signal }).catch((/** @type {Error} */ error) => {
    found.push(`held ${error.name}`);
  });
  for (const start of [setTimeout, setInterval, requestAnimationFrame, requestIdleCallback]) {
    const handle = start(() => {
      found.push('a callback ran');
    });
    clearTimeout(handle);
    start(() => {
      found.push('a callback ran');
    });
  }
  for (const path of ['/api/tick?by=outlive', '/favicon.ico']) {
    await fetch(path).then(
      () => found.push(`${path} answered`),
      (/** @type {Error} */ error) => found.push(`${path} ${error.name}`),
    );
  }
}

/** Reads as its element leaves. @param {AbortSignal} lifetime */
async function leave(lifetime) {
  lifetime.addEventListener('abort', () => {
    void fetch('/api/left').catch(() => {});
  });
}

/** @type {Readonly<Record<string, (lifetime: AbortSignal) => Promise<void>>>} */
export const lasting = {
  'poll-timer': pollByTimer,
  'poll-read': pollByRead,
  retry,
  held: hold,
  leave,
  outlive,
};
