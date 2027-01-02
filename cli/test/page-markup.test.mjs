import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement, markup } from '../server/dom.mjs';
import { escapeIdentifier, validElement, validQualified } from '../server/names.mjs';
import { trustedTypesUnder } from '../server/trusted-types.mjs';

/**
 * What a page rendered in Node may write into its markup. The server sends that markup to a
 * visitor, so a name or a text that a browser refuses must not get there. ADR-0166.
 */

/** @param {() => unknown} call @returns {string} the name of what it throws, or `ok` */
function outcome(call) {
  try {
    call();
    return 'ok';
  } catch (error) {
    return /** @type {Error} */ (error).name;
  }
}

/** Visitor data that would be markup of its own as a name. */
const INJECTIONS = ['x onclick=alert(1)', 'x><img', 'x/onclick', 'x\tonclick', 'x\n', 'x\0', ''];

void test('no name a page gives can write markup', () => {
  const box = createElement('div');
  for (const name of INJECTIONS) {
    for (const give of [
      () => { box.setAttribute(name, ''); },
      () => { box.toggleAttribute(name); },
      () => { box.toggleAttribute(name, false); },
      () => { box.setAttributeNS(null, name, ''); },
      () => validElement(name),
      () => validQualified(name, validElement),
    ]) {
      assert.equal(outcome(give), 'InvalidCharacterError', `${JSON.stringify(name)} ${String(give)}`);
    }
    if (name !== '') assert.equal(outcome(() => { box.dataset[name] = ''; }), 'InvalidCharacterError', JSON.stringify(name));
  }
  assert.equal(outcome(() => { box.setAttribute('x=y', ''); }), 'InvalidCharacterError');
  assert.equal(outcome(() => { box.classList.add('a b'); }), 'InvalidCharacterError');
  assert.equal(outcome(() => { box.dataset['a-b'] = ''; }), 'SyntaxError');
  assert.equal(box.outerHTML, '<div></div>');

  for (const name of ['data-é', '@click', 'aria-label', '1a']) box.setAttribute(name, '"<&');
  box.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#a');
  assert.equal(
    box.outerHTML,
    '<div data-é="&quot;&lt;&amp;" @click="&quot;&lt;&amp;" aria-label="&quot;&lt;&amp;" 1a="&quot;&lt;&amp;" xlink:href="#a"></div>',
  );
  assert.equal(box.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), '#a');
  assert.deepEqual(['p', 'x-y', 'a=b', '_a', ':a', 'é'].map(validElement), ['p', 'x-y', 'a=b', '_a', ':a', 'é']);
  assert.deepEqual(['1a', '-a', '_a b', '_a=b'].map((name) => outcome(() => validElement(name))), Array(4).fill('InvalidCharacterError'));
});

void test('a name the parser read is kept, and copied as it is', () => {
  const box = createElement('div');
  box.innerHTML = '<p =a b"c=1>x</p>';
  assert.equal(box.innerHTML, '<p =a="" b"c="1">x</p>');
  const { firstElementChild: read } = box;
  assert.ok(read !== null);
  box.append(read.cloneNode(true));
  assert.equal(box.innerHTML, '<p =a="" b"c="1">x</p>'.repeat(2));
});

void test('an identifier is escaped as CSS.escape does', () => {
  /** @type {Record<string, string>} */
  const escaped = { '': '', a: 'a', '1a': '\\31 a', '-': '\\-', '-1': '-\\31 ', '--x': '--x', 'a b.c#d': 'a\\ b\\.c\\#d', '\0': '\ufffd', '\u0001': '\\1 ', é: 'é', '😀': '😀' };
  assert.deepEqual(Object.fromEntries(Object.keys(escaped).map((text) => [text, escapeIdentifier(text)])), escaped);
});

const POLICY = "default-src 'self'; trusted-types lit-html app; require-trusted-types-for 'script'";

void test('a policy that requires Trusted Types refuses text as markup, as a browser does', (t) => {
  /** @type {Set<string>} */
  const names = new Set();
  const { factory, markup: read } = trustedTypesUnder(POLICY, () => names);
  const before = markup.read;
  markup.read = read;
  t.after(() => {
    markup.read = before;
  });

  const box = createElement('div');
  const inner = box.appendChild(createElement('p'));
  const template = createElement('template');
  const frame = createElement('iframe');
  const visitor = '<img src=x onerror=alert(1)>';
  for (const write of [
    () => { box.innerHTML = visitor; },
    () => { inner.outerHTML = visitor; },
    () => { template.innerHTML = visitor; },
    () => { box.insertAdjacentHTML('beforeend', visitor); },
    () => { Reflect.set(frame, 'srcdoc', visitor); },
  ]) {
    assert.equal(outcome(write), 'TypeError', String(write));
  }
  assert.equal(box.innerHTML, '<p></p>');

  const policy = factory.createPolicy('app', { createHTML: (text) => text.replace(/<img[^>]*>/gu, '') });
  const clean = policy.createHTML(`<b>1</b>${visitor}`);
  assert.deepEqual([factory.isHTML(clean), factory.isHTML('<b>'), String(clean)], [true, false, '<b>1</b>']);
  Reflect.set(box, 'innerHTML', clean);
  assert.equal(box.innerHTML, '<b>1</b>');

  assert.throws(() => factory.createPolicy('app'), /no second Trusted Types policy named "app"/u);
  assert.throws(() => factory.createPolicy('other'), /no Trusted Types policy named "other"/u);
  assert.throws(() => policy.createScript('1'), /has no createScript/u);
});

void test('a policy that requires none takes text', () => {
  const { factory, markup: read } = trustedTypesUnder("default-src 'self'", () => new Set());
  assert.equal(read('<b>1</b>', 'innerHTML'), '<b>1</b>');
  assert.equal(String(factory.createPolicy('any', { createHTML: () => null }).createHTML('x')), '');
});
