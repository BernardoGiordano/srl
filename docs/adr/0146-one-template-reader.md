# ADR-0146: One template reader

- Status: accepted
- Date: 2026-12-11
- Affects: `source/lib/core/template/reader.js`, `source/lib/core/template/compiler.js`, `source/lib/core/template/dom-tree.js`, `source/lib/core/template/template.js`, `source/lib/core/template/security.js`, `source/lib/core/template/expression.js`, `cli/checks/template-tree.mjs`, `cli/checks/template-check.mjs`, `cli/delivery/template-html.mjs`

## Context

The runtime compiler, the minifier and the checker all read template markup. Three readers
would skip `{{ }}` in three ways. A checker that scans markup by hand also disagrees with
the HTML parser wherever that restructures markup, such as `/>` on a custom element, an
implied `<tbody>` or text fostered out of a table. It would type-check trees the browser
never builds.

Four alternatives lost.

- Sharing only the lift of `{{ }}` would leave the checker with a different tree from the
  one the browser builds.
- One walk can't serve both the compiler and the checker. The compiler throws at the first
  error, and the checker emits TypeScript and reports every problem with an offset. They
  share the tree and keep their walks.
- The minifier's proof can't compare compiled output. Compiled strings join text and markup,
  so a whitespace rule there can't tell `<pre>` text from the rest.
- An upgrade of parse5 would remove the `<select>` difference, and ADR-0132 keeps that
  upgrade a decision of its own.

## Decision

`reader.js` lifts every `{{ }}` into a numbered placeholder and hands the rest to a tree
adapter. The tree holds elements and text. Comments are dropped. A tag reads as the DOM's
`localName` and an attribute as its qualified name with a decoded value. A `<template>`'s
content is its children.

- Two adapters build the tree. `dom-tree.js` uses the browser's `<template>` and owns the
  Trusted Types policy that feeds it. `cli/checks/template-tree.mjs` uses parse5. Asked for
  positions, it adds each element's offset and the written bytes and offset of each value
  and text node.
- `compiler.js` walks the tree into strings and holes, which stay data. It refuses every
  markup error and parses every expression. It imports nothing that touches the DOM or lit,
  so Node loads it. `security.js` imports `dialect.js` by a relative path for the same
  reason.
- `template.js` links each hole to a lit evaluator and its sanitizer. Expression names are
  refused there, because `expression.js` resolves them.
- The minifier lifts through `reader.js` and proves its output by comparing the trees the
  parse5 adapter reads from source and output, expressions included.
- The checker's `parseTemplate` reads through the parse5 adapter. It lowercases names and
  keeps written bytes, so offsets index the file.
- `source/lib/test/template/tree-fixtures.js` is one table both adapters must read alike.
  parse5 6 drops a `<button>` inside `<select>` that a current browser keeps, and the table
  records that as the one difference.

## Consequences

- The lift rule lives in one module, and the checker sees the tree the browser builds.
- Node compiles a template without a browser. To render one it also needs a DOM, which
  `cli/server/` provides (ADR-0162).
- A compile takes two passes, the walk and the link. Each template compiles once.
- The checker reads written values and the compiler decoded ones, so an entity inside a
  binding expression reads differently in the two.
- An upgrade of parse5 removes the `parse5` entry from the fixture table.
