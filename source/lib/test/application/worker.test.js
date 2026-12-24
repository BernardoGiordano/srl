import { registerServiceWorker } from '@core/application/worker.js';
import { NAVIGATION_MEASURE } from '@core/navigation/router.js';
import { assert } from '../harness.js';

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
 * Long enough for an observer callback and the promise work after it. A negative
 * assertion has no event to wait on.
 */
function shortly() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

describe('service worker registration', () => {
  /** @type {ReturnType<typeof stubRegister>} */
  let stub;

  beforeEach(() => {
    performance.clearMeasures(NAVIGATION_MEASURE);
    stub = stubRegister();
  });

  afterEach(() => {
    stub.restore();
    performance.clearMeasures(NAVIGATION_MEASURE);
  });

  it('waits for the first navigation to settle', async () => {
    const registered = registerServiceWorker();
    await shortly();
    assert.equal(stub.calls.length, 0, 'it registered while the first navigation was in flight');

    performance.measure(NAVIGATION_MEASURE);
    assert.ok((await registered) !== null);
    assert.equal(stub.calls.length, 1);
    assert.ok(stub.calls[0]?.endsWith('/sw.js'), `it registered ${String(stub.calls[0])}`);
  });

  it('counts a navigation that settled before the call', async () => {
    performance.measure(NAVIGATION_MEASURE);

    assert.ok((await registerServiceWorker()) !== null);
    assert.equal(stub.calls.length, 1);
  });

  it('waits for what the application names instead', async () => {
    /** @type {() => void} */
    let release = () => {};
    const after = new Promise((resolve) => {
      release = () => resolve(undefined);
    });

    const registered = registerServiceWorker({ after });
    performance.measure(NAVIGATION_MEASURE);
    await shortly();
    assert.equal(stub.calls.length, 0, 'the navigation replaced the application\'s condition');

    release();
    assert.ok((await registered) !== null);
    assert.equal(stub.calls.length, 1);
  });

  it('registers nothing when the application says not to', async () => {
    performance.measure(NAVIGATION_MEASURE);

    assert.equal(await registerServiceWorker({ when: false }), null);
    assert.equal(stub.calls.length, 0);
  });
});
