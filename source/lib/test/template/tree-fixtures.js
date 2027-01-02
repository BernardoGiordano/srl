/**
 * Template sources and the tree a reader must build from each. The browser suite reads
 * them through dom-tree.js and the Node suite through parse5, so both adapters answer
 * to one table. `parse5` names the tree parse5 builds where it differs. ADR-0146.
 *
 * The module imports nothing, so Node loads it by path.
 */

/** @import { TemplateNode } from '@core/template/types.js' */

/**
 * @param {string} tag
 * @param {[string, string][]} attributes
 * @param {TemplateNode[]} [children]
 * @returns {TemplateNode}
 */
function element(tag, attributes, children = []) {
  return {
    kind: 'element',
    tag,
    attributes: attributes.map(([name, value]) => ({ name, value })),
    children,
  };
}

/**
 * @param {string} value
 * @returns {TemplateNode}
 */
function text(value) {
  return { kind: 'text', value };
}

/** @type {{ name: string, source: string, nodes: TemplateNode[], parse5?: TemplateNode[] }[]} */
export const TREE_FIXTURES = [
  {
    name: 'an interpolation that looks like a tag stays one placeholder',
    source: '<p title="{{ a > b }}">{{ a < b }}</p>',
    nodes: [element('p', [['title', '⟦0⟧']], [text('⟦1⟧')])],
  },
  {
    name: 'comments are dropped and the text around them stays apart',
    source: '<p>a<!-- note -->b</p>',
    nodes: [element('p', [], [text('a'), text('b')])],
  },
  {
    name: 'entities are decoded',
    source: '<p title="a &amp; b">x&nbsp;y</p>',
    nodes: [element('p', [['title', 'a & b']], [text('x y')])],
  },
  {
    name: "a template's children are its content",
    source: '<ui-list><template *fragment="row(item)"><b>{{ item }}</b></template></ui-list>',
    nodes: [
      element('ui-list', [], [
        element('template', [['*fragment', 'row(item)']], [element('b', [], [text('⟦0⟧')])]),
      ]),
    ],
  },
  {
    name: 'SVG names keep their camel case',
    source: '<svg viewBox="0 0 1 1"><foreignObject><p>x</p></foreignObject></svg>',
    nodes: [
      element('svg', [['viewBox', '0 0 1 1']], [
        element('foreignObject', [], [element('p', [], [text('x')])]),
      ]),
    ],
  },
  {
    name: 'a namespaced attribute keeps its prefix',
    source: '<svg><use xlink:href="#icon"></use></svg>',
    nodes: [element('svg', [], [element('use', [['xlink:href', '#icon']])])],
  },
  {
    name: 'the parser implies a tbody',
    source: '<table><tr><td>1</td></tr></table>',
    nodes: [
      element('table', [], [element('tbody', [], [element('tr', [], [element('td', [], [text('1')])])])]),
    ],
  },
  {
    name: 'text inside a table is fostered out of it',
    source: '<table>x<tr><td>1</td></tr></table>',
    nodes: [
      text('x'),
      element('table', [], [element('tbody', [], [element('tr', [], [element('td', [], [text('1')])])])]),
    ],
  },
  {
    name: 'a slash does not close a custom element',
    source: '<ui-icon /><b>x</b>',
    nodes: [element('ui-icon', [], [element('b', [], [text('x')])])],
  },
  {
    name: 'a repeated attribute keeps its first value',
    source: '<p id="a" id="b"></p>',
    nodes: [element('p', [['id', 'a']])],
  },
  {
    name: 'a select keeps a button, except under parse5 6',
    source: '<select><button>x</button><option>A</option></select>',
    nodes: [element('select', [], [element('button', [], [text('x')]), element('option', [], [text('A')])])],
    parse5: [element('select', [], [text('x'), element('option', [], [text('A')])])],
  },
];
