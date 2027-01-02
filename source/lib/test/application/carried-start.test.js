import { useManifest } from '@core/remotes/mfe.js';
import { startApplication } from '@core/application/runtime.js';
import { assert, mount, present, unmountAll } from '../harness.js';

/** @import { TakeoverShare } from '@core/elements/types.js' */

/**
 * Startup on a page whose document didn't load the rules for a rendered one, as under
 * source delivery. ADR-0169.
 *
 * A module loads once, so the page without a render comes first.
 */

const MANIFEST = new URL('../fixtures/startup-manifest.json', import.meta.url).href;

/** Whether the rules have run in this page. */
const loaded = () =>
  /** @type {Record<symbol, TakeoverShare | undefined>} */ (/** @type {unknown} */ (globalThis))[
    Symbol.for('srl.takeover')
  ]?.holdInput !== undefined;

describe('startup and the rules for a rendered page', () => {
  afterEach(() => {
    unmountAll();
    useManifest(undefined);
  });

  it('asks for nothing when the page holds no render, and configures at once', async () => {
    let configured = false;
    const starting = startApplication({
      manifestUrl: MANIFEST,
      configure: () => {
        configured = true;
      },
    });
    assert.ok(configured, 'inside the call');
    await starting;
    assert.notOk(loaded());
  });

  it('loads them before the first step when the page holds one', async () => {
    const view = mount('<carried-start data-projects-content=""><button type="button">Go</button></carried-start>');
    let clicks = 0;
    view.addEventListener('click', () => {
      clicks += 1;
    });
    await startApplication({
      manifestUrl: MANIFEST,
      configure: () => {
        assert.ok(loaded());
        present(view.querySelector('button')).click();
      },
    });
    assert.equal(clicks, 0, 'the click is held');
  });
});
