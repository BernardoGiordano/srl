import { html } from 'lit';
import { startApplication } from '@core/application/runtime.js';
import { registerServiceWorker } from '@core/application/worker.js';
import { defineComponent } from '@core/elements/component.js';
import { SignalElement } from '@core/elements/signal-element.js';
import { NAVIGATION_MEASURE, attachRouter } from '@core/navigation/router.js';
import { assert, freshScope, mount, unmountAll } from '../harness.js';

/** @import { RouterAttachment } from '@core/navigation/router.js' */
/** @import { RouteDef } from '@core/navigation/types.js' */
/** @import { AppManifest } from '@core/remotes/types.js' */

/** An application with no remotes and one locale, so startup fetches nothing. */
const MANIFEST = /** @type {AppManifest} */ ({
  remotes: [],
  i18n: { defaultLocale: 'en', supportedLocales: ['en'], bundles: [] },
  templateGroups: {},
  templateFiles: [],
});

/**
 * Replaces `navigator.serviceWorker.register` for one test, so the test sees when
 * registration starts without installing a worker on the test origin.
 */
function stubRegister() {
  const container = /** @type {ServiceWorkerContainer & { register: unknown }} */ (navigator.serviceWorker);
  /** @type {string[]} */
  const calls = [];
  container.register = (/** @type {unknown} */ url) => {
    calls.push(String(url));
    return Promise.resolve(/** @type {ServiceWorkerRegistration} */ ({}));
  };
  return {
    calls,
    restore: () => {
      delete (/** @type {{ register?: unknown }} */ (container)).register;
    },
  };
}

/**
 * Long enough for a registration that doesn't wait to go through. A negative assertion
 * has no event to wait on.
 */
function shortly() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

/** A promise a test settles by hand. */
function deferred() {
  /** @type {() => void} */
  let release = () => undefined;
  const promise = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  return { promise, release: () => release() };
}

/** What the entry navigation of the current test waits for. */
let data = deferred();

/**
 * Every router the current test attached, so none outlives it.
 *
 * @type {Array<Promise<RouterAttachment>>}
 */
let attaching = [];

/**
 * Attach a router whose entry navigation is in flight until `data` is released.
 *
 * @param {HTMLElement} host
 */
function attach(host) {
  const attachment = attachRouter(host, ROUTES);
  attaching.push(attachment);
  return attachment;
}

/**
 * One route for every URL, whose data arrives when the test releases it.
 *
 * @type {readonly RouteDef[]}
 */
const ROUTES = [
  {
    path: '*',
    mount: () => document.createElement('div'),
    resolve: { record: () => data.promise },
  },
];

/** A shell that attaches the router from `onMount`, as an application's does. */
class WorkerShell extends SignalElement {
  render() {
    return html`<main></main>`;
  }

  onMount() {
    void attach(this);
  }
}
await defineComponent({
  tag: 'test-worker-shell',
  element: WorkerShell,
  module: import.meta.url,
  template: false,
});

/** A layout that renders the next one, and the shell at the bottom. */
class WorkerLayout extends SignalElement {
  static properties = { depth: { type: Number } };

  depth = 0;

  render() {
    return this.depth === 0
      ? html`<test-worker-shell></test-worker-shell>`
      : html`<test-worker-layout .depth=${this.depth - 1}></test-worker-layout>`;
  }
}
await defineComponent({
  tag: 'test-worker-layout',
  element: WorkerLayout,
  module: import.meta.url,
  template: false,
});

/**
 * An application root whose shell is several layouts down, so the router is attached
 * several renders later than the root's own `onMount`.
 *
 * @param {string} tag
 */
function root(tag) {
  return {
    tag,
    load: () =>
      defineComponent({
        tag,
        element: class extends SignalElement {
          render() {
            return html`<test-worker-layout .depth=${4}></test-worker-layout>`;
          }
        },
        module: import.meta.url,
        template: false,
      }),
  };
}

describe('service worker registration', () => {
  /** @type {ReturnType<typeof stubRegister>} */
  let stub;

  beforeEach(() => {
    freshScope();
    performance.clearMeasures(NAVIGATION_MEASURE);
    data = deferred();
    stub = stubRegister();
  });

  afterEach(async () => {
    stub.restore();
    data.release();
    for (const result of await Promise.allSettled(attaching)) {
      if (result.status === 'fulfilled') result.value.stop();
    }
    attaching = [];
    unmountAll();
  });

  describe('without a router', () => {
    it('registers once the page has loaded', async () => {
      Object.defineProperty(document, 'readyState', { value: 'interactive', configurable: true });
      try {
        const registered = registerServiceWorker();
        await shortly();
        assert.equal(stub.calls.length, 0, 'it registered before the page loaded');

        dispatchEvent(new Event('load'));
        assert.ok((await registered) !== null);
        assert.equal(stub.calls.length, 1);
        assert.ok(stub.calls[0]?.endsWith('/sw.js'), `it registered ${String(stub.calls[0])}`);
      } finally {
        Reflect.deleteProperty(document, 'readyState');
      }
    });

    it('registers after an application that attached none has started', async () => {
      await startApplication({ manifest: MANIFEST });

      assert.ok((await registerServiceWorker()) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('registers nothing when startup fails', async () => {
      const registered = registerServiceWorker();
      await assert.rejects(
        () =>
          startApplication({
            manifest: MANIFEST,
            ready: () => Promise.reject(new Error('session endpoint unreachable')),
          }),
        'session endpoint unreachable',
      );

      assert.equal(await registered, null);
      assert.equal(stub.calls.length, 0);
    });
  });

  describe('with a router', () => {
    it('waits for the first navigation to settle', async () => {
      void attach(mount('<div><main></main></div>'));
      const registered = registerServiceWorker();
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

      data.release();
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('counts a navigation that settled before the call', async () => {
      data.release();
      await attach(mount('<div><main></main></div>'));

      assert.ok((await registerServiceWorker()) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('sees the router a started application attaches from its shell', async () => {
      mount('<test-worker-root-started></test-worker-root-started>');
      await startApplication({ manifest: MANIFEST, root: root('test-worker-root-started') });

      const registered = registerServiceWorker();
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

      data.release();
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('waits for startup when the call comes first', async () => {
      mount('<test-worker-root-starting></test-worker-root-starting>');
      const session = deferred();

      const registered = registerServiceWorker();
      const starting = startApplication({
        manifest: MANIFEST,
        ready: () => session.promise,
        root: root('test-worker-root-starting'),
      });
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while startup was in flight');

      session.release();
      await starting;
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

      data.release();
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('registers when the router found nowhere to attach', async () => {
      const attachment = attach(mount('<div></div>'));
      const registered = registerServiceWorker();

      await assert.rejects(() => attachment, 'renders no element matching "main"');
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });
  });

  describe('while the application starts', () => {
    /** @typedef {ReturnType<typeof registerServiceWorker>} Registration */

    for (const hook of /** @type {const} */ (['configure', 'providers', 'ready'])) {
      it(`lets a ${hook} hook await it`, async () => {
        /** @type {Awaited<Registration> | undefined} */
        let registration;

        const started = await startApplication({
          manifest: MANIFEST,
          [hook]: async () => {
            registration = await registerServiceWorker();
          },
        });

        assert.ok(started.steps.some((run) => run.name === hook));
        assert.ok(registration !== undefined && registration !== null);
        assert.equal(stub.calls.length, 1);
      });
    }

    it('lets a hook return it', async () => {
      await startApplication({ manifest: MANIFEST, ready: () => registerServiceWorker() });

      assert.equal(stub.calls.length, 1);
    });

    it('lets a hook await it after other work', async () => {
      /** @type {Awaited<Registration> | undefined} */
      let registration;

      await startApplication({
        manifest: MANIFEST,
        ready: async () => {
          await shortly();
          registration = await registerServiceWorker();
        },
      });

      assert.ok(registration !== undefined && registration !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('lets a hook await a function that awaits it', async () => {
      const session = async () => {
        await shortly();
        return { registration: await registerServiceWorker() };
      };
      /** @type {Awaited<ReturnType<typeof session>> | undefined} */
      let opened;

      await startApplication({
        manifest: MANIFEST,
        ready: async () => {
          opened = await session();
        },
      });

      assert.ok(opened !== undefined && opened.registration !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('lets a hook await what an earlier hook kept', async () => {
      /** @type {Promise<Awaited<Registration>> | undefined} */
      let direct;
      /** @type {Promise<Awaited<Registration>> | undefined} */
      let wrapped;

      await startApplication({
        manifest: MANIFEST,
        configure: () => {
          direct = registerServiceWorker();
          wrapped = (async () => await registerServiceWorker({ url: '/other.js' }))();
        },
        ready: () => Promise.all([direct, wrapped]),
      });

      assert.equal(stub.calls.length, 2);
    });

    it('lets a hook await a call made before startup', async () => {
      const registered = registerServiceWorker();

      await startApplication({ manifest: MANIFEST, ready: () => registered });

      assert.equal(stub.calls.length, 1);
    });

    it('lets the root module await it', async () => {
      mount('<worker-fixture-root></worker-fixture-root>');

      const started = await startApplication({
        manifest: MANIFEST,
        root: {
          tag: 'worker-fixture-root',
          load: () => import('../fixtures/worker-root.js'),
        },
      });

      assert.equal(started.steps.at(-1)?.name, 'root');
      assert.ok((await import('../fixtures/worker-root.js')).registration !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('lets `root.load` await it', async () => {
      mount('<test-worker-root-loading></test-worker-root-loading>');
      const { tag, load } = root('test-worker-root-loading');

      await startApplication({
        manifest: MANIFEST,
        root: {
          tag,
          load: async () => {
            await registerServiceWorker();
            return load();
          },
        },
      });

      assert.equal(stub.calls.length, 1);
    });

    it('still waits for the page to load when a hook awaits it', async () => {
      Object.defineProperty(document, 'readyState', { value: 'interactive', configurable: true });
      try {
        const starting = startApplication({
          manifest: MANIFEST,
          ready: () => registerServiceWorker(),
        });
        await shortly();
        assert.equal(stub.calls.length, 0, 'it registered before the page loaded');

        dispatchEvent(new Event('load'));
        await starting;
        assert.equal(stub.calls.length, 1);
      } finally {
        Reflect.deleteProperty(document, 'readyState');
      }
    });

    it('waits for the first view when the hook lets it run', async () => {
      mount('<test-worker-root-unawaited></test-worker-root-unawaited>');
      const session = deferred();
      /** @type {Registration | undefined} */
      let kept;

      const starting = startApplication({
        manifest: MANIFEST,
        ready: () => {
          kept = registerServiceWorker();
          return session.promise;
        },
        root: root('test-worker-root-unawaited'),
      });
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while startup was in flight');

      session.release();
      await starting;
      const registered = (async () => await kept)();
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

      data.release();
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('waits for the first view when the caller of `startApplication` awaits it', async () => {
      mount('<test-worker-root-beside></test-worker-root-beside>');
      const session = deferred();

      const starting = startApplication({
        manifest: MANIFEST,
        configure: () => undefined,
        ready: () => session.promise,
        root: root('test-worker-root-beside'),
      });
      const registered = (async () => await registerServiceWorker())();
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while startup was in flight');

      session.release();
      await starting;
      await shortly();
      assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

      data.release();
      assert.ok((await registered) !== null);
      assert.equal(stub.calls.length, 1);
    });

    it('leaves a failed startup for the page to report', async () => {
      /** @type {unknown[]} */
      const unhandled = [];
      const record = (/** @type {PromiseRejectionEvent} */ event) => {
        unhandled.push(event.reason);
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      addEventListener('unhandledrejection', record, { capture: true });
      try {
        void startApplication({
          manifest: MANIFEST,
          ready: () => Promise.reject(new Error('session endpoint unreachable')),
        });

        assert.equal(await registerServiceWorker(), null);
        await shortly();
        assert.equal(unhandled.length, 1);
        assert.ok(String(unhandled[0]).includes('session endpoint unreachable'));
      } finally {
        removeEventListener('unhandledrejection', record, { capture: true });
      }
    });
  });

  it('waits for what the application names instead', async () => {
    const condition = deferred();

    const registered = registerServiceWorker({ after: condition.promise });
    await shortly();
    assert.equal(stub.calls.length, 0, 'the default replaced the application\'s condition');

    condition.release();
    assert.ok((await registered) !== null);
    assert.equal(stub.calls.length, 1);
  });

  it('registers on what the application names while a navigation is in flight', async () => {
    void attach(mount('<div><main></main></div>'));

    assert.ok((await registerServiceWorker({ after: Promise.resolve() })) !== null);
    assert.equal(stub.calls.length, 1);
  });

  it('registers nothing when the application says not to', async () => {
    assert.equal(await registerServiceWorker({ when: false }), null);
    assert.equal(stub.calls.length, 0);
  });
});
