import { html } from 'lit';
import { SignalElement } from '@core/elements/signal-element.js';
import { attachRouter, navigationError } from '@core/navigation/router.js';
import { TAKEOVER_MARK, isCarried } from '@core/elements/takeover.js';
import { assert, mount, present, settled, unmountAll } from '../harness.js';

/** @import { RouterAttachment } from '@core/navigation/router.js' */
/** @import { RouteDef } from '@core/navigation/types.js' */

/**
 * The entry navigation over a prerendered chain. ADR-0150.
 *
 * A snapshot is the chain the router rendered, serialized. Its layout and page are
 * renamed to tags nothing has defined, so they load during the entry navigation the
 * way a lazy route's module does.
 */

/** Every render of a fixture below, as `tag:value`, per test. */
const renders = /** @type {string[]} */ ([]);

class CarriedShell extends SignalElement {
  render() {
    return html`<header>chrome</header>
      <main></main>`;
  }
}
customElements.define('carried-shell', CarriedShell);

class CarriedLayout extends SignalElement {
  static properties = { record: {} };

  /** @type {string | undefined} */
  record = undefined;

  render() {
    renders.push(`${this.localName}:${this.record ?? 'none'}`);
    return html`<span class="layout">${this.record ?? 'none'}</span><x-route-outlet></x-route-outlet>`;
  }
}

/** A component the page draws with a property binding, defined before any page. */
class CarriedLabel extends SignalElement {
  static properties = { text: {} };

  /** @type {string | undefined} */
  text = undefined;

  render() {
    renders.push(`carried-label:${this.text ?? 'none'}`);
    return html`<span class="label">${this.text ?? 'none'}</span>`;
  }
}
customElements.define('carried-label', CarriedLabel);

class CarriedPage extends SignalElement {
  static properties = { record: {} };

  /** @type {string | undefined} */
  record = undefined;

  render() {
    renders.push(`${this.localName}:${this.record ?? 'none'}`);
    return html`<p class="page">${this.record ?? 'none'}</p>
      <carried-label .text=${this.record}></carried-label>`;
  }
}

customElements.define('snap-layout', class extends CarriedLayout {});
customElements.define('snap-page', class extends CarriedPage {});

/** @type {RouteDef[]} */
const snapshotRoutes = [
  {
    path: '',
    component: 'snap-layout',
    resolve: { record: () => 'site' },
    children: [
      {
        path: 'items/:id',
        component: 'snap-page',
        resolve: { record: ({ params }) => `item ${params.id ?? '?'}` },
      },
    ],
  },
];

/** Resolves only when released. */
function deferred() {
  /** @type {() => void} */
  let release = () => undefined;
  const promise = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  return { promise, release: () => release() };
}

/**
 * Wait for `count` animation frames.
 *
 * @param {number} count
 * @returns {Promise<void>}
 */
function animationFrames(count) {
  return new Promise((resolve) => {
    let left = count;
    const step = () => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/**
 * Read `read()` at every animation frame until stopped. A frame callback runs just
 * before the browser paints, so each sample is what one painted frame showed.
 *
 * @param {() => string} read
 */
function sampleFrames(read) {
  /** @type {string[]} */
  const samples = [];
  let running = true;
  const tick = () => {
    if (!running) return;
    samples.push(read());
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return {
    samples,
    stop: () => {
      running = false;
    },
  };
}

/** @typedef {{ modules: Promise<unknown>, data: Promise<unknown> }} Gates */

/** @type {Gates} */
const open = { modules: Promise.resolve(), data: Promise.resolve() };

/**
 * A lazy level whose module defines `tag` once `gates.modules` resolves, and whose
 * resolver answers `record` once `gates.data` resolves.
 *
 * @param {string} tag
 * @param {CustomElementConstructor} base
 * @param {Gates} gates
 * @param {(context: { params: Readonly<Record<string, string>> }) => string} record
 * @returns {Pick<RouteDef, 'load' | 'resolve'>}
 */
function lazyLevel(tag, base, gates, record) {
  return {
    load: async () => {
      await gates.modules;
      if (customElements.get(tag) === undefined) customElements.define(tag, class extends base {});
      return tag;
    },
    resolve: {
      record: async (context) => {
        await gates.data;
        return record(context);
      },
    },
  };
}

/** What the takeover lost since the test began. */
function losses() {
  return performance
    .getEntriesByName(TAKEOVER_MARK, 'mark')
    .map((entry) => /** @type {{ detail: { message: string } }} */ (/** @type {unknown} */ (entry)).detail.message);
}

let serial = 0;

describe('the entry navigation over a carried chain', () => {
  /** @type {RouterAttachment | null} */
  let app = null;
  let restoreUrl = '';

  /**
   * What a prerender writes for `url`, with the layout and page renamed to tags
   * nothing has defined yet.
   *
   * @param {string} url
   */
  async function snapshotAt(url) {
    const shell = mount('<carried-shell></carried-shell>');
    history.replaceState(null, '', url);
    const rendered = await attachRouter(shell, snapshotRoutes);
    await settled(shell);
    const markup = shell.outerHTML;
    rendered.stop();
    unmountAll();
    renders.length = 0;

    serial += 1;
    const tags = { layout: `entry-layout-${serial}`, page: `entry-page-${serial}` };
    return {
      markup: markup.replaceAll('snap-layout', tags.layout).replaceAll('snap-page', tags.page),
      tags,
    };
  }

  /**
   * The snapshot's routes, loaded lazily. Each module defines its tag when
   * `modules` resolves, and each resolver answers when `data` resolves.
   *
   * @param {{ layout: string, page: string }} tags
   * @param {Gates} [gates]
   * @returns {RouteDef[]}
   */
  function lazyRoutes(tags, gates = open) {
    return [
      {
        path: '',
        ...lazyLevel(tags.layout, CarriedLayout, gates, () => 'site, live'),
        children: [
          {
            path: 'items/:id',
            ...lazyLevel(tags.page, CarriedPage, gates, ({ params }) => `item ${params.id ?? '?'}, live`),
          },
        ],
      },
    ];
  }

  beforeEach(() => {
    restoreUrl = location.pathname + location.search;
    navigationError.value = null;
    renders.length = 0;
    performance.clearMarks(TAKEOVER_MARK);
  });

  afterEach(() => {
    app?.stop();
    app = null;
    history.replaceState(null, '', restoreUrl);
    unmountAll();
  });

  it('paints no frame without data while the modules load before the data', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const modules = deferred();
    const data = deferred();

    const shell = mount(markup);
    const main = present(shell.querySelector('main'));
    const layout = present(main.querySelector(`:scope > ${tags.layout}`));
    const page = present(layout.querySelector(`x-route-outlet > ${tags.page}`));
    const frames = sampleFrames(() => main.textContent ?? '');

    const attaching = attachRouter(
      shell,
      lazyRoutes(tags, { modules: modules.promise, data: data.promise }),
    );
    await animationFrames(2);

    modules.release();
    await animationFrames(2);
    assert.includes(main.textContent ?? '', 'item 7', 'the modules are in and the data is not');

    data.release();
    app = await attaching;
    await settled(shell);
    await animationFrames(2);
    frames.stop();

    for (const sample of frames.samples) {
      assert.notOk(sample.includes('none'), `a frame painted without data: ${sample}`);
    }
    assert.equal(main.firstElementChild, layout, 'the router keeps the carried layout');
    assert.equal(layout.querySelector('x-route-outlet')?.firstElementChild, page, 'and the page');
    assert.equal(page.querySelector('.page')?.textContent, 'item 7, live');
    assert.sameArray(losses(), []);
    assert.sameArray(renders, [
      `${tags.layout}:site, live`,
      `${tags.page}:item 7, live`,
      'carried-label:item 7, live',
    ]);
  });

  it('renders the entry URL even when the snapshot shows another', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const page = present(shell.querySelector(tags.page));
    history.replaceState(null, '', '/items/8');

    app = await attachRouter(shell, lazyRoutes(tags));
    await settled(shell);

    assert.equal(present(shell.querySelector(tags.page)), page);
    assert.equal(page.querySelector('.page')?.textContent, 'item 8, live');
  });

  it('replaces the carried views below a level whose element differs', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const layout = present(shell.querySelector(tags.layout));
    const page = present(shell.querySelector(tags.page));
    const other = `other-page-${serial}`;

    app = await attachRouter(shell, [
      {
        path: '',
        ...lazyLevel(tags.layout, CarriedLayout, open, () => 'site, live'),
        children: [
          { path: 'items/:id', ...lazyLevel(other, CarriedPage, open, () => 'other, live') },
        ],
      },
    ]);
    await settled(shell);

    assert.equal(present(shell.querySelector('main')).firstElementChild, layout);
    assert.notOk(page.isConnected, 'the carried page goes');
    assert.equal(losses().length, 1);
    assert.includes(losses()[0] ?? '', `showed <${tags.page}>, and the entry navigation drew <${other}>`);
    assert.equal(layout.querySelector('x-route-outlet')?.firstElementChild?.localName, other);
    assert.sameArray(renders, [
      `${tags.layout}:site, live`,
      `${other}:other, live`,
      'carried-label:other, live',
    ]);
  });

  it('removes a carried view the matched chain does not reach', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const layout = present(shell.querySelector(tags.layout));
    const page = present(shell.querySelector(tags.page));

    app = await attachRouter(shell, [
      { path: '/items/:id', ...lazyLevel(tags.layout, CarriedLayout, open, () => 'leaf, live') },
    ]);
    await settled(shell);

    assert.equal(present(shell.querySelector('main')).firstElementChild, layout);
    assert.notOk(page.isConnected);
    assert.equal(present(layout.querySelector('x-route-outlet')).childNodes.length, 0);
    assert.sameArray(renders, [`${tags.layout}:leaf, live`]);
  });

  it('leaves the snapshot on screen when the entry navigation fails', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const main = present(shell.querySelector('main'));
    const layout = present(main.querySelector(tags.layout));
    const [route] = lazyRoutes(tags);
    const failing = {
      ...present(route),
      resolve: {
        record: () => {
          throw new Error('the site read failed');
        },
      },
    };

    await assert.rejects(() => attachRouter(shell, [failing]), 'the site read failed');
    await settled(shell);

    assert.equal(main.firstElementChild, layout);
    assert.ok(isCarried(layout), 'the layout still shows its snapshot');
    assert.includes(main.textContent ?? '', 'item 7');
    assert.sameArray(renders, []);
  });

  it('hands the carried chain to a navigation that supersedes the entry', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const layout = present(shell.querySelector(tags.layout));
    const page = present(shell.querySelector(tags.page));
    const data = deferred();

    const attaching = attachRouter(
      shell,
      lazyRoutes(tags, { modules: Promise.resolve(), data: data.promise }),
    );
    await animationFrames(1);
    history.pushState(null, '', '/items/9');
    window.dispatchEvent(new PopStateEvent('popstate'));
    data.release();

    app = await attaching;
    await app.settled();
    await settled(shell);

    assert.equal(present(shell.querySelector('main')).firstElementChild, layout);
    assert.equal(layout.querySelector('x-route-outlet')?.firstElementChild, page);
    assert.equal(page.querySelector('.page')?.textContent, 'item 9, live');
    assert.sameArray(renders, [
      `${tags.layout}:site, live`,
      `${tags.page}:item 9, live`,
      'carried-label:item 9, live',
    ]);
  });

  it('expects the carried page to go when the visitor leaves for another', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const page = present(shell.querySelector(tags.page));
    const data = deferred();
    const other = `left-page-${serial}`;
    const [layout] = lazyRoutes(tags, { modules: Promise.resolve(), data: data.promise });

    const attaching = attachRouter(shell, [
      present(layout),
      { path: '/elsewhere', ...lazyLevel(other, CarriedPage, open, () => 'elsewhere') },
    ]);
    await animationFrames(1);
    history.pushState(null, '', '/elsewhere');
    window.dispatchEvent(new PopStateEvent('popstate'));
    data.release();

    app = await attaching;
    await app.settled();
    await settled(shell);

    assert.notOk(page.isConnected);
    assert.equal(present(shell.querySelector('main')).firstElementChild?.localName, other);
    assert.sameArray(losses(), []);
  });
});
