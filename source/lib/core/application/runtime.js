/**
 * Application startup.
 *
 * Startup runs in a fixed order: fetch the manifest, warm the template cache, load the
 * locale, install providers, settle the session, then define the root element. Getting
 * the order wrong doesn't throw. It flashes untranslated text, or bounces a deep link to
 * the login page because a guard ran before the session was restored.
 *
 * The library owns the order, and the application supplies hooks for the decisions only
 * it can make. Hooks receive the admitted manifest.
 *
 * Every step reads the page through one environment, the browser's unless the spec
 * names another. ADR-0147.
 *
 * A failure inside a step is rethrown as `ApplicationStartupError` naming the step, with
 * the original error as `cause`, so a blank page points at the step that failed.
 */

import { pageEnvironment, useEnvironment } from '@core/foundation/environment.js';
import { configureI18n } from '@core/localization/i18n.js';
import { loadManifest, useManifest } from '@core/remotes/mfe.js';
import { runInScope, scoped, useScopeCarrier } from '@core/foundation/scope.js';
import { defineTag } from '@core/elements/mount.js';
import { prepareTakeover } from '@core/elements/takeover.js';
import { readJson } from '@core/foundation/json.js';
import { pinned } from '@core/foundation/pins.js';
import {
  prefetchTemplates,
  registerTemplateGroups,
  seedTemplates,
} from '@core/template/template.js';

/** @import { ApplicationRoot, ApplicationServer, ApplicationSpec, StartedApplication, StartupStep, StartupStepRun } from '@core/application/types.js' */
/** @import { AppManifest } from '@core/remotes/types.js' */

/**
 * Prefix of the User Timing measure each step emits.
 *
 * Regressions happen inside a step and hide in the total. Each step reports its duration
 * on the returned `steps` and as a measure, so the performance panel, field beacons and
 * the benchmark can read it without holding the return value.
 */
export const STARTUP_MEASURE = 'srl:startup:';

/**
 * A step of startup failed. `step` names which one, `cause` is what went wrong.
 *
 * `code` is the catalogue's name for the problem, so the development server reports it
 * as it reports a check. A cause with a code of its own names the problem more
 * precisely, and the reporter prefers it. ADR-0125.
 */
export class ApplicationStartupError extends Error {
  /** @type {StartupStep} */
  step;

  /** @readonly */
  code = 'runtime/startup';

  /**
   * @param {StartupStep} step
   * @param {unknown} cause
   */
  constructor(step, cause) {
    super(`Application startup failed at step "${step}": ${describe(cause)}`, { cause });
    this.name = 'ApplicationStartupError';
    this.step = step;
  }
}

/**
 * Where a renderer outside a browser waits for the application. `cli/server/worker.mjs`
 * repeats it, because it runs the application's own copy of this module. ADR-0162.
 */
const SERVER = Symbol.for('srl.server');

/**
 * The startup this tab ran last, and whether it is waiting for the application's own
 * code. One per application scope.
 */
const startup = scoped(
  /** @returns {{ run: Promise<StartedApplication> | null, inHook: boolean }} */
  () => ({ run: null, inHook: false }),
);

/**
 * Boot an application.
 *
 * `spec.environment` is installed before the first step, so every step and everything
 * that runs after them reads the page through it. Without one, the installed
 * environment stays, which is the browser's unless a test installed another.
 *
 * Steps run in this order, and each is skipped when the application doesn't use it.
 *
 *   1. `configure`   Synchronous setup that must come first, typically
 *                    `configureTheme()`.
 *   2. `manifest`    Fetch, admit and install `app.manifest.json`. Remote locations,
 *                    the API base and the locale settings all come from it.
 *   3. `templates`   Seed the template cache from `templateBundle`, or start the entry
 *                    group of `templateGroups` (or all of a flat `templateFiles`).
 *                    Other groups start with their chunk.
 *   4. `locale`      Await `configureI18n`, so nothing renders untranslated.
 *   5. `providers`   Install injection providers, most of them configured from the
 *                    manifest.
 *   6. `ready`       Settle what the first route must not race, such as a session
 *                    restore.
 *   7. `root`        Import the root element's module and verify that it defined the
 *                    element. Components start rendering here.
 *
 * The root module is imported dynamically, because a static import would evaluate
 * before any step runs.
 *
 * On a server the call hands `spec` to the renderer, which runs these steps once per
 * request, each in an application scope of its own. The call then never returns there,
 * because what follows it belongs to a tab. ADR-0162.
 *
 * A prerendered page has no handlers until its hosts take over. Its document already holds
 * what a visitor clicks and types in the meantime, and startup begins to do so for a page
 * that came without the rules. ADR-0161, ADR-0169.
 *
 * Every step that runs reports its duration on `steps` and as a `srl:startup:<step>`
 * User Timing measure.
 *
 * @param {ApplicationSpec} spec
 * @returns {Promise<StartedApplication>}
 */
export function startApplication(spec) {
  const server = /** @type {Partial<Record<symbol, ApplicationServer>>} */ (globalThis)[SERVER];
  if (server === undefined) {
    const run = start(spec);
    startup().run = run;

    // The caller gets a promise of its own. Waiting for `run` elsewhere then never marks
    // the caller's as handled, and a failed startup still reaches the page's reporters.
    return run.then((started) => started);
  }

  server.serve({
    carry: useScopeCarrier,
    start: (environment) => runInScope(() => start({ ...spec, environment })),
  });
  return new Promise(() => {});
}

/**
 * Settles as the tab's `startApplication` call does, or resolves at once when nothing
 * has called it.
 *
 * @returns {Promise<unknown>}
 * @internal
 */
export function startupSettled() {
  return startup().run ?? Promise.resolve();
}

/**
 * Whether startup is waiting for a hook or for the root module.
 *
 * A browser can't tell which code makes a call after an `await`, so this answers for
 * everything that runs in the meantime.
 *
 * @returns {boolean}
 * @internal
 */
export function startupInHook() {
  return startup().inHook;
}

/**
 * Run the startup steps in the current scope.
 *
 * @param {ApplicationSpec} spec
 * @returns {Promise<StartedApplication>}
 */
async function start(spec) {
  /** @type {StartupStepRun[]} */
  const steps = [];

  const { configure, providers, ready, root } = spec;

  if (spec.environment !== undefined) useEnvironment(spec.environment);

  // `configure` runs inside the caller's own call, so nothing waits without a reason.
  const loading = pageEnvironment().documentElement === null ? undefined : prepareTakeover();
  if (loading !== undefined) await loading;

  if (configure !== undefined) await step('configure', steps, () => hook(configure));

  const manifest = await step('manifest', steps, async () => {
    const value = spec.manifest ?? (await loadManifest(spec.manifestUrl));
    useManifest(value);
    return value;
  });

  // A bundle wins over prefetching, since it already holds the markup.
  const bundle = manifest.templateBundle;
  if (bundle !== undefined) {
    await step('templates', steps, () => seedTemplateBundle(bundle));
  } else if (manifest.templateFiles.length > 0) {
    await step('templates', steps, () => {
      // Register the groups before starting the entry group, so starting it marks it
      // started and its first component doesn't start it again.
      registerTemplateGroups(manifest.templateGroups);
      prefetchTemplates(entryTemplates(manifest));
    });
  }

  await step('locale', steps, () => configureI18n(manifest.i18n));

  if (providers !== undefined) {
    await step('providers', steps, () => hook(() => providers(manifest)));
  }
  if (ready !== undefined) await step('ready', steps, () => hook(() => ready(manifest)));
  if (root !== undefined) await step('root', steps, () => defineRoot(root));

  return { manifest, steps };
}

/**
 * The templates a first paint needs. That is the `entry` group when the manifest has
 * groups, and the whole flat list under source delivery. ADR-0081.
 *
 * @param {AppManifest} manifest
 * @returns {readonly string[]}
 */
function entryTemplates(manifest) {
  return manifest.templateGroups.entry ?? manifest.templateFiles;
}

/**
 * Run one step, record its duration and attach its name to any failure. The duration is
 * recorded in `finally`, so a failed step still reports how long it took.
 *
 * @template T
 * @param {StartupStep} name
 * @param {StartupStepRun[]} steps
 * @param {() => T | Promise<T>} body
 * @returns {Promise<T>}
 */
async function step(name, steps, body) {
  const run = { name, duration: 0 };
  steps.push(run);
  const started = performance.now();
  try {
    return await body();
  } catch (cause) {
    throw new ApplicationStartupError(name, cause);
  } finally {
    const ended = performance.now();
    run.duration = ended - started;
    performance.measure(`${STARTUP_MEASURE}${name}`, { start: started, end: ended });
  }
}

/**
 * Run the application's own code, and record that startup waits for it.
 *
 * A body that returns no promise has ended when this call returns. What follows an
 * unawaited `startApplication` is then never taken for part of `configure`.
 *
 * @template T
 * @param {() => T | Promise<T>} body
 * @returns {Promise<T>}
 */
async function hook(body) {
  const state = startup();
  state.inHook = true;
  try {
    const result = body();
    return isPromise(result) ? await result : result;
  } finally {
    state.inHook = false;
  }
}

/**
 * @template T
 * @param {T | Promise<T>} value
 * @returns {value is Promise<T>}
 */
function isPromise(value) {
  return typeof (/** @type {{ then?: unknown } | null | undefined} */ (value)?.then) === 'function';
}

/**
 * Fetch the template bundle under its pin and seed the cache.
 *
 * A missing bundle isn't a startup failure. The page still works with one request per
 * template, and `npm run verify` reports a stale bundle. A bundle that fails its pin
 * seeds nothing, so each template loads on its own under its own pin. ADR-0129.
 *
 * @param {string} url
 * @returns {Promise<void>}
 */
async function seedTemplateBundle(url) {
  /** @type {Response} */
  let response;
  try {
    response = await fetch(url, pinned(url, { cache: 'no-cache' }));
  } catch {
    return;
  }
  if (response.ok) seedTemplates(await readJson(response));
}

/**
 * Import the root module and check that it defined the root element.
 *
 * `@core/elements/mount.js` performs the check, as it does for every load-then-define
 * path. The page already contains the root element, so importing the module upgrades it.
 * The tag comes from the root class's definition. A spec that names no component throws,
 * because an element that never upgrades is a blank page.
 *
 * @param {ApplicationRoot} root
 * @returns {Promise<void>}
 */
async function defineRoot(root) {
  const tag = await defineTag({
    where: 'the application root',
    tag: root.tag,
    load: () => hook(root.load),
  });
  if (tag === undefined) {
    throw new Error(
      'The root module named no component. Resolve `load` to the root class, with ' +
        '`.then((module) => module.AppRoot)`, or declare `root.tag`.',
    );
  }
}

/**
 * @param {unknown} cause
 * @returns {string}
 */
function describe(cause) {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === 'string') return cause;
  return JSON.stringify(cause) ?? 'an unknown error';
}
