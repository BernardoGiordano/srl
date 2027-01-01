/**
 * The scope that holds one application's module state. ADR-0152.
 *
 * A library module keeps the state that follows the visitor in a slot made by
 * `scoped()`, such as the active locale, the injector's services or the attached
 * router. Reading the slot answers with the current scope's state and builds it on
 * first use, so a module never holds that state itself.
 *
 * Two adapters say which scope is current. A browser has one scope per tab and
 * installs nothing. A server gives `useScopeCarrier` an `AsyncLocalStorage` and runs
 * each request in `runInScope`, so concurrent requests never share state.
 *
 * The module imports nothing and reads no global, so Node can import it.
 */

/** @import { ApplicationScope, ScopeCarrier } from '@core/foundation/types.js' */

/**
 * The tab's scope. It also answers code that runs outside `runInScope` on a server,
 * such as a module's own evaluation. No request scope inherits from it.
 *
 * @type {ApplicationScope}
 */
const tab = new Map();

/** @type {ScopeCarrier | undefined} */
let carrier;

/**
 * Install what carries a scope through a request's asynchronous work, which in Node is
 * an `AsyncLocalStorage`. Call it once, when the server starts. With no argument it
 * restores the single scope of a tab.
 *
 *     import { AsyncLocalStorage } from 'node:async_hooks';
 *
 *     useScopeCarrier(new AsyncLocalStorage());
 *
 * @param {ScopeCarrier} [next]
 */
export function useScopeCarrier(next) {
  carrier = next;
}

/**
 * Run `body` in a new, empty scope, and return what it returns. Everything `body`
 * starts and awaits reads the same scope.
 *
 * Throws without a carrier, because `body` would then run in the state every other
 * caller shares.
 *
 * @template T
 * @param {() => T} body
 * @returns {T}
 */
export function runInScope(body) {
  if (carrier === undefined) {
    throw new Error(
      'No scope carrier is installed. Call `useScopeCarrier(new AsyncLocalStorage())` once, ' +
        'before the first request.',
    );
  }
  return carrier.run(new Map(), body);
}

/**
 * Run `body` in no request's scope, and return what it returns. What it starts and awaits
 * stays outside too.
 *
 * It is for state every request shares, such as a template's source. A server ends what a
 * request started when it answers, and the next request may still need this. In a tab it
 * only calls `body`. ADR-0165.
 *
 * @template T
 * @param {() => T} body
 * @returns {T}
 * @internal
 */
export function outsideScope(body) {
  return carrier?.exit === undefined ? body() : carrier.exit(body);
}

/**
 * Declare module state that belongs to a scope, and return the call that reads it.
 * `build` runs once per scope, on the first read.
 *
 *     const state = scoped(() => ({ open: false }));
 *     state().open = true;
 *
 * Read it at call time, never at import. A signal goes through `scopedSignal` in
 * `@core/foundation/reactive.js`, which keeps its identity across scopes.
 *
 * @template {object} T
 * @param {() => T} build
 * @returns {() => T}
 */
export function scoped(build) {
  const slot = {};
  return () => {
    const scope = carrier?.getStore() ?? tab;
    const held = /** @type {T | undefined} */ (scope.get(slot));
    if (held !== undefined) return held;
    const built = build();
    scope.set(slot, built);
    return built;
  };
}
