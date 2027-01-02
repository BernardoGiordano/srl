/**
 * What the reader says a document loads, which is the rule `srl build` holds every
 * document to. ADR-0159.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { developmentMarkers, elementsOf, renderedBy } from '../delivery/document-reader.mjs';

/** @param {string} body */
const markers = (body) => developmentMarkers(elementsOf(`<!doctype html><html><head></head><body>${body}</body></html>`));

void test('every way a document can load a development file is found', () => {
  /** @type {Array<[string, string[]]>} */
  const cases = [
    ['<script type="module" src="/src/main.js"></script>', ['/src/']],
    ['<script src="./src/main.js"></script>', ['/src/']],
    ['<script src="http://localhost:8000/src/main.js"></script>', ['/src/']],
    ['<script src="http://127.0.0.1:8000/lib/core/a.js"></script>', ['/lib/']],
    ['<script src="/lib/vendor/tailwind-browser.js"></script>', ['tailwind-browser', '/lib/']],
    ['<script src="https://cdn.example.test/tailwind-browser.min.js"></script>', ['tailwind-browser']],
    ["<script>import('/src/main.js')</script>", ['/src/']],
    ['<script type="module">import "/lib/core/a.js";</script>', ['/lib/']],
    ['<script type="importmap">{"imports":{"@core/":"/lib/core/"}}</script>', ['/lib/']],
    ['<script type="speculationrules">{"prefetch":[{"urls":["/src/a.js"]}]}</script>', ['/src/']],
    ['<button onclick="import(\'/src/a.js\')">a</button>', ['/src/']],
    ['<link rel="stylesheet" href="/components/style.css">', ['/components/style.css']],
    ['<link rel="stylesheet" href="/components/theme-default.css?v=2">', ['/components/theme-default.css']],
    ['<link rel="modulepreload" href="/src/main.js">', ['/src/']],
    ['<link rel="apple-touch-icon" href="/src/icon.png">', ['/src/']],
    ['<link rel="preload" as="image" imagesrcset="/a.png 1x, /src/a.png 2x">', ['/src/']],
    ['<img src="/a.png" srcset="/a.png 1x,/src/a@2x.png 2x">', ['/src/']],
    ['<picture><source srcset="/lib/a.avif"></picture>', ['/lib/']],
    ['<video poster="/src/a.png"></video>', ['/src/']],
    ['<object data="/src/a.svg"></object>', ['/src/']],
    ['<svg><use href="/src/icons.svg#a"/></svg>', ['/src/']],
    ['<svg><use xlink:href="/src/icons.svg#a"/></svg>', ['/src/']],
    ['<iframe srcdoc="<script src=\'/src/main.js\'></script>"></iframe>', ['/src/']],
    ['<style type="text/tailwindcss"></style>', ['text/tailwindcss']],
    ['<style>@import "/components/style.css";</style>', ['/components/style.css']],
    ["<style>@import url('/components/style.css');</style>", ['/components/style.css']],
    ['<style>a{background:url(/src/a.png)}</style>', ['/src/']],
    ['<style>a{background:image-set("/a.png" 1x,"/src/a.png" 2x)}</style>', ['/src/']],
    [String.raw`<style>.content-\[\'a\'\]{content:"a"}b{background:url(/src/a.png)}</style>`, ['/src/']],
    ['<x-card style="background:url(\'/src/a.png\')"></x-card>', ['/src/']],
    ['<p data-artifact="source-only"></p>', ['data-artifact']],
    ['<template><script src="/src/main.js"></script></template>', ['/src/']],
    ['<template><template><p data-artifact></p></template></template>', ['data-artifact']],
    ['<noscript><link rel="stylesheet" href="/components/style.css"></noscript>', ['/components/style.css']],
  ];
  for (const [body, expected] of cases) assert.deepEqual(markers(body), expected, body);
});

void test('what a visitor reads, or another site serves, is not a development file', () => {
  for (const body of [
    '<p>Edit web/src/main.js, or /lib/, /components/style.css and tailwind-browser.</p>',
    '<pre>&lt;script src="/src/main.js">&lt;/script> &lt;style type="text/tailwindcss" data-artifact="a"></pre>',
    '<textarea><script src="/src/main.js"></script></textarea>',
    '<!-- <script src="/src/main.js"></script> -->',
    '<template><p>/src/main.js</p></template><noscript>/src/main.js</noscript>',
    '<iframe srcdoc="<p>/src/main.js</p>"></iframe>',
    '<a href="/src/main.js" title="/src/main.js">source</a>',
    '<img src="/a.png" alt="/src/main.js"><input value="/lib/" placeholder="/src/">',
    '<meta name="description" content="/src/main.js"><link rel="canonical" href="/src/guide">',
    '<code-sample src="/src/main.js" type="text/tailwindcss"></code-sample>',
    '<script type="application/ld+json">{"codeRepository":"https://git.example.test/src/"}</script>',
    '<style>/* url(/src/a.png) */a::before{content:"/src/ and url(/lib/a.png)"}[href="/src/"]{top:0}</style>',
    String.raw`<style>.bg-\[url\(\/src\/a\.png\)\]{top:0}</style>`,
    '<script src="https://cdn.example.test/src/a.js"></script><img src="/media/src/a.png">',
    '<img src="/assets/tailwind-browser-a1b2c3d4.png"><img src="data:image/png;base64,AA/src/AA">',
    '<img src="http://[">',
  ]) {
    assert.deepEqual(markers(body), [], body);
  }
});

void test("a rendered page runs the build's rules ahead of the entry, and nothing else", () => {
  const integrity = 'sha384-rules';
  const report = /** @type {Parameters<typeof renderedBy>[1]} */ (
    /** @type {unknown} */ ({
      chunks: [{ path: 'assets/carried-1.js', facade: 'source/lib/core/elements/carried.js' }],
      security: { pins: [{ path: '/assets/carried-1.js', integrity }] },
    })
  );
  const map = '<script type="importmap">{}</script>';
  const entry = '<script type="module" src="/assets/entry-1.js"></script>';
  const rules = `<script type="module" crossorigin="" src="/assets/carried-1.js" integrity="${integrity}"></script>`;
  const page = (/** @type {string} */ scripts) => `<head>${scripts}</head><app-root><p>a</p></app-root>`;
  const judge = renderedBy(`<head>${map}${entry}</head><app-root></app-root>`, report);

  assert.equal(judge(page(map + rules + entry)), null);
  for (const scripts of [map + entry, map + entry + rules, map + rules.replace(integrity, 'sha384-other') + entry]) {
    assert.equal(judge(page(scripts)), "its scripts are not the build's", scripts);
  }
});

void test('an element keeps its attributes, its own text and whether it is empty', () => {
  const elements = elementsOf('<app-root class="a"></app-root><p>one<b>two</b>three</p>').filter(({ tagName }) =>
    ['app-root', 'p'].includes(tagName),
  );
  assert.deepEqual(
    elements.map(({ tagName, attributes, text, empty }) => [tagName, [...attributes], text, empty]),
    [
      ['app-root', [['class', 'a']], '', true],
      ['p', [], 'onethree', false],
    ],
  );
});
