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
 * attached, for its first navigation to settle. ADR-0154.
 */

import { startupSettled } from '@core/application/runtime.js';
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

/**
 * @typedef {object} ServiceWorkerOptions
 * @property {string} [url] Where the worker is served from. `/sw.js` is what the build emits and what its scope requires.
 * @property {boolean} [when] Register only when true. The application decides the condition, such as a manifest flag, an origin or a user setting.
 * @property {Promise<unknown>} [after] What registration waits for. Defaults to the page loading and, when a router is attached, its first navigation settling. An application that attaches its router later than its first render passes its own.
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
 * @returns {Promise<void>}
 */
async function firstView() {
  // `load` can fire while startup still runs, because it doesn't wait for a module's
  // top-level `await`.
  await pageLoaded();
  await startupSettled();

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
 * @param {ServiceWorkerOptions} [options]
 * @returns {Promise<ServiceWorkerRegistration | null>} the registration, or null when there is none
 */
export async function registerServiceWorker(options = {}) {
  const { url = '/sw.js', when = true } = options;
  if (!when) return null;
  // `isSecureContext` includes `localhost`, where artifacts are checked before deploy.
  if (!isSecureContext || !('serviceWorker' in navigator)) return null;
  try {
    await (options.after ?? firstView());
    return await navigator.serviceWorker.register(/** @type {string} */ (scriptUrl(url)));
  } catch {
    return null;
  }
}
