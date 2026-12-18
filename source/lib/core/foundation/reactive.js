/**
 * The reactive primitives, and the only import of the signal library.
 *
 * Nothing else imports `@preact/signals-core`, so replacing it, with TC39 Signals or
 * alien-signals for example, changes this file alone.
 *
 * The API follows Angular's `signal`, `computed`, `effect` and `untracked`, with one
 * difference. You read a signal with `.value`, not by calling it. `count()` is a
 * TypeError, and `if (count)` is always true because a signal is an object. tsc catches
 * the first mistake but not the second, so write `if (count.value)`.
 */

import { Signal } from '@preact/signals-core';

import { scoped } from '@core/foundation/scope.js';

export { batch, computed, effect, signal, untracked } from '@preact/signals-core';

/**
 * The signal base class, for `instanceof` checks. `@core/template/expression.js` uses
 * it to unwrap signals, so `{{ users }}` works without `.value`.
 */
export { Signal };

/**
 * Read a signal without subscribing to it.
 *
 * @template T
 * @param {import('@core/foundation/types.js').ReadonlySignal<T>} source
 * @returns {T}
 */
export function peek(source) {
  return source.peek();
}

/**
 * A signal with one value per application scope. ADR-0152.
 *
 * `build` makes the scope's own signal, plain or computed, on the first read in that
 * scope. The returned signal is one object for the life of the module, so it can be
 * exported, imported and registered as a template global. Every read, write and
 * subscription goes to the current scope's signal.
 *
 *     export const locale = scopedSignal(() => signal('en'));
 *
 * A module-level `computed` outside `scopedSignal` caches one value for every scope, so
 * wrap it too.
 *
 * @template {import('@core/foundation/types.js').ReadonlySignal<any>} S
 * @param {() => S} build
 * @returns {S}
 */
export function scopedSignal(build) {
  return /** @type {S} */ (/** @type {unknown} */ (new ScopedSignal(scoped(build))));
}

/**
 * Extends `Signal` for the `instanceof` checks that unwrap one. The inherited state
 * stays unused, because the scope's own signal joins the dependency graph.
 *
 * @extends {Signal<unknown>}
 */
class ScopedSignal extends Signal {
  #current;

  /** @param {() => import('@core/foundation/types.js').ReadonlySignal<unknown>} current */
  constructor(current) {
    super();
    this.#current = current;
  }

  /** @returns {unknown} */
  get value() {
    return this.#current().value;
  }

  set value(next) {
    // A computed signal refuses the write itself, as it does unscoped.
    /** @type {import('@core/foundation/types.js').Signal<unknown>} */ (this.#current()).value = next;
  }

  peek() {
    return this.#current().peek();
  }

  /**
   * @param {(value: unknown) => void} listener
   * @returns {() => void}
   */
  subscribe(listener) {
    return this.#current().subscribe(listener);
  }
}
