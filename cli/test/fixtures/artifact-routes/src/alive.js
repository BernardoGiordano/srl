/** What each page built, for a test that asks which pages left memory. */

/** @type {Array<{ page: string, ref: WeakRef<object> }>} */
const built = [];

/** @param {...object} parts */
export function watch(...parts) {
  for (const part of parts) built.push({ page: location.pathname, ref: new WeakRef(part) });
}

/** The pages that memory still holds, this one aside. It needs `--expose-gc`. */
export function alive() {
  /** @type {{ gc?: () => void }} */ (globalThis).gc?.();
  const held = built.filter(({ page, ref }) => page !== location.pathname && ref.deref() !== undefined);
  return [...new Set(held.map(({ page }) => page))].join(' ');
}
