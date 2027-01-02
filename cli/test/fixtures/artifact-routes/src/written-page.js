import { html, render } from 'lit';

import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

const SVG = 'http://www.w3.org/2000/svg';

/** @param {string | Node} name @param {...(string | Node)} children */
const element = (name, ...children) => {
  const made = document.createElement(name);
  made.append(...children);
  return made;
};

/** @param {string} name @param {...(string | Node)} children */
const drawn = (name, ...children) => {
  const made = document.createElementNS(SVG, name);
  made.append(...children);
  return made;
};

/** @param {...(string | Node)} children */
const template = (...children) => {
  const made = document.createElement('template');
  made.content.append(...children);
  return made;
};

/** What a page may hold a text in, by the name its route gives. @type {Record<string, (text: string) => Node>} */
const nodes = {
  text: (text) => element('p', text),
  attribute: (text) => {
    const made = element('p', 'noted');
    made.title = text;
    return made;
  },
  comment: (text) => document.createComment(text),
  'comment-in-template': (text) => template(document.createComment(text)),
  'comment-in-form': (text) => {
    const made = element('form', document.createComment(text), element('input'), element('input'));
    made.children[0].name = 'firstChild';
    made.lastElementChild.name = 'nextSibling';
    return element('div', made, document.createComment(text));
  },
  'comment-in-svg-title': (text) => drawn('svg', drawn('title', document.createComment(text))),

  // A browser ends the `<svg>` at the `<table>`, so the title is one of HTML.
  'comment-in-moved-title': (text) => drawn('svg', element('table', drawn('title', document.createComment(text)))),

  // A newer browser reads the title, and an older one drops its tag.
  'comment-in-select-title': (text) => element('select', drawn('title', document.createComment(text))),

  'style-in-template': (text) => template(element('style', text)),
  'style-in-svg': (text) => drawn('svg', element('style', text)),
  'style-of-svg': (text) => drawn('svg', drawn('style', text)),
  'style-by-lit': (text) => {
    const made = element('div');
    render(html`<style>${text}</style>`, made);
    return made;
  },
  'noscript-by-lit': (text) => {
    const made = element('div');
    render(html`<noscript><p title="a > b">${text}</p></noscript>`, made);
    return made;
  },
  'odd-name': (text) => element('_a', text),
  'shadow-root': (text) => {
    const made = template(text);
    made.setAttribute('shadowrootmode', 'open');
    return element('div', made);
  },
  'row-in-table': (text) => element('table', element('tr', element('td', text))),
  'block-in-paragraph': (text) => element('p', element('div', text)),
  'link-in-link': (text) => element('a', element('a', text)),
  'form-in-form': (text) => element('form', element('form', text)),
};

/** Shows a text the API holds, in a node the page makes itself. */
export class WrittenPage extends SignalElement {
  static properties = { node: { attribute: false }, text: { attribute: false } };

  node = 'text';

  text = '';

  onMount() {
    const make = nodes[this.node] ?? ((text) => element(this.node, text));
    this.querySelector('section').append(make(this.text));
    document.documentElement.setAttribute('data-noted', this.text);
  }
}

await defineComponent({ tag: 'written-page', element: WrittenPage, module: import.meta.url });
