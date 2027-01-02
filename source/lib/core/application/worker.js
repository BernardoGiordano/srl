/**
 * Registers the service worker the build generated. ADR-0088.
 *
 * `@srljs/cli`'s `service-worker.mjs` writes the worker from the artifact report. This
 * module owns only the registration call.
 *
 * Registration is an application call instead of a startup step, because applications
 * not deployed as artifacts, and development origins, have no `/sw.js`.
 *
 * The worker helps later loads, so its request and install shouldn't compete with the
 * first view. Registration waits for the page's `load` event and, when a router is
 * attached, for its first navigation to settle. A call that startup itself waits for
 * registers on `load` alone, so the two never wait for each other. ADR-0088.
 */

import { startupInHook, startupSettled } from '@core/application/runtime.js';
import { attached } from '@core/navigation/attachment.js';

/**
 * @typedef {{ createScriptURL(value: string): unknown }} WorkerPolicy
 * @typedef {{ createPolicy(name: string, rules: { createScriptURL(value: string): string }): WorkerPolicy }} WorkerPolicyFactory
 */

/** @type {WorkerPolicy | null | undefined} */
let policy;

/**
 * The registration URL as a Trusted Types script URL.
 *
 * `register()` is a script-URL sink, and every built artifact ships
 * `require-trusted-types-for 'script'`, so a plain string would throw. The build's CSP
 * names the `srl-worker` policy. It is created on first registration and accepts only
 * same-origin URLs.
 *
 * @param {string} url
 * @returns {unknown} the URL, trusted where the page requires it
 */
function scriptUrl(url) {
  const factory = /** @type {{ trustedTypes?: WorkerPolicyFactory }} */ (
    /** @type {unknown} */ (globalThis)
  ).trustedTypes;
  if (factory === undefined) return url;
  policy ??= factory.createPolicy('srl-worker', {
    createScriptURL: (value) => {
      const resolved = new URL(value, location.href);
      if (resolved.origin !== location.origin) {
        throw new Error(`registerServiceWorker: ${value} is not on this origin.`);
      }
      return resolved.href;
    },
  });
  return policy.createScriptURL(url);
}

/** What the wait for startup answers with when startup waits for the registration. */
const HELD = Symbol('held');

/** @typedef {typeof HELD} Held */

/**
 * A promise that says when something begins to wait for it.
 *
 * `await`, `Promise.all` and a `return` from an async function all call `then`, so
 * nothing waits for the promise unseen.
 *
 * @template T
 * @extends {Promise<T>}
 */
class WatchedPromise extends Promise {
  /** @type {() => void} */
  #onWait;

  /** What `then` returns is an ordinary promise. */
  static get [Symbol.species]() {
    return Promise;
  }

  /**
   * @param {Promise<T>} work
   * @param {() => void} onWait
   */
  constructor(work, onWait) {
    super((resolve) => resolve(work));
    this.#onWait = onWait;
  }

  /**
   * @template [R=T]
   * @template [E=never]
   * @param {((value: T) => R | PromiseLike<R>) | null} [onfulfilled]
   * @param {((reason: unknown) => E | PromiseLike<E>) | null} [onrejected]
   * @returns {Promise<R | E>}
   */
  then(onfulfilled, onrejected) {
    this.#onWait();
    return super.then(onfulfilled, onrejected);
  }
}

/**
 * @typedef {object} ServiceWorkerOptions
 * @property {string} [url] Where the worker is served from. `/sw.js` is what the build emits and what its scope requires.
 * @property {boolean} [when] Register only when true. The application decides the condition, such as a manifest flag, an origin or a user setting.
 * @property {Promise<unknown>} [after] What registration waits for. Defaults to the page loading and, when a router is attached, its first navigation settling. When a startup hook or the root module awaits the call, the default is the page loading alone. An application that attaches its router later than its first render passes its own.
 */

/**
 * Resolves once the page has fired `load`, or at once when it already has.
 *
 * @returns {Promise<void>}
 */
function pageLoaded() {
  if (document.readyState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    addEventListener('load', () => resolve(), { once: true });
  });
}

/**
 * Resolves once the page has loaded and its first view has settled.
 *
 * A router is attached from a shell's `onMount`, so whether there is one is known only
 * after startup has defined the root and the root has rendered. Rejects when startup
 * fails.
 *
 * When startup waits for the registration, the page's `load` is enough. Waiting for
 * startup would then never end.
 *
 * @param {Promise<Held>} held Resolves when startup waits for the registration.
 * @returns {Promise<void>}
 */
async function firstView(held) {
  // `load` can fire while startup still runs, because it doesn't wait for a module's
  // top-level `await`.
  await pageLoaded();
  if ((await Promise.race([startupSettled(), held])) === HELD) return;

  // Renders are microtasks, so every shell the root rendered has mounted by the next task.
  await new Promise((resolve) => setTimeout(resolve));

  // A router that replaces the awaited one is awaited too.
  for (let awaited = null; awaited !== attached().router; ) {
    awaited = attached().router;
    await awaited?.settled();
  }
}

/**
 * Install the generated worker, or resolve null when it can't be installed.
 *
 * It never rejects. A worker is an optimization, so a missing API, an insecure page, a
 * failed startup, a missing `/sw.js` or a refused registration all just mean no worker
 * today.
 *
 * Call it after `startApplication`, whose promise it waits for. Registration waits for
 * the first view to settle, so the promise resolves well after the call.
 *
 * A startup hook or the root module can await the call too. It then registers once the
 * page has loaded, and startup goes on after that. A hook that calls it and doesn't use
 * the promise leaves registration to wait for the first view.
 *
 * A route guard or resolver must not await the call without `after`, because the first
 * navigation would wait for itself.
 *
 * @param {ServiceWorkerOptions} [options]
 * @returns {Promise<ServiceWorkerRegistration | null>} the registration, or null when there is none
 */
export function registerServiceWorker(options = {}) {
  const calledInHook = startupInHook();
  /** @type {(value: Held) => void} */
  let hold;
  /** @type {Promise<Held>} */
  const held = new Promise((resolve) => {
    hold = resolve;
  });

  // A hook can keep the promise for a later hook to await, so a call made in one counts
  // as awaited by startup from whatever moment something waits for it.
  return new WatchedPromise(register(options, held), () => {
    if (calledInHook || startupInHook()) hold(HELD);
  });
}

/**
 * @param {ServiceWorkerOptions} options
 * @param {Promise<Held>} held
 * @returns {Promise<ServiceWorkerRegistration | null>}
 */
async function register(options, held) {
  const { url = '/sw.js', when = true } = options;
  if (!when) return null;
  // `isSecureContext` includes `localhost`, where artifacts are checked before deploy.
  if (!isSecureContext || !('serviceWorker' in navigator)) return null;
  try {
    await (options.after ?? firstView(held));
    return await navigator.serviceWorker.register(/** @type {string} */ (scriptUrl(url)));
  } catch {
    return null;
  }
}
