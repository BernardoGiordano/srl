import { assert } from '../harness.js';
import { domTree } from '@core/template/dom-tree.js';
import { readTemplate } from '@core/template/reader.js';
import { TREE_FIXTURES } from './tree-fixtures.js';

/**
 * The browser half of the adapter contract. cli/test/template-compiler.test.mjs reads
 * the same fixtures through parse5. ADR-0146.
 */
describe('template tree', () => {
  for (const fixture of TREE_FIXTURES) {
    it(`reads through the browser parser: ${fixture.name}`, () => {
      assert.equal(
        JSON.stringify(readTemplate(fixture.source, domTree).nodes),
        JSON.stringify(fixture.nodes),
      );
    });
  }
});
