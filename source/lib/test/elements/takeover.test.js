import { html } from 'lit';
import { signal } from '@core/foundation/reactive.js';
import { SignalElement } from '@core/elements/signal-element.js';
import { MountSequence } from '@core/elements/mount.js';
import { assert, mount, present, settled, unmountAll } from '../harness.js';

/**
 * A host that upgrades over its own earlier render, as every host of a prerendered
 * page does. ADR-0143.
 *
 * `mount(element.outerHTML)` is the prerender in small, because the parser builds
 * fresh instances that already hold a render. A clone does the same and keeps node
 * identity observable.
 */

class TakeoverCard extends SignalElement {
  render() {
    return html`
      <section>
        <header><x-content name="header"></x-content></header>
        <div class="body"><x-content></x-content></div>
      </section>
    `;
  }
}
customElements.define('takeover-card', TakeoverCard);

/** Draws no marker, so nothing in its render is authored. */
class TakeoverBadge extends SignalElement {
  render() {
    return html`<span class="badge">badge</span>`;
  }
}
customElements.define('takeover-badge', TakeoverBadge);

/** Draws a marker that nobody fills. */
class TakeoverFrame extends SignalElement {
  render() {
    return html`<span class="frame"><x-content></x-content></span>`;
  }
}
customElements.define('takeover-frame', TakeoverFrame);

/** Projects its own content and draws a card with content of its template's. */
class TakeoverPanel extends SignalElement {
  render() {
    return html`
      <div class="panel">
        <x-content name="aside"></x-content>
        <takeover-card><b slot="header">Inner</b><i>inner body</i></takeover-card>
      </div>
    `;
  }
}
customElements.define('takeover-panel', TakeoverPanel);

const open = signal(true);

/** Draws a mount point, like a shell's `<main>`, while `open` holds. */
class TakeoverShell extends SignalElement {
  render() {
    return html`<header class="chrome">chrome</header>
      ${open.value ? html`<main></main>` : html`<p class="closed"></p>`}`;
  }
}
customElements.define('takeover-shell', TakeoverShell);

class TakeoverView extends SignalElement {
  render() {
    return html`<span class="view">view</span>`;
  }
}
customElements.define('takeover-view', TakeoverView);

/**
 * Render `markup`, then mount what a prerender would have written for it.
 *
 * @param {string} markup
 * @returns {Promise<{ page: string, element: HTMLElement }>}
 */
async function prerendered(markup) {
  const rendered = mount(markup);
  await settled(rendered);
  const page = rendered.outerHTML;
  unmountAll();

  const element = mount(page);
  await settled(element);
  return { page, element };
}

/**
 * A deep clone, which upgrades over the same render once connected.
 *
 * @template {HTMLElement} T
 * @param {T} element
 * @returns {T}
 */
function cloneOf(element) {
  return /** @type {T} */ (element.cloneNode(true));
}

describe('a host over its own earlier render', () => {
  afterEach(() => {
    open.value = true;
    unmountAll();
  });

  it('renders once and writes the same markup', async () => {
    const { page, element } = await prerendered(`
      <takeover-card><h2 slot="header">Title</h2><p>Body</p></takeover-card>
    `);

    assert.equal(element.querySelectorAll('section').length, 1, 'no render inside a render');
    assert.equal(element.querySelector('header h2')?.textContent, 'Title');
    assert.equal(element.querySelector('.body p')?.textContent, 'Body');
    assert.equal(element.outerHTML, page);
  });

  it('keeps the authored nodes themselves', async () => {
    const element = mount('<takeover-card><h2 slot="header">Title</h2><p>Body</p></takeover-card>');
    await settled(element);

    const copy = cloneOf(element);
    const title = present(copy.querySelector('header h2'));
    const body = present(copy.querySelector('.body p'));
    element.replaceWith(copy);
    await settled(copy);

    assert.equal(copy.querySelector('header h2'), title, 'authored nodes move, never re-created');
    assert.equal(copy.querySelector('.body p'), body);
    assert.equal(copy.querySelectorAll('section').length, 1);
  });

  it('replaces a render that draws no marker', async () => {
    const { page, element } = await prerendered('<takeover-badge></takeover-badge>');

    assert.equal(element.querySelectorAll('.badge').length, 1);
    assert.equal(element.outerHTML, page);
  });

  it('does not project its earlier render into an empty marker', async () => {
    const { page, element } = await prerendered('<takeover-frame></takeover-frame>');

    // Read as authored content, the old span would land in the new span's marker.
    assert.equal(element.querySelectorAll('.frame').length, 1);
    assert.equal(element.outerHTML, page);
  });

  it('drops whitespace the earlier render left between its elements', async () => {
    const { element } = await prerendered('<takeover-card>\n  \n</takeover-card>');

    const marker = present(element.querySelector('.body > x-content'));
    assert.equal(marker.childNodes.length, 0, 'whitespace must not count as content');
  });

  it('keeps nested hosts to their own content', async () => {
    const { page, element } = await prerendered(`
      <takeover-panel><em slot="aside">Aside</em></takeover-panel>
    `);

    const card = present(element.querySelector('takeover-card'));
    assert.equal(element.querySelectorAll('.panel').length, 1);
    assert.equal(element.querySelectorAll('takeover-card').length, 1);
    assert.equal(card.querySelectorAll('section').length, 1);
    assert.equal(element.querySelector('.panel > x-content[name="aside"] em')?.textContent, 'Aside');
    assert.equal(card.querySelector('header b')?.textContent, 'Inner');
    assert.equal(card.querySelector('.body i')?.textContent, 'inner body');
    assert.equal(element.outerHTML, page);
  });

  it('holds a nested host until the host whose render carries it takes over', async () => {
    const rendered = mount('<takeover-panel><em slot="aside">Aside</em></takeover-panel>');
    await settled(rendered);

    // A second name for the same class, defined only after the page is parsed. The
    // nested card upgrades first, inside a panel that is still a plain element.
    const late = 'takeover-late-panel';
    const page = rendered.outerHTML.replaceAll('takeover-panel', late);
    unmountAll();

    const element = mount(page);
    const carried = present(element.querySelector('takeover-card'));
    await settled(carried);
    assert.ok(carried instanceof TakeoverCard);
    assert.equal(element.outerHTML, page, 'the card waits for the panel');

    customElements.define(late, class extends TakeoverPanel {});
    await settled(element);

    assert.notOk(carried.isConnected, "the panel's render replaces the card it carried");

    assert.equal(element.querySelectorAll('.panel').length, 1);
    assert.equal(element.querySelectorAll('takeover-card').length, 1);
    assert.equal(element.querySelectorAll('section').length, 1);
    assert.equal(element.querySelector('.panel > x-content[name="aside"] em')?.textContent, 'Aside');
    assert.equal(element.outerHTML, page);
  });

  it('keeps a mounted view on screen until its mount places again', async () => {
    const shell = mount('<takeover-shell></takeover-shell>');
    await settled(shell);

    const sequence = new MountSequence();
    const request = { where: 'test', tag: 'takeover-view' };
    const outlet = present(shell.querySelector('main'));
    await sequence.begin().place(outlet, document.createElement('takeover-view'), request);
    await settled(shell);

    const copy = cloneOf(shell);
    const view = present(copy.querySelector('main > takeover-view'));
    shell.replaceWith(copy);

    // The takeover finishes on connect, so nothing can paint an empty outlet.
    const main = present(copy.querySelector('main'));
    assert.equal(copy.querySelectorAll('main').length, 1);
    assert.equal(copy.querySelectorAll('.chrome').length, 1);
    assert.equal(main.firstElementChild, view, 'the earlier view stays until the mount places');
    assert.ok(main.hasAttribute('data-mounts-view'), 'a second snapshot still knows the mount point');
    await settled(copy);
    assert.equal(view.querySelectorAll('.view').length, 1, 'the view waits for its mount');

    const next = document.createElement('takeover-view');
    await sequence.begin().place(main, next, request);

    assert.equal(main.children.length, 1);
    assert.equal(main.firstElementChild, next, 'the mount replaces it like any view');
  });

  it('lets a carried view take over when its mount places it again', async () => {
    const shell = mount('<takeover-shell></takeover-shell>');
    await settled(shell);
    const sequence = new MountSequence();
    const request = { where: 'test', tag: 'takeover-view' };
    await sequence
      .begin()
      .place(present(shell.querySelector('main')), document.createElement('takeover-view'), request);
    await settled(shell);

    const copy = cloneOf(shell);
    const view = present(copy.querySelector('main > takeover-view'));
    shell.replaceWith(copy);
    const main = present(copy.querySelector('main'));

    await sequence.begin().place(main, /** @type {HTMLElement} */ (view), request);
    await settled(copy);

    assert.equal(main.firstElementChild, view, 'placing the view it holds keeps it');
    assert.equal(view.querySelectorAll('.view').length, 1, 'and it takes over once');
    assert.ok(view.isConnected);
  });

  it('drops a mounted view whose mount point the first render does not draw', async () => {
    const shell = mount('<takeover-shell></takeover-shell>');
    await settled(shell);
    const outlet = present(shell.querySelector('main'));
    await new MountSequence()
      .begin()
      .place(outlet, document.createElement('takeover-view'), { where: 'test' });
    await settled(shell);

    const copy = cloneOf(shell);
    open.value = false;
    shell.replaceWith(copy);
    await settled(copy);

    assert.ok(copy.querySelector('.closed'), 'the first render follows current state');
    assert.equal(copy.querySelector('takeover-view'), null);
  });
});
