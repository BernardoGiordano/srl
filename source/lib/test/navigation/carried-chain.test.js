import { html } from 'lit';
import { SignalElement } from '@core/elements/signal-element.js';
import { attachRouter, navigationError } from '@core/navigation/router.js';
import { holdInput } from '@core/elements/carried.js';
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
    return html`<span class="layout">${this.record ?? 'none'}</span>
      <button @click=${() => deleted.push(String(this.record))}>Delete all</button>
      <x-route-outlet></x-route-outlet>`;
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

/** The records a visitor deleted, per test. */
const deleted = /** @type {string[]} */ ([]);

class CarriedPage extends SignalElement {
  static properties = { record: {} };

  /** @type {string | undefined} */
  record = undefined;

  render() {
    renders.push(`${this.localName}:${this.record ?? 'none'}`);
    return html`<p class="page">${this.record ?? 'none'}</p>
      <carried-label .text=${this.record}></carried-label>
      <a href="/items/9">Next</a>
      <button @click=${() => deleted.push(String(this.record))}>Delete</button>
      <input name="note" />`;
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
   * `modules` resolves, and each resolver answers when `data` resolves, with what the
   * snapshot shows and `since` after it.
   *
   * @param {{ layout: string, page: string }} tags
   * @param {Gates} [gates]
   * @param {string} [since]
   * @returns {RouteDef[]}
   */
  function lazyRoutes(tags, gates = open, since = ', live') {
    return [
      {
        path: '',
        ...lazyLevel(tags.layout, CarriedLayout, gates, () => `site${since}`),
        children: [
          {
            path: 'items/:id',
            ...lazyLevel(tags.page, CarriedPage, gates, ({ params }) => `item ${params.id ?? '?'}${since}`),
          },
        ],
      },
    ];
  }

  beforeEach(() => {
    restoreUrl = location.pathname + location.search;
    navigationError.value = null;
    renders.length = 0;
    deleted.length = 0;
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

  it('skips a level that renders nothing when it pairs views', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const page = present(shell.querySelector(tags.page));
    const [layout] = lazyRoutes(tags);

    app = await attachRouter(shell, [
      { ...present(layout), children: [{ path: 'items', children: [{ ...present(layout?.children?.[0]), path: ':id' }] }] },
    ]);
    await settled(shell);

    assert.equal(shell.querySelector(tags.page), page, 'the page is kept, though its level is the third');
    assert.sameArray(losses(), []);
  });

  it('keeps no view for a route that mounts its own element', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const layout = present(shell.querySelector(tags.layout));
    const page = present(shell.querySelector(tags.page));
    const [route] = lazyRoutes(tags);
    const own = document.createElement('div');

    // The child names the carried layout's element, so pairing past its parent would hand
    // the child a view that sits outside its outlet.
    app = await attachRouter(shell, [
      {
        path: '',
        mount: () => {
          own.append(document.createElement('x-route-outlet'));
          return own;
        },
        children: [{ ...present(route), path: 'items/:id', children: undefined }],
      },
    ]);
    await settled(shell);

    assert.equal(present(shell.querySelector('main')).firstElementChild, own);
    assert.notOk(layout.isConnected);
    assert.notOk(page.isConnected);
    assert.equal(own.querySelector('x-route-outlet')?.firstElementChild?.localName, tags.layout);
  });

  it('keeps no view below a level whose element differs', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    const page = present(shell.querySelector(tags.page));
    const other = `other-layout-${serial}`;
    const [layout] = lazyRoutes(tags);

    app = await attachRouter(shell, [
      { ...present(layout), ...lazyLevel(other, CarriedLayout, open, () => 'other, live') },
    ]);
    await settled(shell);

    assert.notOk(page.isConnected, 'it sat in the old outlet');
    assert.equal(shell.querySelector(`${other} ${tags.page} .page`)?.textContent, 'item 7, live');
  });

  it('runs no unmount on a carried view its navigation never placed', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    /** @type {string[]} */
    const unmounted = [];
    const [layout] = lazyRoutes(tags);
    const failing = {
      ...present(layout),
      unmount: (/** @type {HTMLElement} */ element) => {
        unmounted.push(element.localName);
      },
      children: [
        {
          path: 'items/:id',
          mount: () => {
            throw new Error('the item failed to mount');
          },
        },
      ],
    };

    await assert.rejects(() => attachRouter(shell, [failing]), 'the item failed to mount');
    assert.sameArray(unmounted, [], 'the view never mounted');
    assert.ok(isCarried(present(shell.querySelector(tags.layout))));
  });

  it('removes the carried chain on a URL no route matches', async () => {
    const { markup, tags } = await snapshotAt('/items/7');
    const shell = mount(markup);
    holdInput();
    for (const button of shell.querySelectorAll('button')) button.click();
    history.replaceState(null, '', '/nowhere');

    app = await attachRouter(shell, lazyRoutes(tags));
    await settled(shell);

    assert.equal(present(shell.querySelector('main')).childElementCount, 0);
    assert.equal(losses().length, 3, 'a click in each view, and the chain');
    assert.includes(losses()[2] ?? '', `showed <${tags.layout}>, and the entry navigation drew nothing`);
  });

  /**
   * A carried page whose entry waits for its data, with a click on Delete and a typed
   * note held in it. `live` lets it finish, and answers the record and the note it shows.
   *
   * @param {(routes: RouteDef[]) => RouteDef[]} [change] the routes this visit has
   */
  async function visited(change = (routes) => routes) {
    const { markup, tags } = await snapshotAt('/items/7');
    const data = deferred();
    const shell = mount(markup);
    holdInput();
    const attaching = attachRouter(
      shell,
      change(lazyRoutes(tags, { modules: Promise.resolve(), data: data.promise }, '')),
    );
    await animationFrames(1);
    const page = present(shell.querySelector(tags.page));
    present(page.querySelector('button')).click();
    /** @type {HTMLInputElement} */ (present(page.querySelector('input'))).value = 'for 7';
    return {
      page,
      layout: present(shell.querySelector(tags.layout)),
      live: async () => {
        data.release();
        app = await attaching;
        await app.settled();
        await settled(shell);
        await animationFrames(1);
        const note = /** @type {HTMLInputElement} */ (present(page.querySelector('input')));
        return [page.querySelector('.page')?.textContent, note.value];
      },
    };
  }

  /** @param {string} url */
  function pop(url) {
    history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  it('repeats held input once on the record it was given to', async () => {
    const { live } = await visited();
    assert.sameArray(await live(), ['item 7', 'for 7']);
    assert.sameArray(deleted, ['item 7']);
    assert.sameArray(losses(), []);
  });

  it('compares each view with its own render, without the views inside it', async () => {
    /** @param {'layout' | 'page'} changed */
    const routesWith = (changed) => (/** @type {RouteDef[]} */ [layout]) => {
      const child = present(layout?.children?.[0]);
      const edited = { resolve: { record: () => 'edited' } };
      return [
        {
          ...present(layout),
          ...(changed === 'layout' ? edited : {}),
          children: [{ ...child, ...(changed === 'page' ? edited : {}) }],
        },
      ];
    };
    const first = await visited(routesWith('page'));
    present(first.layout.querySelector('button')).click();
    await first.live();
    assert.sameArray(deleted, ['site'], "the page's click is dropped, and the layout's isn't");

    app?.stop();
    unmountAll();
    deleted.length = 0;
    const second = await visited(routesWith('layout'));
    present(second.layout.querySelector('button')).click();
    await second.live();
    assert.sameArray(deleted, ['item 7']);
  });

  it('never repeats held input on the record a link leads to', async () => {
    const { page, live } = await visited();
    present(page.querySelector('a')).click();
    assert.sameArray(await live(), ['item 9', '']);
    assert.sameArray(deleted, []);
    assert.equal(losses().length, 2);
  });

  it('never repeats held input on the record back or forward leads to', async () => {
    const { live } = await visited();
    pop('/items/9');
    assert.sameArray(await live(), ['item 9', '']);
    assert.sameArray(deleted, []);
    assert.equal(losses().length, 2);
  });

  it('never repeats held input on the record a guard sends the entry to', async () => {
    const { live } = await visited(([layout]) => [
      {
        ...present(layout),
        children: [
          {
            ...present(layout?.children?.[0]),
            canActivate: ({ params }) => params.id === '9' || '/items/9',
          },
        ],
      },
    ]);
    assert.sameArray(await live(), ['item 9', '']);
    assert.sameArray(deleted, []);
    assert.equal(losses().length, 2);
  });

  it('repeats held input when another navigation ends on the same record', async () => {
    const { live } = await visited();
    pop('/items/7#comments');
    assert.sameArray(await live(), ['item 7', 'for 7']);
    assert.sameArray(deleted, ['item 7']);
  });
});
