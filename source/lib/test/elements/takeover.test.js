import { html } from 'lit';
import { signal } from '@core/foundation/reactive.js';
import { SignalElement } from '@core/elements/signal-element.js';
import { MountSequence } from '@core/elements/mount.js';
import { CarriedChain, holdInput } from '@core/elements/carried.js';
import { TAKEOVER_MARK, placeView } from '@core/elements/takeover.js';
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

/** Draws a marker of its own beside a card that projects content of the template's. */
class TakeoverBox extends SignalElement {
  render() {
    return html`<x-content></x-content><takeover-card><i>inner body</i></takeover-card>`;
  }
}
customElements.define('takeover-box', TakeoverBox);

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

  it("never takes a nested host's content for its own", async () => {
    // Nobody fills the box's marker, and the card's marker holds what the box's template wrote.
    const { page, element } = await prerendered('<takeover-box></takeover-box>');

    assert.equal(element.querySelectorAll('i').length, 1);
    assert.equal(element.querySelector(':scope > x-content')?.childNodes.length, 0);
    assert.equal(element.outerHTML, page);
  });

  it('keeps a view its mount placed during the first render', async () => {
    const shell = mount('<takeover-shell></takeover-shell>');
    await settled(shell);
    placeView(present(shell.querySelector('main')), document.createElement('takeover-view'));
    await settled(shell);

    const newer = document.createElement('takeover-view');
    const tag = 'takeover-eager-shell';
    const markup = shell.outerHTML.replaceAll('takeover-shell', tag);
    unmountAll();
    const copy = mount(markup);
    customElements.define(
      tag,
      class extends TakeoverShell {
        firstUpdated(/** @type {Map<PropertyKey, unknown>} */ changed) {
          super.firstUpdated(changed);
          placeView(present(this.querySelector('main')), newer);
        }
      },
    );
    await settled(copy);

    const main = present(copy.querySelector('main'));
    assert.equal(main.children.length, 1, 'the earlier view joins no newer one');
    assert.equal(main.firstElementChild, newer);
  });

  it('takes over a view in its place, without moving it', async () => {
    const shell = mount('<takeover-shell></takeover-shell>');
    await settled(shell);
    placeView(present(shell.querySelector('main')), document.createElement('takeover-view'));
    await settled(shell);
    const copy = cloneOf(shell);
    shell.replaceWith(copy);
    const main = present(copy.querySelector('main'));
    const view = present(main.firstElementChild);

    const moves = new MutationObserver(() => undefined);
    moves.observe(main, { childList: true });
    placeView(main, view);
    assert.equal(moves.takeRecords().length, 0, 'a move would reload a frame and stop a video');
    moves.disconnect();
  });

  it('runs no onDestroy for a view that leaves before it was live', async () => {
    let destroyed = 0;
    class TakeoverMortal extends TakeoverView {
      onDestroy() {
        destroyed += 1;
      }
    }
    customElements.define('takeover-mortal', TakeoverMortal);
    const main = mount('<main></main>');
    placeView(main, document.createElement('takeover-mortal'));
    await settled(main);
    const copy = cloneOf(main);
    unmountAll();
    assert.equal(destroyed, 1, 'the live one mounted');

    document.body.append(copy);
    copy.remove();
    assert.equal(destroyed, 1, 'and the carried one never did');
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

    const tag = 'takeover-closing-shell';
    const markup = shell.outerHTML.replaceAll('takeover-shell', tag);
    unmountAll();
    const copy = mount(markup);
    holdInput();
    /** @type {HTMLElement} */ (present(copy.querySelector('.view'))).click();
    open.value = false;
    performance.clearMarks(TAKEOVER_MARK);
    customElements.define(tag, class extends TakeoverShell {});
    await settled(copy);

    assert.ok(copy.querySelector('.closed'), 'the first render follows current state');
    assert.equal(copy.querySelector('takeover-view'), null);
    assert.equal(losses().length, 2);
    assert.includes(losses()[0] ?? '', `<${tag}> drew no <main> where the document held <takeover-view>`);
    assert.includes(losses()[1] ?? '', "The visitor's click on <span> in <takeover-view>");
  });
});

/** What each takeover lost since the marks were last cleared. */
function losses() {
  return performance
    .getEntriesByName(TAKEOVER_MARK, 'mark')
    .map((entry) => /** @type {{ detail: { message: string } }} */ (/** @type {unknown} */ (entry)).detail.message);
}

describe("a visitor's input before the takeover", () => {
  /** @type {string[]} */
  let seen = [];
  let rows = ['Ada', 'Bea'];
  const hello = { title: 'Hello', note: 'First', link: '/posts/1', hint: 'Any', busy: false, boxed: false, glyph: 'M0 0' };
  let record = { ...hello };
  let serial = 0;

  /** Records an event as `<type> <name>`, with what its control holds. */
  const hear = (/** @type {Event} */ event) => {
    const control = /** @type {HTMLInputElement} */ (event.currentTarget);
    const value = control.type === 'checkbox' ? String(control.checked) : control.value;
    seen.push(`${event.type} ${[control.name, value].filter(Boolean).join(' ')}`);
  };

  /** A list with a button per row, and a form its handler answers. */
  class InputPage extends SignalElement {
    render() {
      return html`
        <ul>
          ${rows.map((row) => html`<li>
            ${row} <button @click=${() => seen.push(`open ${row}`)}>Open</button>
            <input name="count" @change=${hear} />
          </li>`)}
        </ul>
        <form @submit=${(/** @type {SubmitEvent} */ event) => this.onSubmit(event)}>
          <input name="query" @input=${(/** @type {Event} */ event) => this.onInput(event)} />
          <input type="checkbox" name="exact" />
          <button>Search</button>
        </form>
        <form action="/search"><button>Native</button></form>
        <label><input type="checkbox" name="labelled" />Label</label>
      `;
    }

    /** @param {Event} event */
    onInput(event) {
      seen.push(`typed ${/** @type {HTMLInputElement} */ (event.target).value}`);
    }

    /** @param {SubmitEvent} event */
    onSubmit(event) {
      event.preventDefault();
      const data = new FormData(/** @type {HTMLFormElement} */ (event.target));
      const values = [...data.values()].filter((value) => typeof value === 'string');
      seen.push(`search ${values.join(' ')}`);
    }
  }
  customElements.define('input-page', InputPage);

  /** One record, with every kind of control and each of its events recorded. */
  class RecordPage extends SignalElement {
    render() {
      const { title, note, link, hint, busy, boxed, glyph } = record;
      return html`
        <h1>${title}</h1>
        <p>${note}</p>
        <a href=${link}>Edit</a>
        <button name="day" @click=${hear}>Day</button>
        <button name="week" @click=${hear}>Week</button>
        <button name="icon" @click=${hear}><svg viewBox="0 0 1 1"><path d=${glyph}></path></svg></button>
        <button name="save" ?disabled=${busy} @click=${hear}>Save</button>
        <input type="radio" name="size" value="s" @click=${hear} @change=${hear} />
        <input type="radio" name="size" value="m" @click=${hear} @change=${hear} />
        <input type="checkbox" name="all" @click=${hear} @change=${hear} />
        <input type="range" name="level" @change=${hear} />
        <input type="file" name="photo" @change=${hear} />
        <textarea name="words" @input=${hear}></textarea>
        <select name="tone" @change=${hear}><option>Plain</option><option>Formal</option></select>
        <form name="find" @submit=${(/** @type {Event} */ event) => {
          event.preventDefault();
          seen.push(`submit ${/** @type {HTMLFormElement} */ (event.target).elements.length}`);
        }}>
          <input name="term" placeholder=${hint} @input=${hear} @change=${hear} @focus=${hear} />
        </form>
        <form><input name="children" @change=${hear} /><button name="elsewhere" formaction="/other">Elsewhere</button></form>
        <details><summary>More</summary></details>
        <button popovertarget="record-tip">Tip</button>
        <p id="record-tip" popover>Tip</p>
        ${boxed ? html`<section><input name="boxed" @change=${hear} /></section>` : html`<div><input name="boxed" @change=${hear} /></div>`}
        <div class="frame" @pointerdown=${hear} @click=${hear}><span>Frame</span></div>
      `;
    }
  }
  customElements.define('record-page', RecordPage);

  beforeEach(() => {
    seen = [];
    rows = ['Ada', 'Bea'];
    record = { ...hello };
    performance.clearMarks(TAKEOVER_MARK);
  });

  afterEach(() => {
    document.documentElement.lang = 'en';
    unmountAll();
  });

  /**
   * The page as a document carries it, inside a live element that counts clicks. Its tag
   * is defined by `takeOver`. `start` begins to hold input, as startup does.
   *
   * @param {typeof InputPage | typeof RecordPage} [Page]
   * @param {(page: HTMLElement) => void} [before] what the visitor did before any script ran
   */
  async function carriedPage(Page = InputPage, before = () => undefined) {
    const name = Page === InputPage ? 'input-page' : 'record-page';
    const rendered = mount(`<${name}></${name}>`);
    await settled(rendered);
    serial += 1;
    const tag = `${name}-${String(serial)}`;
    const markup = rendered.outerHTML.replaceAll(name, tag);
    unmountAll();

    const outer = mount(`<div>${markup}</div>`);
    outer.addEventListener('click', () => seen.push('outer'));
    // Reached only by a submit nobody held, which would load the page again.
    outer.addEventListener('submit', (event) => {
      if (!event.defaultPrevented) seen.push('reload');
      event.preventDefault();
    });
    const page = /** @type {HTMLElement} */ (present(outer.querySelector(tag)));
    before(page);
    holdInput();
    return {
      page,
      /** @param {string} selector */
      find: (selector) => /** @type {HTMLElement} */ (present(page.querySelector(selector))),
      takeOver: async () => {
        customElements.define(tag, class extends /** @type {typeof SignalElement} */ (Page) {});
        await settled(page);
        // The repeat waits for the same render, and starts after it.
        await new Promise((resolve) => setTimeout(resolve));
      },
      /** What the page's own handlers heard. */
      heard: () => seen.filter((entry) => entry !== 'outer'),
    };
  }

  /** @param {HTMLElement} control @param {string} value */
  function type(control, value) {
    /** @type {HTMLInputElement} */ (control).value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('repeats a click once the page is live, and everyone sees it once', async () => {
    const { find, takeOver } = await carriedPage();
    const button = find('li:nth-child(2) button');
    button.click();
    button.click();
    assert.sameArray(seen, [], 'nobody sees the click while the page is carried');

    await takeOver();
    assert.sameArray(seen, ['open Bea', 'outer']);
    assert.sameArray(losses(), []);
  });

  it('drops a click whose row now says something else', async () => {
    const { find, takeOver } = await carriedPage();
    find('li:nth-child(2) button').click();
    rows = ['Cleo', 'Ada', 'Bea'];

    await takeOver();
    assert.sameArray(seen, []);
    assert.equal(losses().length, 1);
    assert.includes(losses()[0] ?? '', "The visitor's click on <button>");
  });

  it('drops what was typed in a row that now says something else', async () => {
    const { find, takeOver, heard } = await carriedPage();
    type(find('li:nth-child(1) input'), '1');
    type(find('li:nth-child(2) input'), '2');
    rows = ['Ada', 'Cleo', 'Bea'];

    await takeOver();
    assert.sameArray(heard(), ['change count 1']);
    assert.equal(losses().length, 1);
    assert.includes(losses()[0] ?? '', "The visitor's edit on <input>");
  });

  it('gives a control what the visitor typed before it repeats the submit', async () => {
    const { find, page, takeOver } = await carriedPage();
    const field = find('input[name="query"]');
    const exact = find('input[name="exact"]');
    field.focus();
    type(field, 'jünger');
    exact.click();
    find('form:first-of-type button').click();
    assert.sameArray(seen, ['outer'], 'the checkbox answers its own click');

    seen = [];
    await takeOver();
    assert.sameArray(
      seen.filter((entry) => entry !== 'outer'),
      ['typed jünger', 'search jünger on'],
    );
    assert.equal(document.activeElement, page.querySelector('input[name="query"]'), 'and it keeps the focus');
  });

  it('leaves the browser what it answers itself', async () => {
    const { find, page, takeOver } = await carriedPage();
    /** @type {boolean[]} */
    const prevented = [];
    const stop = (/** @type {Event} */ event) => {
      prevented.push(event.defaultPrevented);
      event.preventDefault();
    };
    page.addEventListener('submit', stop);
    find('form[action] button').click();
    page.removeEventListener('submit', stop);
    assert.sameArray(prevented, [false], 'a form with an action submits');

    find('label').click();
    await takeOver();
    assert.ok(/** @type {HTMLInputElement} */ (find('input[name="labelled"]')).checked, 'a label changes its control once');
  });

  it('also leaves it a button with a formaction, a summary and a popover button', async () => {
    const { find, page } = await carriedPage(RecordPage);
    /** @type {boolean[]} */
    const prevented = [];
    page.addEventListener('submit', (event) => {
      prevented.push(event.defaultPrevented);
      event.preventDefault();
    });
    find('button[formaction]').click();
    assert.sameArray(prevented, [false]);

    find('summary').click();
    assert.ok(/** @type {HTMLDetailsElement} */ (find('details')).open);

    find('[popovertarget]').click();
    assert.ok(find('#record-tip').matches(':popover-open'));
  });

  it('repeats clicks in the order of the last one on each element', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="day"]').click();
    find('[name="week"]').click();
    find('[name="day"]').click();

    await takeOver();
    assert.sameArray(heard(), ['click week', 'click day']);
  });

  it('tells a radio group only its last choice', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[value="s"]').click();
    find('[value="m"]').click();
    find('[value="s"]').click();
    seen = [];

    await takeOver();
    assert.sameArray(heard(), ['click size s', 'change size s']);
    assert.ok(/** @type {HTMLInputElement} */ (find('[value="s"]')).checked);
  });

  it('never tells a radio button that another one was chosen', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[value="s"]').click();
    find('[name="day"]').click();
    find('[value="m"]').click();
    seen = [];

    await takeOver();
    assert.sameArray(heard(), ['click size s', 'change size s', 'click day', 'click size m', 'change size m']);
  });

  it('sends no event to a control that holds what the document gave it', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'x');
    type(find('[name="term"]'), '');
    find('[name="all"]').click();
    find('[name="all"]').click();
    seen = [];

    await takeOver();
    assert.sameArray(heard(), []);
  });

  it('clicks a checkbox, so a handler for its click hears it too', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="all"]').click();
    seen = [];

    await takeOver();
    assert.sameArray(heard(), ['click all true', 'change all true']);
  });

  it('keeps what a textarea and a select hold, changed before or after the first script', async () => {
    const late = await carriedPage(RecordPage);
    type(late.find('[name="words"]'), 'dear');
    /** @type {HTMLSelectElement} */ (late.find('[name="tone"]')).selectedIndex = 1;
    await late.takeOver();
    assert.sameArray(late.heard(), ['input words dear', 'change tone Formal']);

    unmountAll();
    seen = [];
    const early = await carriedPage(RecordPage, (page) => {
      /** @type {HTMLTextAreaElement} */ (present(page.querySelector('textarea'))).value = 'dear';
      /** @type {HTMLSelectElement} */ (present(page.querySelector('select'))).selectedIndex = 1;
    });
    await early.takeOver();
    assert.sameArray(early.heard(), ['input words dear', 'change tone Formal']);
  });

  it('drops what was typed in a field the live page draws inside another element', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="boxed"]'), 'x');
    record.boxed = true;
    await takeOver();
    assert.sameArray(heard(), []);
    assert.includes(losses()[0] ?? '', 'the live page draws something else there');
  });

  it('finds a field in a form whose own members its names hide', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="children"]'), '2');
    await takeOver();
    assert.sameArray(heard(), ['change children 2']);
  });

  it('gives each submit the values it was sent with', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'a');
    find('[name="day"]').click();
    type(find('[name="term"]'), 'ab');
    assert.sameArray(seen, []);

    await takeOver();
    assert.sameArray(heard(), ['input term a', 'change term a', 'click day', 'input term ab', 'change term ab']);
  });

  it('holds a submit by Enter in a form without a submit button', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'ada');
    // What a browser does for Enter when the form has no button to click.
    const form = /** @type {HTMLFormElement} */ (find('form[name="find"]'));
    form.requestSubmit();
    form.requestSubmit();
    assert.sameArray(seen, [], 'the page is not loaded again');

    // A form's own markup follows its state, so it tells no form from another.
    record.hint = 'Any name';

    await takeOver();
    assert.sameArray(heard(), ['input term ada', 'change term ada', 'submit 1']);
  });

  it('lets a button stand for the icon in it', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('path').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    find('[name="icon"]').click();
    await takeOver();
    assert.sameArray(heard(), ['click icon'], 'both clicks were on the button');
  });

  it('drops a click on a button that shows another icon now', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="icon"]').click();
    record.glyph = 'M1 1 L trash';

    await takeOver();
    assert.sameArray(heard(), []);
    assert.equal(losses().length, 1);
  });

  it('repeats the press before a pointer click, and the keys held with it', async () => {
    const { page, find, takeOver } = await carriedPage(RecordPage);
    /** @type {string[]} */
    const events = [];
    for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      page.addEventListener(name, (event) => {
        const { shiftKey, clientX } = /** @type {MouseEvent} */ (event);
        events.push(`${name} ${String(shiftKey)} ${String(clientX)}`);
      });
    }
    find('.frame span').dispatchEvent(
      new PointerEvent('click', { bubbles: true, cancelable: true, shiftKey: true, clientX: 7, detail: 1 }),
    );
    await takeOver();
    assert.sameArray(events, [
      'pointerdown true 7',
      'mousedown true 7',
      'pointerup true 7',
      'mouseup true 7',
      'click true 7',
    ]);

    // A click by the keyboard has no press before it.
    events.length = 0;
    unmountAll();
    const next = await carriedPage(RecordPage);
    next.page.addEventListener('pointerdown', () => events.push('pointerdown'));
    next.find('[name="day"]').click();
    await next.takeOver();
    assert.sameArray(events, []);
  });

  it('gives a disabled control nothing, and says so', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="save"]').click();
    record.busy = true;

    await takeOver();
    assert.sameArray(heard(), []);
    assert.equal(losses().length, 1);
  });

  it('repeats a click on the page the one before it drew', async () => {
    const { find, page, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="day"]').click();
    find('[name="save"]').click();
    page.addEventListener('click', () => {
      record.busy = true;
      /** @type {RecordPage} */ (page).requestUpdate();
    });

    await takeOver();
    assert.sameArray(heard(), ['click day'], 'the first click disabled the second button');
    assert.equal(losses().length, 1);
  });

  it('leaves a file input alone, and still repeats the rest', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    const files = new DataTransfer();
    files.items.add(new File(['x'], 'photo.png'));
    /** @type {HTMLInputElement} */ (find('[name="photo"]')).files = files.files;
    type(find('[name="words"]'), 'dear');

    await takeOver();
    assert.sameArray(heard(), ['input words dear']);
  });

  it('drops a click on a page that says something else, and keeps what was typed', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'ada');
    find('[name="day"]').click();
    record.note = 'Edited since';

    await takeOver();
    assert.sameArray(heard(), ['input term ada', 'change term ada']);
    assert.sameArray(losses(), [
      `The visitor's click on <button> in <record-page-${String(serial)}> was not repeated, because the live page ` +
        `doesn't say what the document said.`,
    ]);
  });

  it('drops a click on a page whose links lead to another record', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    find('[name="day"]').click();
    record.link = '/posts/2';

    await takeOver();
    assert.sameArray(heard(), []);
    assert.equal(losses().length, 1);
  });

  it('drops what was typed too when the page has another title', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'ada');
    find('[name="day"]').click();
    record.title = 'World';

    await takeOver();
    assert.sameArray(heard(), []);
    assert.equal(losses().length, 2);
    assert.includes(losses()[0] ?? '', "The visitor's edit on <input>");
    assert.notOk(losses().join().includes('ada'), 'a mark never repeats what was typed');
  });

  it('keeps what was typed on a page that is live in another language', async () => {
    const { find, takeOver, heard } = await carriedPage(RecordPage);
    type(find('[name="term"]'), 'ada');
    record.title = 'Ciao';
    document.documentElement.lang = 'it';

    await takeOver();
    assert.sameArray(heard(), ['input term ada', 'change term ada']);
  });

  it('gives an unchanged control its focus back, unless something else took it', async () => {
    const first = await carriedPage(RecordPage);
    first.find('[name="term"]').focus();
    await first.takeOver();
    assert.equal(document.activeElement, first.find('[name="term"]'));
    assert.sameArray(first.heard(), ['focus term']);

    unmountAll();
    const second = await carriedPage(RecordPage);
    second.find('[name="term"]').focus();
    const elsewhere = document.createElement('button');
    second.page.before(elsewhere);
    const taking = second.takeOver();
    elsewhere.focus();
    await taking;
    assert.equal(document.activeElement, elsewhere);
  });

  it('repeats nothing in a copy of a live host', async () => {
    const live = mount('<record-page></record-page>');
    await settled(live);
    holdInput();
    /** @type {HTMLTextAreaElement} */ (present(live.querySelector('textarea'))).value = 'mine';
    live.after(live.cloneNode(true));
    await new Promise((resolve) => setTimeout(resolve));
    assert.sameArray(seen, []);
  });
});

describe("a carried chain and the visitor's input", () => {
  const SHOWN = 'https://site.test/posts/1';

  /** @type {string[]} */
  let seen = [];
  let serial = 0;

  /** What the first button's click does, beyond being heard. */
  let onFirst = () => {};

  /** A routed page that says the same on every URL, so only the URL tells its records apart. */
  class ChainPage extends SignalElement {
    render() {
      return html`
        <button @click=${() => {
          seen.push('first');
          onFirst();
        }}>First</button>
        <button @click=${() => seen.push('delete')}>Delete</button>
        <input @change=${(/** @type {Event} */ event) => seen.push(/** @type {HTMLInputElement} */ (event.target).value)} />
      `;
    }
  }
  customElements.define('chain-page', ChainPage);

  beforeEach(() => {
    seen = [];
    onFirst = () => {};
    performance.clearMarks(TAKEOVER_MARK);
  });

  afterEach(unmountAll);

  /** A carried view in the router's outlet, and the chain that read it. */
  async function carriedChain() {
    const rendered = mount('<main></main>');
    placeView(rendered, document.createElement('chain-page'));
    await settled(rendered);
    serial += 1;
    const tag = `chain-page-${String(serial)}`;
    const markup = rendered.outerHTML.replaceAll('chain-page', tag);
    unmountAll();

    const outlet = mount(markup);
    const view = /** @type {HTMLElement} */ (present(outlet.querySelector(tag)));
    holdInput();
    const chain = new CarriedChain(outlet, 'x-route-outlet', SHOWN);
    const [first, remove] = view.querySelectorAll('button');
    return {
      chain,
      view,
      tag,
      first: present(first),
      remove: present(remove),
      field: present(view.querySelector('input')),
      /** Do what the router does to commit a chain of this view at `href`. */
      commit: async (href = SHOWN) => {
        customElements.define(tag, class extends ChainPage {});
        const [kept] = chain.claim([tag], href);
        assert.equal(kept, view, 'the view is kept whatever its input comes to');
        chain.drop([view]);
        assert.ok(view.isConnected);
        placeView(outlet, view);
        await settled(view);
        await new Promise((resolve) => setTimeout(resolve));
      },
    };
  }

  /** @type {ReadonlyArray<[string, string, boolean]>} */
  const destinations = [
    ['another path', 'https://site.test/posts/2', false],
    ['another query', 'https://site.test/posts/1?page=2', false],
    ['a fragment of the page', 'https://site.test/posts/1#comments', true],
    ['the page with a trailing slash', 'https://site.test/posts/1/', true],
    ['the page itself', SHOWN, true],
  ];
  for (const [what, href, repeats] of destinations) {
    it(`${repeats ? 'repeats' : 'drops'} the input of a visitor who asked for ${what}`, async () => {
      const { chain, remove, field, commit } = await carriedChain();
      remove.click();
      field.value = 'typed';
      chain.leave(href);
      await commit(href);

      assert.sameArray(seen, repeats ? ['delete', 'typed'] : []);
      assert.equal(losses().length, repeats ? 0 : 2, 'a drop is never silent');
    });

    it(`${repeats ? 'repeats' : 'drops'} the input when the entry ends on ${what}`, async () => {
      const { remove, commit } = await carriedChain();
      remove.click();
      await commit(href);

      assert.sameArray(seen, repeats ? ['delete'] : []);
      assert.equal(losses().length, repeats ? 0 : 1);
    });
  }

  it('drops the input of a visitor who left and came back', async () => {
    const { chain, remove, commit } = await carriedChain();
    remove.click();
    chain.leave('https://site.test/posts/2');
    chain.leave(SHOWN);
    await commit();
    assert.sameArray(seen, []);
    assert.equal(losses().length, 1);
  });

  it('drops a click that comes after the visitor asked for another page', async () => {
    const { chain, remove, commit } = await carriedChain();
    chain.leave('https://site.test/posts/2');
    remove.click();
    await commit('https://site.test/posts/2');
    assert.sameArray(seen, []);
    assert.equal(losses().length, 1);
  });

  it('stops repeating when a repeated click leaves the page', async () => {
    const { chain, first, remove, commit } = await carriedChain();
    onFirst = () => {
      chain.leave('https://site.test/posts/2');
    };
    first.click();
    remove.click();
    await commit();
    assert.sameArray(seen, ['first']);
    assert.equal(losses().length, 1);
  });

  it('stops repeating in a view a repeated click removes', async () => {
    const { view, first, remove, commit } = await carriedChain();
    onFirst = () => {
      view.remove();
    };
    first.click();
    remove.click();
    await commit();
    assert.sameArray(seen, ['first']);
    assert.equal(losses().length, 1);
  });

  it('says what was lost in a view that leaves the page', async () => {
    const { chain, view, tag, remove } = await carriedChain();
    remove.click();
    chain.drop([null]);
    chain.drop([null]);
    assert.notOk(view.isConnected);
    assert.sameArray(losses(), [
      `The visitor's click on <button> in <${tag}> was not repeated, because the page now shows something else.`,
      `The document showed <${tag}>, and the entry navigation drew nothing in its place. The routes ` +
        `answered this visit differently than the render the document holds.`,
    ], 'each loss once');
  });

  it('says what was lost in a view another mount replaces', async () => {
    const { view, remove } = await carriedChain();
    remove.click();
    placeView(present(view.parentElement), document.createElement('chain-page'));
    assert.equal(losses().length, 1);
    assert.includes(losses()[0] ?? '', "The visitor's click on <button>");
  });
});

describe('a shell around a carried view', () => {
  /** @type {string[]} */
  let seen = [];
  let visitor = 'Sign in';

  class FramedShell extends SignalElement {
    render() {
      return html`<div>${visitor}</div>
        <div><h1>${visitor}</h1><main></main></div>
        <button @click=${() => seen.push('menu')}>Menu</button>`;
    }
  }
  customElements.define('framed-shell', FramedShell);

  class FramedPage extends SignalElement {
    render() {
      return html`<framed-part></framed-part>`;
    }
  }
  customElements.define('framed-page', FramedPage);

  /** A component of the page, which its render draws again. */
  class FramedPart extends SignalElement {
    render() {
      return html`<button @click=${() => seen.push('part')}>Part</button><input name="part" />`;
    }
  }
  customElements.define('framed-part', FramedPart);

  beforeEach(() => {
    seen = [];
    visitor = 'Sign in';
    performance.clearMarks(TAKEOVER_MARK);
  });

  afterEach(unmountAll);

  it('repeats its own input at once, and leaves the view its own', async () => {
    const shell = mount('<framed-shell></framed-shell>');
    await settled(shell);
    placeView(present(shell.querySelector('main')), document.createElement('framed-page'));
    await settled(shell);
    const markup = shell.outerHTML.replaceAll('framed-shell', 'framed-late-shell');
    unmountAll();

    const page = mount(markup);
    holdInput();
    page.addEventListener('pointerdown', () => seen.push('press'));
    /** @type {HTMLElement} */ (present(page.querySelector('framed-late-shell > button'))).click();
    present(page.querySelector('framed-part button')).dispatchEvent(
      new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
    );
    const field = /** @type {HTMLInputElement} */ (present(page.querySelector('[name="part"]')));
    field.focus();

    // The document was rendered for a visitor nobody knew.
    visitor = 'Ada';
    customElements.define('framed-late-shell', class extends FramedShell {});
    await settled(page);
    await new Promise((resolve) => setTimeout(resolve));
    assert.sameArray(seen, ['menu'], "the shell is live, and the page isn't");
    assert.equal(document.activeElement, field, 'moving the view keeps the focus in it');

    const main = present(page.querySelector('main'));
    placeView(main, present(main.firstElementChild));
    await settled(page);
    await new Promise((resolve) => setTimeout(resolve));
    assert.sameArray(seen, ['menu', 'press', 'part']);
    assert.equal(document.activeElement, page.querySelector('[name="part"]'));
    assert.sameArray(losses(), []);
  });
});
