import { pageEnvironment, requestEnvironment, useEnvironment } from '@core/foundation/environment.js';
import { manifest, useManifest } from '@core/remotes/mfe.js';
import { ApplicationStartupError, startApplication } from '@core/application/runtime.js';
import { attachTemplate, loadTemplate } from '@core/template/template.js';
import { assert, present } from '../harness.js';
import { pinOf, withPagePins } from '../page-pins.js';

/** @import { AppManifest } from '@core/remotes/types.js' */

/**
 * Startup, tested through the interface an application calls.
 *
 * With the boot sequence in each application's main.js, verifying the order would mean
 * booting an application in a browser and asserting on rendered output, so a reordering
 * bug would surface as a failing smoke test somewhere else. Here the order, the skipped
 * steps and the failure messages are all assertions of the library's own.
 */

const MANIFEST = new URL('../fixtures/startup-manifest.json', import.meta.url).href;
const BUNDLED = new URL('../fixtures/startup-bundled-manifest.json', import.meta.url).href;
const MISSING_BUNDLE = new URL('../fixtures/startup-missing-bundle-manifest.json', import.meta.url)
  .href;
const TAMPERED = new URL('../fixtures/startup-tampered-manifest.json', import.meta.url).href;
const SPLIT = new URL('../fixtures/startup-split-manifest.json', import.meta.url).href;
const GROUPED = new URL('../fixtures/startup-grouped-manifest.json', import.meta.url).href;

/**
 * The names of the steps that ran. Each entry carries its duration too, so the order,
 * which is what most of these cases are about, reads through here rather than through
 * an assertion on objects whose timings are never the same twice.
 *
 * @param {import('@core/application/types.js').StartedApplication} started
 * @returns {string[]}
 */
const names = (started) => started.steps.map((run) => run.name);

describe('application startup', () => {
  afterEach(() => {
    useManifest(undefined);
  });

  it('hands its spec to a server instead of starting', async () => {
    const server = Symbol.for('srl.server');
    /** @type {import('@core/application/types.js').ServedApplication[]} */
    const served = [];
    let configured = 0;
    Object.defineProperty(globalThis, server, {
      value: { serve: (/** @type {typeof served[number]} */ application) => served.push(application) },
      configurable: true,
    });
    try {
      let returned = false;
      void startApplication({ manifestUrl: MANIFEST, configure: () => { configured += 1; } }).then(() => {
        returned = true;
      });
      await new Promise((resolve) => setTimeout(resolve));
      assert.equal(served.length, 1);
      assert.equal(configured, 0, 'no step ran');
      assert.notOk(returned, 'what follows the call belongs to a tab');
    } finally {
      Reflect.deleteProperty(globalThis, server);
    }
  });

  it('runs only the steps the application declares', async () => {
    const started = await startApplication({ manifestUrl: MANIFEST });

    // No theme, no providers and no session, which is a minimal application's shape.
    // The skipped steps are absent rather than run with a default, which is what keeps
    // an optional feature optional.
    assert.sameArray(names(started), ['manifest', 'locale']);
    assert.equal(present(started.manifest.auth).apiBaseUrl, '/api/');
    assert.equal(manifest(), started.manifest, 'startup must install what it validated');
  });

  it('orders every step and awaits each one before the next', async () => {
    /** @type {string[]} */
    const order = [];

    const started = await startApplication({
      manifestUrl: MANIFEST,
      configure: () => {
        order.push('configure');
      },
      // Each hook receives the validated manifest, so an application reads its
      // runtime configuration from the argument rather than from a global.
      //
      // Deliberately slow. A runtime that fired the hooks without awaiting them
      // would record this one after `ready`, which is the class of bug that stays
      // invisible until a guard races a session restore.
      providers: async (received) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push(`providers:${present(received.auth).apiBaseUrl}`);
      },
      ready: () => {
        order.push('ready');
      },
      root: {
        tag: 'startup-fixture-root',
        load: async () => {
          order.push('root');
          await import('../fixtures/startup-root.js');
        },
      },
    });

    assert.sameArray(order, ['configure', 'providers:/api/', 'ready', 'root']);
    assert.sameArray(names(started), [
      'configure',
      'manifest',
      'locale',
      'providers',
      'ready',
      'root',
    ]);
    assert.ok(customElements.get('startup-fixture-root'), 'the root element must be defined');
  });

  it('reports what each step cost, on the result and as a User Timing measure', async () => {
    const started = await startApplication({
      manifestUrl: MANIFEST,
      // Deliberately slow, and the only slow step, because a per-step duration that
      // came from a shared stopwatch would spread this wait across the steps around
      // it.
      providers: () => new Promise((resolve) => setTimeout(resolve, 20)),
    });

    const providers = present(
      started.steps.find((run) => run.name === 'providers'),
      'the providers step must be reported',
    );
    assert.ok(
      providers.duration >= 15,
      `the slow step must carry its own duration, got ${String(providers.duration)} ms`,
    );

    const locale = present(started.steps.find((run) => run.name === 'locale'));
    assert.ok(locale.duration < providers.duration, 'each step is timed on its own');

    // The measure is what a profiler and the benchmark harness read. Neither holds
    // this return value, and the harness only looks at the page long after startup
    // resolved.
    const measure = present(
      performance.getEntriesByName('srl:startup:providers', 'measure').at(-1),
      'the step must emit a srl:startup: measure',
    );
    assert.ok(
      Math.abs(measure.duration - providers.duration) < 1,
      'the measure and the reported duration must be the same fact',
    );
  });

  it('measures a step that failed, up to the point it failed', async () => {
    await assert.rejects(
      () =>
        startApplication({
          manifestUrl: MANIFEST,
          ready: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            throw new Error('session endpoint unreachable');
          },
        }),
      'Application startup failed at step "ready"',
    );

    // A boot that fails slowly is the case where the timing matters most, and it is
    // the one a stopwatch stopped after the body would lose.
    const measure = present(
      performance.getEntriesByName('srl:startup:ready', 'measure').at(-1),
      'a failed step must still be measured',
    );
    assert.ok(
      measure.duration >= 15,
      `expected the failure to carry its wait, got ${String(measure.duration)} ms`,
    );
  });

  it('accepts an already-validated manifest instead of fetching one', async () => {
    const embedded = /** @type {AppManifest} */ ({
      remotes: [],
      auth: { apiBaseUrl: '/api/' },
      i18n: { defaultLocale: 'en', supportedLocales: ['en'], bundles: [] },
      templateGroups: {},
      templateFiles: [],
    });

    const started = await startApplication({ manifest: embedded });
    assert.equal(started.manifest, embedded);
    assert.equal(manifest(), embedded);
  });

  it('installs the environment the spec names before the first step', async () => {
    const environment = requestEnvironment({
      url: new URL('/orders', location.origin).href,
      headers: new Headers({ 'Accept-Language': 'en' }),
    });
    /** @type {unknown} */
    let seen;
    try {
      await startApplication({
        environment,
        manifestUrl: MANIFEST,
        configure: () => {
          seen = pageEnvironment();
        },
      });
      assert.equal(seen, environment, 'the first step reads it');
      assert.equal(pageEnvironment(), environment, 'and it stays installed');
    } finally {
      useEnvironment();
    }
  });

  it('names the failing step and keeps the original error as its cause', async () => {
    const cause = new Error('token endpoint unreachable');

    /** @type {unknown} */
    let caught;
    try {
      await startApplication({ manifestUrl: MANIFEST, ready: () => Promise.reject(cause) });
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof ApplicationStartupError, 'the failure must name the step');
    const failure = /** @type {ApplicationStartupError} */ (caught);
    assert.equal(failure.step, 'ready');
    assert.equal(failure.code, 'runtime/startup', 'srl serve reports the failure under this code');
    assert.equal(failure.cause, cause, 'the original error must survive');
    assert.includes(
      failure.message,
      'Application startup failed at step "ready": token endpoint unreachable',
    );
  });

  it('reports a manifest that cannot be fetched as the manifest step', async () => {
    await assert.rejects(
      () => startApplication({ manifestUrl: '/lib/test/fixtures/startup-no-such-manifest.json' }),
      'Application startup failed at step "manifest"',
    );
  });

  it('refuses a root module that defines no element', async () => {
    // The message is `@core/elements/mount.js`'s, which is what matters here. The root
    // element is checked by the same rule as an outlet target, a route level and a
    // remote root, so all four report a module that defined nothing the same way.
    await assert.rejects(
      () =>
        startApplication({
          manifestUrl: MANIFEST,
          root: {
            tag: 'startup-undefined-root',
            load: () => import('../fixtures/startup-silent-root.js'),
          },
        }),
      'the application root names <startup-undefined-root>, still undefined after `load` resolved',
    );
  });

  it('seeds the template cache from the manifest bundle', async () => {
    // Admission refuses a bundle the page doesn't pin. ADR-0129.
    const bundle = '/lib/test/fixtures/startup-templates.json';
    const started = await withPagePins({ [bundle]: await pinOf(bundle) }, () =>
      startApplication({ manifestUrl: BUNDLED }),
    );
    assert.sameArray(names(started), ['manifest', 'templates', 'locale']);

    // No such file exists. Resolving it proves the source came from the bundle,
    // and that the seed happened before anything could ask for a template.
    const template = await loadTemplate('/lib/test/fixtures/startup-seeded.html');
    assert.equal(typeof template, 'function');
  });

  it('starts anyway when the configured template bundle is missing', async () => {
    const started = await withPagePins(
      { '/lib/test/fixtures/startup-no-such-bundle.json': `sha384-${'A'.repeat(64)}` },
      () => startApplication({ manifestUrl: MISSING_BUNDLE }),
    );

    // A bundle is an optimisation. Absent, every template costs its own request and
    // the page still works, so failing startup over it would trade a slower boot for
    // no boot.
    assert.sameArray(names(started), ['manifest', 'templates', 'locale']);
  });

  it('seeds nothing from a bundle that fails its pin', async () => {
    // A bundle can replace any template, so changed bytes must not reach the cache.
    // Each template then loads on its own, under its own pin. ADR-0129.
    const started = await withPagePins(
      { '/lib/test/fixtures/startup-tampered-templates.json': `sha384-${'A'.repeat(64)}` },
      () => startApplication({ manifestUrl: TAMPERED }),
    );
    assert.sameArray(names(started), ['manifest', 'templates', 'locale']);
    await assert.rejects(
      () => loadTemplate('/lib/test/fixtures/startup-tampered.html'),
      'Cannot load template',
    );
  });

  it('starts every template the manifest names without waiting for any of them', async () => {
    const url = '/lib/test/fixtures/route-layout.html';
    let resolveFetch = () => {};
    const blocked = new Promise((resolve) => {
      resolveFetch = () => {
        resolve(undefined);
      };
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = /** @type {typeof globalThis.fetch} */ (
      async (/** @type {RequestInfo | URL} */ input, /** @type {RequestInit} */ init) => {
        const href =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (href.endsWith(url)) {
          // Held open for the whole of startup. A step that awaited the prefetch
          // would never reach `locale`, which is the property under test. The ordering
          // matters and the completion does not.
          await blocked;
        }
        return realFetch(input, init);
      }
    );
    try {
      const started = await startApplication({ manifestUrl: SPLIT });
      assert.sameArray(names(started), ['manifest', 'templates', 'locale']);
      assert.sameArray([...started.manifest.templateFiles], [url]);

      resolveFetch();
      // The request was in flight before this line, so the component that asks for
      // it later shares that one rather than starting a second. ADR-0081.
      assert.equal(typeof (await loadTemplate(url)), 'function');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('starts the entry group at step 3 and a chunk group when its chunk asks', async () => {
    const entry = '/lib/test/fixtures/grouped-entry.html';
    const deferred = '/lib/test/fixtures/grouped-deferred.html';
    const sibling = '/lib/test/fixtures/grouped-deferred-sibling.html';

    /** @type {string[]} */
    const requested = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = /** @type {typeof globalThis.fetch} */ (
      async (/** @type {RequestInfo | URL} */ input, /** @type {RequestInit} */ init) => {
        const href =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (href.endsWith('.html')) requested.push(new URL(href).pathname);
        return realFetch(input, init);
      }
    );
    try {
      const started = await startApplication({ manifestUrl: GROUPED });
      assert.sameArray(names(started), ['manifest', 'templates', 'locale']);

      // What the grouping is for. Startup started the markup the entry closure needs
      // and nothing else, where a flat list could only have started both. ADR-0081.
      assert.sameArray(requested, [entry]);

      // And it stays nothing else. A group startup did not start is not a group
      // startup deferred, because nothing in the deferred chunk has been asked for, so
      // a visitor a guard would have turned away has fetched none of it. ADR-0081.
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.sameArray(requested, [entry]);

      // The chunk arrives and its first component is defined, which is where
      // `defineComponent` calls `attachTemplate`. Both of the chunk's templates
      // start there, so the second component does not pay ADR-0081's round trip
      // when the module body reaches it.
      await attachTemplate(class DeferredComponent {}, deferred);
      assert.sameArray(requested, [entry, deferred, sibling]);

      // Derived, entry first, so a caller that wants every template this artifact
      // holds does not have to know how the document was partitioned.
      assert.sameArray([...started.manifest.templateFiles], [entry, deferred, sibling]);
      assert.sameArray([...(started.manifest.templateGroups.entry ?? [])], [entry]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
