import { nothing, render } from 'lit';
import { signal } from '@core/foundation/reactive.js';
import {
  bypassSecurityTrustHtml,
  bypassSecurityTrustResourceUrl,
  bypassSecurityTrustStyle,
  bypassSecurityTrustUrl,
} from '@core/template/security.js';
import {
  compileTemplate,
  loadTemplate,
  prefetchTemplates,
  seedTemplates,
} from '@core/template/template.js';
import { assert, present } from '../harness.js';

/**
 * The template compiler, tested through its output rather than its internals:
 * compile a string, render it into a real container, assert on the DOM.
 *
 * The identity test is the important one. lit-html caches a parsed template
 * against the strings array it was tagged with, so a compiler that rebuilt that
 * array per render would still produce correct HTML while quietly throwing away
 * and recreating every element. Asserting that a node survives a re-render is the
 * only thing that proves the fast path is actually taken.
 */

/** @type {HTMLElement} */
let host;

/**
 * @param {string} source
 * @param {object} model
 * @returns {HTMLElement}
 */
function paint(source, model) {
  const compiled = compileTemplate(source, 'test');
  render(compiled(model), host);
  return host;
}

describe('template compiler', () => {
  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    // `render()` owns a standalone Lit root here, so explicitly clearing it is
    // what notifies async binding directives to release their signal effects.
    // SignalElement does the equivalent automatically on disconnect.
    render(nothing, host);
    host.remove();
  });

  it('interpolates text', () => {
    paint('<p>Hello {{ name }}</p>', { name: 'Ada' });
    assert.equal(present(host.querySelector('p')).textContent, 'Hello Ada');
  });

  it('unwraps signals without .value', () => {
    const name = signal('Ada');
    const model = { name };
    const compiled = compileTemplate('<p>{{ name }}</p>', 'test');

    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'Ada');

    name.value = 'Grace';
    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'Grace');
  });

  it('patches in place across renders instead of rebuilding', () => {
    const compiled = compileTemplate('<p>{{ n }}</p>', 'test');
    render(compiled({ n: 1 }), host);
    const first = present(host.querySelector('p'));

    render(compiled({ n: 2 }), host);
    assert.equal(host.querySelector('p'), first, 'lit reused the element');
    assert.equal(first.textContent, '2');
  });

  it('evaluates only bindings whose signal dependencies changed', async () => {
    const first = signal('first');
    const second = signal('second');
    let firstEvaluations = 0;
    let secondEvaluations = 0;
    const model = {
      readFirst() {
        firstEvaluations += 1;
        return first.value;
      },
      readSecond() {
        secondEvaluations += 1;
        return second.value;
      },
    };
    const compiled = compileTemplate(
      '<p class="first">{{ readFirst() }}</p><p class="second">{{ readSecond() }}</p>',
      'test',
    );

    render(compiled(model), host);
    assert.equal(firstEvaluations, 1);
    assert.equal(secondEvaluations, 1);

    first.value = 'changed';
    await Promise.resolve();

    assert.equal(present(host.querySelector('.first')).textContent, 'changed');
    assert.equal(present(host.querySelector('.second')).textContent, 'second');
    assert.equal(firstEvaluations, 2);
    assert.equal(secondEvaluations, 1, 'an unrelated binding must not be reevaluated');
  });

  it('tracks and disposes the active structural branch independently', async () => {
    const showLeft = signal(false);
    const left = signal('left');
    const right = signal('right');
    let leftEvaluations = 0;
    let rightEvaluations = 0;
    const model = {
      showLeft,
      readLeft() {
        leftEvaluations += 1;
        return left.value;
      },
      readRight() {
        rightEvaluations += 1;
        return right.value;
      },
    };
    const compiled = compileTemplate(
      '<p *if="showLeft" class="left">{{ readLeft() }}</p>' +
        '<p *else class="right">{{ readRight() }}</p>',
      'test',
    );

    render(compiled(model), host);
    assert.equal(leftEvaluations, 0);
    assert.equal(rightEvaluations, 1);

    left.value = 'inactive';
    await Promise.resolve();
    assert.equal(leftEvaluations, 0, 'an inactive branch has no live binding effect');

    showLeft.value = true;
    await Promise.resolve();
    assert.equal(present(host.querySelector('.left')).textContent, 'inactive');
    assert.equal(leftEvaluations, 1);

    right.value = 'detached';
    await Promise.resolve();
    assert.equal(rightEvaluations, 1, 'the removed branch released its binding effect');

    left.value = 'active';
    await Promise.resolve();
    assert.equal(present(host.querySelector('.left')).textContent, 'active');
    assert.equal(leftEvaluations, 2);
  });

  it('binds attributes and mixes static text with interpolation', () => {
    paint('<a [href]="\'/users/\' + id" class="base {{ tone }}">go</a>', { id: '7', tone: 'sky' });
    const anchor = present(host.querySelector('a'));
    assert.equal(anchor.getAttribute('href'), '/users/7');
    assert.equal(anchor.getAttribute('class'), 'base sky');
  });

  it('toggles classes and merges every class source into one attribute', () => {
    const on = signal(true);
    const compiled = compileTemplate(
      '<p class="base" [class]="tone" [class.py-1.5]="on" [class.rotate-[-90deg]]="!on"></p>',
      'test',
    );
    render(compiled({ tone: 'sky', on }), host);
    const p = present(host.querySelector('p'));
    assert.equal(p.getAttribute('class'), 'base sky py-1.5');
    on.value = false;
    assert.equal(p.getAttribute('class'), 'base sky rotate-[-90deg]');

    paint('<p [class]="tones"></p>', { tones: ['a', '', 'b'] });
    assert.equal(present(host.querySelector('p')).getAttribute('class'), 'a b');
    paint('<p [class]="tones"></p>', { tones: { a: true, b: false, c: 1 } });
    assert.equal(present(host.querySelector('p')).getAttribute('class'), 'a c');
    paint('<p [class]="tone"></p>', { tone: null });
    assert.notOk(present(host.querySelector('p')).hasAttribute('class'));
  });

  it('writes style properties with units and merges every style source', () => {
    paint(
      '<p style="color: red;" [style]="extra" [style.width.%]="width" [style.min-height.px]="none"></p>',
      { extra: 'opacity: 0.5', width: 40, none: null },
    );
    assert.equal(present(host.querySelector('p')).getAttribute('style'), 'color: red; opacity: 0.5; width: 40%');

    paint('<p [style.background-image]="image"></p>', { image: 'url(/api/cover/7?size=600)' });
    assert.equal(
      present(host.querySelector('p')).getAttribute('style'),
      'background-image: url(/api/cover/7?size=600)',
    );

    // A value that would close its declaration contributes nothing.
    paint('<p [style.width]="width" [style.color]="color"></p>', {
      width: '1px; position: fixed',
      color: 'red',
    });
    assert.equal(present(host.querySelector('p')).getAttribute('style'), 'color: red');
  });

  it("refuses Angular's [attr.name] and a style target that names no property", () => {
    assert.throws(() => compileTemplate('<p [attr.aria-label]="label"></p>', 'test'), 'Write [aria-label]');
    assert.throws(() => compileTemplate('<p [style.width.%.px]="w"></p>', 'test'), 'names no CSS property');
  });

  it('renders *for and *if bodies inside <svg> as SVG', () => {
    paint(
      '<svg viewBox="0 0 10 10"><circle *for="x of xs" [cx]="x" cy="5" r="1"></circle>' +
        '<rect *if="framed" width="10" height="10"></rect>' +
        '<foreignObject><p *if="framed">note</p></foreignObject></svg>',
      { xs: [1, 2], framed: true },
    );
    const svgNs = 'http://www.w3.org/2000/svg';
    const circles = [...host.querySelectorAll('circle')];
    assert.equal(circles.length, 2);
    for (const circle of circles) assert.equal(circle.namespaceURI, svgNs);
    assert.equal(present(host.querySelector('rect')).namespaceURI, svgNs);
    assert.equal(present(host.querySelector('p')).namespaceURI, 'http://www.w3.org/1999/xhtml');
  });

  it('sanitizes URL bindings and attribute interpolation by protocol', () => {
    paint('<a [href]="target">go</a><img src="{{ image }}">', {
      target: 'java\nscript:alert(1)',
      image: 'data:text/html;base64,PHNjcmlwdD4=',
    });
    assert.equal(present(host.querySelector('a')).getAttribute('href'), 'unsafe:java\nscript:alert(1)');
    assert.equal(
      present(host.querySelector('img')).getAttribute('src'),
      'unsafe:data:text/html;base64,PHNjcmlwdD4=',
    );
  });

  it('sanitizes every candidate in a srcset binding', () => {
    paint('<img [srcset]="sources">', {
      sources: '/small.png 1x, java\nscript:alert(1) 2x',
    });
    assert.equal(
      present(host.querySelector('img')).getAttribute('srcset'),
      'unsafe:/small.png 1x, java\nscript:alert(1) 2x',
    );
  });

  it('refuses dynamic SVG animation sinks including indirect targets', () => {
    for (const tag of ['animate', 'set', 'animateTransform', 'animateMotion']) {
      for (const binding of ['[values]="payload"', 'to="{{ payload }}"', '[from]="payload"', '[by]="payload"', '[attributeName]="payload"', '[?values]="payload"']) {
        assert.throws(
          () => paint(`<svg><a href="#"><${tag} attributeName="href" ${binding}></${tag}></a></svg>`, {
            payload: 'javascript:alert(1)',
          }),
          'animation',
        );
      }
    }
    paint('<svg><circle><animate attributeName="r" from="1" to="10" dur="1s"></animate></circle></svg>', {});
    assert.equal(present(host.querySelector('animate')).getAttribute('to'), '10');
  });

  it('refuses CSS image-set resources and comment-obscured functions', () => {
    for (const style of [
      'background-image: image-set("https://example.invalid/pixel" 1x)',
      'background-image: -webkit-image-set("https://example.invalid/pixel" 1x)',
      'background-image: image("https://example.invalid/pixel")',
      'background-image: src("https://example.invalid/pixel")',
      'background-image: image-set/**/("https://example.invalid/pixel" 1x)',
      'background-image: url/**/(https://example.invalid/pixel)',
    ]) {
      paint('<div [style]="style"></div>', { style });
      assert.notOk(present(host.querySelector('div')).hasAttribute('style'));
    }
  });

  it('allows relative, web and non-active media URLs', () => {
    paint('<a [href]="target">go</a><img [src]="image">', {
      target: '/users/7?tab=profile',
      image: 'data:image/png;base64,iVBORw0KGgo=',
    });
    assert.equal(present(host.querySelector('a')).getAttribute('href'), '/users/7?tab=profile');
    assert.equal(
      present(host.querySelector('img')).getAttribute('src'),
      'data:image/png;base64,iVBORw0KGgo=',
    );
  });

  it('requires an explicit resource-URL bypass for embedding sinks', () => {
    assert.throws(
      () => paint('<iframe [src]="frame"></iframe>', { frame: 'about:blank' }),
      'bypassSecurityTrustResourceUrl',
    );

    paint('<iframe [src]="frame"></iframe>', {
      frame: bypassSecurityTrustResourceUrl('about:blank'),
    });
    assert.equal(present(host.querySelector('iframe')).getAttribute('src'), 'about:blank');
  });

  it('keeps URL and resource-URL trusted values in separate contexts', () => {
    assert.throws(
      () =>
        paint('<iframe [src]="frame"></iframe>', {
          frame: bypassSecurityTrustUrl('about:blank'),
        }),
      'trusted for URL',
    );
  });

  it('sanitizes HTML property bindings before assigning them', () => {
    paint('<div [.inner-h-t-m-l]="content"></div>', {
      content:
        '<p class="ok" onclick="steal()">hello <a href="javascript:steal()">there</a></p>' +
        '<script>steal()</script><iframe src="/account"></iframe>',
    });
    const div = present(host.querySelector('div'));
    assert.equal(div.querySelector('script'), null);
    assert.equal(div.querySelector('iframe'), null);
    assert.notOk(present(div.querySelector('p')).hasAttribute('onclick'));
    assert.equal(present(div.querySelector('a')).getAttribute('href'), 'unsafe:javascript:steal()');
    assert.equal(div.textContent, 'hello there');
  });

  it('supports reviewed trusted HTML while keeping the bypass visible', () => {
    paint('<div [.inner-h-t-m-l]="content"></div>', {
      content: bypassSecurityTrustHtml('<strong data-reviewed="true">reviewed</strong>'),
    });
    assert.equal(present(host.querySelector('strong')).getAttribute('data-reviewed'), 'true');
  });

  it('sanitizes style bindings and requires a bypass for unsafe URLs', () => {
    paint('<div [style]="style"></div>', { style: 'color: rebeccapurple' });
    assert.equal(present(host.querySelector('div')).getAttribute('style'), 'color: rebeccapurple');

    paint('<div [style]="style"></div>', { style: 'background: url(javascript:steal())' });
    assert.notOk(present(host.querySelector('div')).hasAttribute('style'));

    for (const style of [
      "background-image: url('javascript:steal()')",
      'background-image: url("data:image/svg+xml;base64,PHN2Zz4=")',
      'background-image: url(/ok.png), url(vbscript:steal)',
      'background-image: url(/ok.png) /* hidden */',
      'background-image: url("/ok.png" ) , src(/x)',
    ]) {
      paint('<div [style]="style"></div>', { style });
      assert.notOk(present(host.querySelector('div')).hasAttribute('style'), style);
    }

    for (const style of [
      'background-image: url(/covers/7?size=600)',
      'background-image: url("https://example.test/a.png"), linear-gradient(red, blue)',
      "background: url('blob:https://example.test/1') center / cover",
      'background-image: url(data:image/png;base64,iVBORw0KGgo=)',
    ]) {
      paint('<div [style]="style"></div>', { style });
      assert.equal(present(host.querySelector('div')).getAttribute('style'), style);
    }

    paint('<div [style]="style"></div>', {
      style: bypassSecurityTrustStyle('background-image: url(/reviewed.png)'),
    });
    assert.includes(present(host.querySelector('div')).getAttribute('style') ?? '', '/reviewed.png');
  });

  it('refuses event attributes, event properties, outerHTML and prototype bindings', () => {
    assert.throws(() => compileTemplate('<button [onclick]="handler"></button>', 'test'), 'inline event');
    assert.throws(() => compileTemplate('<button [.onclick]="handler"></button>', 'test'), 'event property');
    assert.throws(() => compileTemplate('<div [.outer-h-t-m-l]="html"></div>', 'test'), 'outerHTML');
    assert.throws(() => compileTemplate('<div [.__proto__]="value"></div>', 'test'), 'forbidden');
  });

  it('sanitizes every node when a form redefines the DOM members the walk reads', () => {
    // A form exposes each control by name, so `form.children` can be two inputs and
    // hide the form's real children from a walk that reads the property.
    for (const member of ['children', 'attributes', 'childNodes', 'localName', 'removeAttribute']) {
      paint('<div [.inner-h-t-m-l]="content"></div>', {
        content:
          `<form><input name="${member}"><input name="${member}">` +
          '<b onclick="steal()">x</b><a href="javascript:steal()">y</a></form>',
      });
      const div = present(host.querySelector('div'));
      assert.equal(div.querySelector('[onclick]'), null, member);
      assert.equal(present(div.querySelector('a')).getAttribute('href'), 'unsafe:javascript:steal()', member);
    }
  });

  it('prefixes id and name, so sanitized markup cannot replace document members', () => {
    paint('<div [.inner-h-t-m-l]="content"></div>', {
      content: '<img name="createElement" id="getElementById" alt="x">',
    });
    const image = present(host.querySelector('img'));
    assert.equal(image.getAttribute('name'), 'user-content-createElement');
    assert.equal(image.getAttribute('id'), 'user-content-getElementById');
    assert.equal(typeof document.createElement, 'function');
    assert.equal(typeof document.getElementById, 'function');
  });

  it('drops placement and form controls from sanitized markup', () => {
    paint('<div [.inner-h-t-m-l]="content"></div>', {
      content:
        '<p style="position: fixed; inset: 0; z-index: 9999; color: red">cover</p>' +
        '<form action="/collect"><label>Password <input type="password"></label>' +
        '<button>Sign in</button></form>',
    });
    const div = present(host.querySelector('div'));
    const style = present(div.querySelector('p')).getAttribute('style') ?? '';
    assert.notOk(style.includes('position'));
    assert.notOk(style.includes('z-index'));
    assert.includes(style, 'color');
    assert.equal(div.querySelector('form, input, button'), null);
    assert.includes(div.textContent ?? '', 'Sign in');
  });

  it('refuses attribute names lit reads as its own binding syntax', () => {
    for (const source of [
      '<iframe .srcdoc="{{ payload }}"></iframe>',
      '<a ?href="{{ payload }}">x</a>',
      '<a @click="{{ payload }}">x</a>',
      '<p title$lit$="x"></p>',
      '<p a"b="{{ payload }}"></p>',
      '<p [@click]="payload"></p>',
      '<p (a"b)="payload"></p>',
    ]) {
      assert.throws(() => compileTemplate(source, 'test'), 'lit binding syntax');
    }
  });

  it('refuses bindings inside raw-text elements and writes to their content', () => {
    assert.throws(
      () => compileTemplate('<style>p { color: {{ tone }} }</style>', 'test'),
      'CSS for the whole page',
    );
    assert.throws(
      () => compileTemplate('<xmp>{{ text }}</xmp><a href="{{ link }}">x</a>', 'test'),
      'raw text',
    );
    assert.throws(
      () => compileTemplate('<style [.text-content]="css"></style>', 'test'),
      'CSS for the whole page',
    );

    paint('<textarea>{{ text }}</textarea>', { text: '</textarea><b>escaped</b>' });
    assert.equal(host.querySelector('b'), null);
    assert.includes(present(host.querySelector('textarea')).value, '<b>escaped</b>');
  });

  it('refuses elements that act on the whole document', () => {
    for (const source of [
      '<meta http-equiv="refresh" content="0; url=/elsewhere">',
      '<base href="/">',
      '<link rel="stylesheet" href="/theme.css">',
    ]) {
      assert.throws(() => compileTemplate(source, 'test'), 'index.html');
    }
    assert.throws(() => compileTemplate('<script></script>', 'test'), 'markup only');
  });

  it('refuses plugin elements the production CSP would block', () => {
    // `object-src 'none'` refuses both in a built artifact, so a template that used
    // them would work in development and break in production.
    assert.throws(() => compileTemplate('<object data="/x.svg"></object>', 'test'), 'object-src');
    assert.throws(() => compileTemplate('<embed src="/x.svg">', 'test'), 'object-src');
  });

  it('confines a bundle to the base it is seeded under', async () => {
    // A remote's bundle that named a shell template would replace it, the login
    // screen included. Nothing is seeded from a refused bundle. ADR-0129.
    const inside = '/remotes/confined/inside.html';
    const outside = '/lib/test/fixtures/never-seeded.html';
    assert.throws(
      () => seedTemplates({ [inside]: '<p>remote</p>', [outside]: '<p>stolen</p>' }, '/remotes/confined/'),
      'outside it',
    );
    await assert.rejects(() => loadTemplate(outside), 'Cannot load template');
    seedTemplates({ [inside]: '<p>remote</p>' }, '/remotes/confined/');
    assert.equal(typeof (await loadTemplate(inside)), 'function');
  });

  it('refuses a static srcdoc and sanitizes a bound one', () => {
    assert.throws(
      () => compileTemplate('<iframe srcdoc="<script>steal()</script>"></iframe>', 'test'),
      'Bind it as [srcdoc]',
    );

    paint('<iframe [srcdoc]="doc"></iframe>', {
      doc: '<p onclick="steal()">x</p><script>steal()</script>',
    });
    const srcdoc = present(host.querySelector('iframe')).getAttribute('srcdoc') ?? '';
    assert.notOk(srcdoc.includes('script'));
    assert.notOk(srcdoc.includes('onclick'));
  });

  it('does not silently stringify a trusted value outside its sink', () => {
    // The throw is the contract under test; bypass wrappers intentionally have
    // no ordinary object stringification.
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    assert.throws(() => String(bypassSecurityTrustHtml('<b>reviewed</b>')), 'cannot be converted');
  });

  it('runs the browser suite with Trusted Types enforcement active', () => {
    if (!(Object.hasOwn(globalThis, 'trustedTypes') || 'trustedTypes' in globalThis)) return;
    assert.throws(() => {
      host.innerHTML = '<p>must be TrustedHTML</p>';
    }, 'TrustedHTML');
  });

  it('treats known boolean attributes as boolean bindings', () => {
    paint('<button [disabled]="busy">x</button>', { busy: false });
    assert.notOk(present(host.querySelector('button')).hasAttribute('disabled'));

    paint('<button [disabled]="busy">x</button>', { busy: true });
    assert.ok(present(host.querySelector('button')).hasAttribute('disabled'));
  });

  it('binds properties, converting kebab-case to camelCase', () => {
    paint('<input [.value]="text" [.max-length]="limit" />', { text: 'typed', limit: 4 });
    const input = /** @type {HTMLInputElement} */ (present(host.querySelector('input')));
    assert.equal(input.value, 'typed');
    assert.equal(input.maxLength, 4);
  });

  it('wires events and exposes $event', () => {
    /** @type {string[]} */
    const seen = [];
    paint('<button (click)="record($event.type)">x</button>', {
      /** @param {string} type */
      record(type) {
        seen.push(type);
      },
    });
    present(host.querySelector('button')).click();
    assert.sameArray(seen, ['click']);
  });

  it('assigns to a signal from an event binding', () => {
    const query = signal('');
    paint('<input (input)="query = $event.target.value" />', { query });
    const input = /** @type {HTMLInputElement} */ (present(host.querySelector('input')));
    input.value = 'ada';
    input.dispatchEvent(new Event('input'));
    assert.equal(query.value, 'ada');
  });

  it('renders *if and *else', () => {
    const source = '<p *if="ok">yes</p><p *else>no</p>';
    paint(source, { ok: true });
    assert.equal(host.textContent?.trim(), 'yes');

    paint(source, { ok: false });
    assert.equal(host.textContent?.trim(), 'no');
  });

  it('renders one branch of an *else *if chain', () => {
    const source =
      '<p *if="tone === \'a\'">A</p>\n<p *else *if="tone === \'b\'">B</p>\n' +
      '<p *else *if="tone === \'c\'">C</p>\n<p *else>D</p>';
    for (const [tone, shown] of [['a', 'A'], ['b', 'B'], ['c', 'C'], ['z', 'D']]) {
      paint(source, { tone });
      assert.equal(host.textContent?.replace(/\s/gu, ''), shown, tone);
    }

    paint('<p *if="a">A</p><p *else *if="b">B</p>', { a: false, b: false });
    assert.equal(host.querySelector('p'), null);
  });

  it('switches an *else *if chain when a signal changes', () => {
    const tone = signal(0);
    const compiled = compileTemplate('<p *if="tone === 1">one</p><p *else *if="tone === 2">two</p><p *else>other</p>', 'test');
    tone.value = 1;
    render(compiled({ tone }), host);
    assert.equal(host.textContent?.trim(), 'one');
    tone.value = 2;
    assert.equal(host.textContent?.trim(), 'two');
    tone.value = 3;
    assert.equal(host.textContent?.trim(), 'other');
  });

  it('refuses *for on an *else *if', () => {
    assert.throws(
      () => compileTemplate('<p *if="a"></p><p *else *if="b" *for="x of xs"></p>', 'test'),
      'both *for and *if',
    );
  });

  it('omits an *if with no *else', () => {
    paint('<div><p *if="ok">yes</p></div>', { ok: false });
    assert.equal(host.querySelector('p'), null);
  });

  it('repeats with *for and exposes $index', () => {
    paint('<ul><li *for="item of items">{{ $index }}:{{ item }}</li></ul>', {
      items: ['a', 'b'],
    });
    const texts = [...host.querySelectorAll('li')].map((li) => li.textContent);
    assert.sameArray(texts, ['0:a', '1:b']);
  });

  it('gives every *for row its position locals, and index as renames $index', () => {
    paint(
      '<ul><li *for="item of items; index as at">' +
        '{{ at }}/{{ $count }} {{ $first }} {{ $last }} {{ item }}</li></ul>',
      { items: ['a', 'b', 'c'] },
    );
    const texts = [...host.querySelectorAll('li')].map((li) => li.textContent);
    assert.sameArray(texts, ['0/3 true false a', '1/3 false false b', '2/3 false true c']);
  });

  it('keeps DOM identity for keyed rows when the list reorders', () => {
    const compiled = compileTemplate(
      '<ul><li *for="user of users; key: user.id">{{ user.name }}</li></ul>',
      'test',
    );
    const first = { id: '1', name: 'Ada' };
    const second = { id: '2', name: 'Grace' };

    render(compiled({ users: [first, second] }), host);
    const adaRow = present(host.querySelector('li'));

    render(compiled({ users: [second, first] }), host);
    const rows = [...host.querySelectorAll('li')];
    assert.equal(rows[1], adaRow, 'the keyed row moved rather than being rebuilt');
    assert.sameArray(
      rows.map((row) => row.textContent),
      ['Grace', 'Ada'],
    );
  });

  it('pipes in interpolations, attributes and a *for list', () => {
    paint(
      '<p [title]="name | upper">{{ name | upper }}</p>' +
        '<ul><li *for="user of users | take:2; key: user.id">{{ user.name | upper }}</li></ul>',
      {
        name: 'ada',
        users: [
          { id: '1', name: 'ada' },
          { id: '2', name: 'grace' },
          { id: '3', name: 'hedy' },
        ],
        /** @param {string} value */
        upper: (value) => value.toUpperCase(),
        /** @param {unknown[]} list @param {number} count */
        take: (list, count) => list.slice(0, count),
      },
    );
    const paragraph = present(host.querySelector('p'));
    assert.equal(paragraph.textContent, 'ADA');
    assert.equal(paragraph.getAttribute('title'), 'ADA');
    assert.sameArray(
      [...host.querySelectorAll('li')].map((li) => li.textContent),
      ['ADA', 'GRACE'],
    );
  });

  it('refuses a pipe in an event binding', () => {
    assert.throws(
      () => compileTemplate('<button (click)="pick(row | upper)"></button>', 'test'),
      'An event binding may not pipe',
    );
  });

  it('nests *for and sees outer loop variables', () => {
    paint(
      '<div *for="group of groups"><span *for="n of group.items">{{ group.name }}{{ n }}</span></div>',
      { groups: [{ name: 'a', items: [1, 2] }] },
    );
    const texts = [...host.querySelectorAll('span')].map((span) => span.textContent);
    assert.sameArray(texts, ['a1', 'a2']);
  });

  it('re-reads ordinary host state on every render', () => {
    // The scope object is held for the life of the host, so this is the test
    // that keeps the caching honest: Lit properties are not signals, and a
    // render must still re-evaluate what it cannot know about.
    const model = { name: 'Ada' };
    const compiled = compileTemplate('<p>{{ name }}</p>', 'test');

    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'Ada');

    model.name = 'Grace';
    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'Grace');
  });

  it('re-records what the new branch reads when a host render flips it', async () => {
    // Why a host render must reach the binding at all. A ternary on an ordinary Lit
    // property reads a different signal on each side, and a dependency set captured
    // once would keep tracking the abandoned one. The render bumps `scope.version`, the
    // binding evaluates again inside a fresh effect, and that is what re-records.
    // ADR-0014.
    const left = signal('left');
    const right = signal('right');
    const model = { pick: true, left, right };
    const compiled = compileTemplate('<p>{{ pick ? left : right }}</p>', 'test');

    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'left');

    model.pick = false;
    render(compiled(model), host);
    assert.equal(present(host.querySelector('p')).textContent, 'right');

    right.value = 'changed';
    await Promise.resolve();
    assert.equal(
      present(host.querySelector('p')).textContent,
      'changed',
      'the binding recorded the signal the new branch reads',
    );

    left.value = 'abandoned';
    await Promise.resolve();
    assert.equal(
      present(host.querySelector('p')).textContent,
      'changed',
      'and stopped tracking the one the old branch read',
    );
  });

  it('does no work for a *for row nothing changed about', () => {
    let evaluations = 0;
    const items = signal([{ id: '1' }, { id: '2' }]);
    const model = {
      items,
      /** @param {{ id: string }} item @returns {string} */
      label(item) {
        evaluations += 1;
        return item.id;
      },
    };
    const compiled = compileTemplate(
      '<ul><li *for="item of items; key: item.id">{{ label(item) }}</li></ul>',
      'test',
    );

    render(compiled(model), host);
    assert.equal(evaluations, 2);

    // A new array holding the same items in the same order. The list signal
    // changed, so the *for runs again, but no row's item, position or count did.
    items.value = [...items.value];
    assert.equal(evaluations, 2, 'unchanged rows were not re-evaluated');

    // Growing the list does re-evaluate the existing rows, and should, because
    // `$count`
    // and `$last` are in every row's scope, and both just changed.
    items.value = [...items.value, { id: '3' }];
    assert.sameArray(
      [...host.querySelectorAll('li')].map((li) => li.textContent),
      ['1', '2', '3'],
    );
  });

  it('gives a row that reuses a position its own locals', () => {
    const items = signal(['a', 'b']);
    const compiled = compileTemplate('<ul><li *for="item of items">{{ item }}</li></ul>', 'test');
    render(compiled({ items }), host);

    items.value = ['a'];
    items.value = ['a', 'c'];
    assert.sameArray(
      [...host.querySelectorAll('li')].map((li) => li.textContent),
      ['a', 'c'],
    );
  });

  it('gives an event handler the whole locals chain', () => {
    /** @type {string[]} */
    const picked = [];
    paint(
      '<div *for="group of groups">' +
        '<button *for="n of group.items" (click)="pick(group.name, n)"></button></div>',
      {
        groups: [{ name: 'a', items: [1, 2] }],
        /** @param {string} group @param {number} n */
        pick(group, n) {
          picked.push(`${group}${String(n)}`);
        },
      },
    );

    const buttons = [...host.querySelectorAll('button')];
    present(buttons[1]).click();
    assert.sameArray(picked, ['a2']);
  });

  it('survives < inside an interpolation', () => {
    paint('<p>{{ a < b ? "less" : "more" }}</p>', { a: 1, b: 2 });
    assert.equal(present(host.querySelector('p')).textContent, 'less');
  });

  it('escapes interpolated markup rather than parsing it', () => {
    paint('<p>{{ evil }}</p>', { evil: '<img src=x>' });
    assert.equal(host.querySelector('img'), null);
    assert.equal(present(host.querySelector('p')).textContent, '<img src=x>');
  });

  it('rejects a <script> in a template', () => {
    assert.throws(() => compileTemplate('<script>alert(1)</script>', 'test'), '<script>');
  });

  it('rejects an inline on* handler', () => {
    assert.throws(() => compileTemplate('<button onclick="go()">x</button>', 'test'), 'inline event');
  });

  it('rejects *for and *if on the same element', () => {
    assert.throws(
      () => compileTemplate('<li *for="a of b" *if="c">x</li>', 'test'),
      'both *for and *if',
    );
  });

  it('names the template and the expression in a syntax error', () => {
    assert.throws(() => compileTemplate('<p>{{ a + }}</p>', 'users-page.html'), 'users-page.html');
  });
});

/**
 * The registry in front of the compiler, and which requests a set of URLs costs.
 *
 * `fetch` is stubbed rather than pointed at fixtures, because the assertion is a count.
 * A prefetch that quietly issued a second request per template would render every page
 * correctly and be invisible in any test that only checks the markup, which is the
 * failure mode the shared-promise cache exists to prevent. ADR-0014, ADR-0081.
 */
describe('template prefetching', () => {
  /** @type {typeof globalThis.fetch} */
  let realFetch;
  /** @type {string[]} */
  let asked;
  let serial = 0;

  /** @param {string} name @returns {string} */
  const url = (name) => `/lib/test/prefetch/${name}-${String(serial)}.html`;

  beforeEach(() => {
    serial += 1;
    asked = [];
    realFetch = globalThis.fetch;
    globalThis.fetch = /** @type {typeof globalThis.fetch} */ (
      (/** @type {RequestInfo | URL} */ input) => {
        // `loadTemplate` always calls with a string href. Narrowed rather than
        // stringified, because a `Request` has no useful `toString`.
        const href =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(new URL(href, document.baseURI).pathname);
        // `uncompilable` is markup the fetch is happy to hand over and the compiler
        // refuses, an empty `[]` binding. It separates "the bytes arrived" from "the
        // template was compiled".
        const body = href.includes('uncompilable') ? '<p []="">no</p>' : '<p>ok</p>';
        return Promise.resolve(
          href.includes('missing')
            ? new Response('', { status: 404, statusText: 'Not Found' })
            : new Response(body, { status: 200 }),
        );
      }
    );
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('starts every URL at once and lets the later awaits resolve from the cache', async () => {
    const urls = [url('one'), url('two'), url('three')];
    prefetchTemplates(urls);

    // What the whole record is for. Nine components in one chunk are nine awaits in
    // sequence, and they cost one round trip between them only if the request was
    // already started and is shared rather than repeated.
    const compiled = await Promise.all(urls.map((each) => loadTemplate(each)));
    assert.equal(compiled.length, 3);
    assert.sameArray(asked, urls);
  });

  it('does not fetch a template twice when it is prefetched and then loaded', async () => {
    const one = url('repeat');
    prefetchTemplates([one, one]);
    await loadTemplate(one);
    await loadTemplate(one);
    assert.sameArray(asked, [one]);
  });

  it('keeps one copy of a template, whatever host the page was asked by', async () => {
    const one = url('hosts');
    const base = Object.getOwnPropertyDescriptor(Node.prototype, 'baseURI');
    try {
      for (const host of ['a.example', 'b.example', 'c.example']) {
        Object.defineProperty(document, 'baseURI', { value: `https://${host}/blog/post`, configurable: true });
        prefetchTemplates([one, `https://${host}${one}`]);
        await loadTemplate(one);
      }
    } finally {
      Reflect.deleteProperty(document, 'baseURI');
    }
    assert.ok(base !== undefined && document.baseURI.startsWith(location.origin));
    await loadTemplate(one);
    assert.sameArray(asked, [one]);

    // Another origin's template is its own, even under the same path.
    await loadTemplate(`https://cdn.example${one}`);
    assert.sameArray(asked, [one, one]);
  });

  it('fetches the source without compiling it, and compiles at the load', async () => {
    /** @type {unknown[]} */
    const unhandled = [];
    /** @param {PromiseRejectionEvent} event */
    const record = (event) => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    addEventListener('unhandledrejection', record);
    try {
      const bad = url('uncompilable');
      prefetchTemplates([bad]);
      // The bytes are what the prefetch buys. Compiling them here would raise the
      // template's own error at startup, for a component nobody has mounted, and would
      // spend the compiler on every other template in the list besides.
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.sameArray(asked, [bad]);
      assert.sameArray(unhandled, []);

      let raised = '';
      try {
        await loadTemplate(bad);
      } catch (error) {
        raised = error instanceof Error ? error.message : String(error);
      }
      assert.ok(
        raised.includes('empty [] binding'),
        `the compile must happen at the load that needs it, got ${raised}`,
      );
      // Still one request, because the compile read the source the prefetch
      // cached.
      assert.sameArray(asked, [bad]);
    } finally {
      removeEventListener('unhandledrejection', record);
    }
  });

  it('swallows a failing prefetch and raises it at the load that needs it', async () => {
    /** @type {unknown[]} */
    const unhandled = [];
    /** @param {PromiseRejectionEvent} event */
    const record = (event) => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    addEventListener('unhandledrejection', record);
    try {
      const gone = url('missing');
      prefetchTemplates([gone]);
      // Two turns of the loop, because an unhandled rejection is reported after the
      // microtask queue drains and asserting on the same tick would pass whatever the
      // prefetch did with the rejection.
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.sameArray(unhandled, []);

      let raised = '';
      try {
        await loadTemplate(gone);
      } catch (error) {
        raised = error instanceof Error ? error.message : String(error);
      }
      assert.ok(raised.includes('404'), `a missing template must still throw, got ${raised}`);
    } finally {
      removeEventListener('unhandledrejection', record);
    }
  });

  /* ── Fragments ─────────────────────────────────────────────────────────── */

  /**
   * A `*fragment` is markup a page writes and another element renders, so these tests
   * do what a consumer does. Read the property off the element, call it, and render what
   * comes back. The identity assertions are the ones that matter, for the same reason
   * they matter for a whole template, because a fragment that rebuilt its DOM per call
   * would still show the right text.
   */

  /** @param {Element | null} element @returns {(...args: unknown[]) => unknown} */
  function fragmentOf(element) {
    const holder = /** @type {Record<string, unknown>} */ (
      /** @type {unknown} */ (present(element))
    );
    const fragment = holder.cell;
    assert.equal(typeof fragment, 'function', 'the element received no cell fragment');
    return /** @type {(...args: unknown[]) => unknown} */ (fragment);
  }

  it('assigns a fragment to the element that declares it and leaves no markup', () => {
    paint(
      '<div data-consumer><template *fragment="cell(person)"><b>{{ person.name }}</b></template></div>',
      {},
    );

    const consumer = present(host.querySelector('[data-consumer]'));
    assert.equal(consumer.querySelector('template'), null, 'the template must be consumed');
    assert.equal(consumer.childNodes.length, 0, 'a fragment renders nothing where it is written');
    assert.equal(typeof fragmentOf(consumer), 'function');
  });

  it('renders a fragment with its arguments as lexical locals', () => {
    paint(
      '<div data-consumer><template *fragment="cell(person, position)">' +
        '<b>{{ position }}: {{ person.name }}</b></template></div>',
      {},
    );

    const cells = document.createElement('div');
    host.append(cells);
    render(fragmentOf(host.querySelector('[data-consumer]'))({ name: 'Ada' }, 0), cells);
    assert.equal(present(cells.querySelector('b')).textContent, '0: Ada');
  });

  it('reads the declaring component members, not the consumer', () => {
    paint(
      '<div data-consumer><template *fragment="cell(person)">' +
        '<b>{{ greeting }} {{ person.name }}</b></template></div>',
      { greeting: 'Hello' },
    );

    const cells = document.createElement('div');
    host.append(cells);
    render(fragmentOf(host.querySelector('[data-consumer]'))({ name: 'Ada' }), cells);
    assert.equal(present(cells.querySelector('b')).textContent, 'Hello Ada');
  });

  it('patches a rendered fragment in place when its locals change', () => {
    paint(
      '<div data-consumer><template *fragment="cell(person)"><b>{{ person.name }}</b></template></div>',
      {},
    );

    const cell = fragmentOf(host.querySelector('[data-consumer]'));
    const cells = document.createElement('div');
    host.append(cells);

    render(cell({ name: 'Ada' }), cells);
    const first = present(cells.querySelector('b'));
    render(cell({ name: 'Grace' }), cells);

    assert.equal(present(cells.querySelector('b')), first, 'the cell node must survive');
    assert.equal(first.textContent, 'Grace');
  });

  it('gives each rendered position its own locals', () => {
    paint(
      '<div data-consumer><template *fragment="cell(person)"><b>{{ person.name }}</b></template></div>',
      {},
    );

    const cell = fragmentOf(host.querySelector('[data-consumer]'));
    const left = document.createElement('div');
    const right = document.createElement('div');
    host.append(left, right);

    render(cell({ name: 'Ada' }), left);
    render(cell({ name: 'Grace' }), right);

    assert.equal(present(left.querySelector('b')).textContent, 'Ada');
    assert.equal(present(right.querySelector('b')).textContent, 'Grace');
  });

  it('shadows an enclosing loop variable of the same name', () => {
    paint(
      '<ul><li *for="person of people; key: person.name">{{ person.name }}' +
        '<div data-consumer><template *fragment="cell(person)"><b>{{ person.name }}</b></template></div>' +
        '</li></ul>',
      { people: [{ name: 'Ada' }] },
    );

    const cells = document.createElement('div');
    host.append(cells);
    render(fragmentOf(host.querySelector('[data-consumer]'))({ name: 'Grace' }), cells);
    assert.equal(present(cells.querySelector('b')).textContent, 'Grace');
  });

  it('closes over the row a fragment was declared in', () => {
    paint(
      '<ul><li *for="team of teams; key: team.name">' +
        '<div data-consumer="{{ team.name }}"><template *fragment="cell(person)">' +
        '<b>{{ team.name }}/{{ person.name }}</b></template></div>' +
        '</li></ul>',
      { teams: [{ name: 'blue' }, { name: 'red' }] },
    );

    const cells = document.createElement('div');
    host.append(cells);
    render(fragmentOf(host.querySelector('[data-consumer="red"]'))({ name: 'Ada' }), cells);
    assert.equal(present(cells.querySelector('b')).textContent, 'red/Ada');
  });

  it('hands the same fragment value to the element on every render', () => {
    const compiled = compileTemplate(
      '<div data-consumer><template *fragment="cell(person)"><b>{{ person.name }}</b></template></div>',
      'test',
    );
    const model = { n: 1 };

    render(compiled(model), host);
    const first = fragmentOf(host.querySelector('[data-consumer]'));
    render(compiled(model), host);

    assert.equal(fragmentOf(host.querySelector('[data-consumer]')), first);
  });

  it('refuses a template element that declares no fragment', () => {
    assert.throws(
      () => compileTemplate('<div><template><b>x</b></template></div>', 'test'),
      'has no *fragment',
    );
  });

  it('refuses *fragment on anything but a template', () => {
    assert.throws(
      () => compileTemplate('<div><span *fragment="cell(row)">x</span></div>', 'test'),
      'Only <template> may declare one',
    );
  });

  it('refuses an unreadable fragment head', () => {
    assert.throws(
      () => compileTemplate('<div><template *fragment="cell row"></template></div>', 'test'),
      'Cannot read *fragment="cell row"',
    );
    assert.throws(
      () => compileTemplate('<div><template *fragment="cell(row, row)"></template></div>', 'test'),
      'distinct local names',
    );
  });

  it('refuses two fragments for the same property', () => {
    assert.throws(
      () =>
        compileTemplate(
          '<div><template *fragment="cell(a)"></template><template *fragment="cell(b)"></template></div>',
          'test',
        ),
      'declares *fragment cell twice',
    );
  });

  it('refuses a fragment named after a text sink', () => {
    assert.throws(
      () => compileTemplate('<div><template *fragment="inner-h-t-m-l(row)"></template></div>', 'test'),
      'text sink',
    );
    assert.throws(
      () => compileTemplate('<div><template *fragment="on-click(row)"></template></div>', 'test'),
      'text sink',
    );
  });
});
