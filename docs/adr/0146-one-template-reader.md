# ADR-0146: One template reader

- Status: accepted
- Date: 2026-12-11
- Affects: `source/lib/core/template/reader.js`, `source/lib/core/template/compiler.js`, `source/lib/core/template/dom-tree.js`, `source/lib/core/template/template.js`, `source/lib/core/template/security.js`, `source/lib/core/template/expression.js`, `cli/checks/template-tree.mjs`, `cli/checks/template-check.mjs`, `cli/delivery/template-html.mjs`

## Context

Three modules read template markup, each in its own way.

- The runtime compiler parsed with a `<template>` and walked DOM nodes. It imported
  lit, so only a browser could compile a template.
- The minifier parsed with parse5. Its `{{ }}` lift was a copy of the compiler's,
  kept in step by a comment.
- The checker scanned markup by hand and skipped `{{ }}` its own way. It disagreed
  with the HTML parser wherever the parser restructures markup, such as `/>` on a
  custom element, an implied `<tbody>` or text fostered out of a table. It
  type-checked trees the browser never builds.

A renderer in Node would have been a fourth reader.

Four alternatives lost.

- **Share only the lift.** The checker would still read a different tree from the
  one the browser builds.
- **One walk for the compiler and the checker.** The compiler throws at the first
  error. The checker emits TypeScript and reports every problem with an offset. One
  walk would serve one of them badly, so they share the tree and keep their walks.
- **The minifier's proof compares compiled output.** Compiled strings join text and
  markup, so a whitespace rule there can't tell `<pre>` text from the rest.
- **Upgrade parse5 to remove the `<select>` divergence.** ADR-0132 keeps the upgrade a
  decision of its own.

## Decision

`reader.js` lifts every `{{ }}` into a numbered placeholder and hands the rest to a
tree adapter. The tree holds elements and text. Comments are dropped. A tag reads as
the DOM's `localName` and an attribute as its qualified name with a decoded value. A
`<template>`'s content is its children.

- Two adapters build the tree. `dom-tree.js` uses the browser's `<template>` and owns
  the Trusted Types policy that feeds it. `cli/checks/template-tree.mjs` uses parse5.
  Asked for positions, the parse5 adapter adds each element's offset and the written
  bytes and offset of each value and text node.
- `compiler.js` walks the tree into strings and holes, which stay data. It refuses
  every markup error and parses every expression. It imports nothing that touches
  the DOM or lit, so Node loads it. `security.js` imports `dialect.js` by a relative
  path for the same reason.
- `template.js` links each hole to a lit evaluator and its sanitizer. Expression
  names are refused there, because `expression.js` resolves them.
- The minifier lifts through `reader.js` and proves its output by comparing the
  trees the parse5 adapter reads from source and output, expressions included.
- The checker's `parseTemplate` reads through the parse5 adapter. It lowercases names
  and keeps written bytes, so offsets index the file.
- `source/lib/test/template/tree-fixtures.js` is one table both adapters must read
  alike. The browser suite reads it through `<template>` and the Node suite through
  parse5. parse5 6 drops a `<button>` inside `<select>` that Chrome keeps, and the
  table records that as the one difference.

## Consequences

- The lift rule lives in one module.
- The checker sees the tree the browser builds. On the 59 templates in the repository
  the elements, attributes, text and offsets match the hand scanner's.
- Node compiles a template, and the compiler's tests run there without Chrome.
- A renderer in Node still needs a linker without lit, and sanitizers without the DOM,
  because `sanitizeHtml` parses with a `<template>`.
- A compile takes two passes, the walk and the link. Each template compiles once.
- The checker reads written values and the compiler decoded ones, so an entity inside
  a binding expression still reads differently in the two.
- Upgrading parse5 removes the `parse5` entry from the fixture table.
