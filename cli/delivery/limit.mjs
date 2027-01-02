/**
 * Run at most `size` tasks at once. The rest wait their turn in the order they came.
 *
 * @param {number} size
 * @returns {<T>(task: () => Promise<T>) => Promise<T>}
 */
export function limited(size) {
  let free = size;
  /** @type {Array<() => void>} */
  const waiting = [];
  return async (task) => {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => waiting.push(() => { resolve(undefined); }));
    try {
      return await task();
    } finally {
      // A finished task hands its place to the next one, so `free` stays as it was.
      const next = waiting.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}
