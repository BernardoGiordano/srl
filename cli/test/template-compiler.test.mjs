import assert from 'node:assert/strict';
import test from 'node:test';

import { compileTree } from '@srljs/core/lib/core/template/compiler.js';
import { liftInterpolations, sourceOffset } from '@srljs/core/lib/core/template/reader.js';
import { readTemplateTree } from '../checks/template-tree.mjs';
import { TREE_FIXTURES } from '../../source/lib/test/template/tree-fixtures.js';

/**
 * The runtime compiler's walk, run in Node through parse5. The browser suite reads the
 * same fixtures through `<template>`. ADR-0146.
 */

/** @param {string} source @param {string} [owner] */
const compile = (source, owner) => compileTree(readTemplateTree(source), 'test', owner);

for (const fixture of TREE_FIXTURES) {
  void test(`parse5 reads the shared fixture: ${fixture.name}`, () => {
    assert.deepEqual(readTemplateTree(fixture.source).nodes, fixture.parse5 ?? fixture.nodes);
  });
}

void test('Node compiles a template to strings and holes', () => {
  const body = compile('<p class="card" [class.on]="on" (click)="open($event)">{{ name }}</p>');
  assert.deepEqual(body.strings, ['<p @click=', ' class="', '">', '</p>']);
  assert.deepEqual(
    body.holes.map((hole) => hole.kind),
    ['event', 'merged', 'text'],
  );
  const merged = body.holes[1];
  assert.equal(merged?.kind, 'merged');
  if (merged?.kind === 'merged') assert.deepEqual(merged.statics, ['card']);
});

void test('structural directives compile to nested bodies', () => {
  const body = compile(
    '<ul><li *for="row of rows; key: row.id">{{ row.name }}</li></ul>' +
      '<p *if="a">A</p> <p *else *if="b">B</p> <p *else>C</p>',
  );
  const [loop, branch] = body.holes;
  assert.equal(loop?.kind, 'for');
  if (loop?.kind === 'for') {
    assert.equal(loop.alias, 'row');
    assert.equal(loop.key?.source, 'row.id');
    assert.deepEqual(loop.row.strings, ['<li>', '</li>']);
  }
  assert.equal(branch?.kind, 'if');
  if (branch?.kind === 'if') {
    assert.equal(branch.alternate?.kind, 'if');
    if (branch.alternate?.kind === 'if') assert.equal(branch.alternate.alternate?.kind, 'else');
  }
  // The whitespace between the branches went with them.
  assert.deepEqual(body.strings, ['<ul>', '</ul>', '']);
});

void test('an owner tag is stamped on every element', () => {
  assert.deepEqual(compile('<p><b>x</b></p>', 'app-card').strings, [
    '<p data-ui-owner="app-card"><b data-ui-owner="app-card">x</b></p>',
  ]);
});

void test('Node refuses what the browser refuses', () => {
  /** @type {[string, RegExp][]} */
  const refused = [
    ['<script></script>', /markup only/u],
    ['<p *for="x of xs" *if="x">a</p>', /both \*for and \*if/u],
    ['<p *else>a</p>', /has no \*if/u],
    ['<button onclick="go()"></button>', /inline event handler/u],
    ['<button [.onclick]="go"></button>', /event property/u],
    ['<style>p { color: {{ tone }} }</style>', /CSS for the whole page/u],
    ['<p>{{ rows + }}</p>', /test/u],
    ['<template><p>x</p></template>', /has no \*fragment/u],
  ];
  for (const [source, message] of refused) assert.throws(() => compile(source), message, source);
});

void test('the lift maps every prepared offset back to the source', () => {
  const lifted = liftInterpolations('a{{ x }}b{{y}}c');
  assert.equal(lifted.prepared, 'a⟦0⟧b⟦1⟧c');
  assert.deepEqual(lifted.expressions, [' x ', 'y']);
  assert.equal(sourceOffset(lifted, 0), 0);
  assert.equal(sourceOffset(lifted, 1), 1);
  assert.equal(sourceOffset(lifted, 2), 1);
  assert.equal(sourceOffset(lifted, 4), 8);
  assert.equal(sourceOffset(lifted, 8), 14);
});

void test('positions point at the written bytes', () => {
  const source = '<p title="a &amp; {{ b }}">&nbsp;{{ c }}</p>';
  const [paragraph] = readTemplateTree(source, { positions: true }).nodes;
  assert.equal(paragraph?.kind, 'element');
  if (paragraph?.kind !== 'element') return;
  assert.equal(paragraph.at, 0);
  assert.deepEqual(paragraph.attributes[0]?.source, { text: 'a &amp; {{ b }}', at: 10 });
  assert.deepEqual(paragraph.children[0], {
    kind: 'text',
    value: ' ⟦1⟧',
    source: { text: '&nbsp;{{ c }}', at: 27 },
  });
});

void test('an unterminated start tag names the template', () => {
  assert.throws(() => readTemplateTree('<p class="x', { positions: true, where: 'page.html' }), /page\.html: unterminated/u);
});
