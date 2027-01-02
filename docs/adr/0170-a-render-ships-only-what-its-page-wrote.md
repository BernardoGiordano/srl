# ADR-0170: A render ships only what its page wrote

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/delivery/read-back.mjs`, `cli/delivery/page-render.mjs`, `cli/delivery/chrome-renderer.mjs`, `cli/server/worker.mjs`, `cli/server/dom.mjs`, `cli/test/read-back.test.mjs`

## Context

A page becomes a document through `outerHTML`, in Chrome and in Node alike. HTML escapes
most text there. It writes a comment as it is, and the text of a `<style>` and seven other
elements. So `document.createComment('--><img src=x>')` is a comment in the page and an
image in the document.

An application that put a visitor's text in such a node would ship it as elements, and a
prerendered page would ship it to everybody. The policy stops a script there. It doesn't
stop a form, a link or an overlay. The template dialect refuses a binding in these elements,
so it takes imperative code or a third-party element.

The parser decides what a text turns into, and it has many rules. A `<title>` holds only
text in HTML and may hold a comment in an `<svg>`. A `<table>` ends the `<svg>` around it.
Chrome 159 reads a `<title>` inside a `<select>`, and older rules drop its tag. A browser
without scripts reads a `<noscript>` as markup.

Seven alternatives lost.

- Refusing a comment that holds `-->` and a `<style>` that holds `</style` is a second,
  partial parser. The `<table>` and the `<select>` above each get past it.
- Parsing the render, writing it again and comparing the HTML misses a case. The comment
  `--><img src="x"><!--` reads as a comment, an image and a comment, which are written as
  the same HTML.
- Comparing the two trees would fail pages that hurt nobody. The parser adds a `<tbody>` to
  a table, ends a `<p>` at a `<div>` and drops a `<form>` inside a `<form>`.
- Escaping or dropping the text would make the document differ from the page in silence, and
  no escape exists for a comment.
- Parsing in the page doesn't work. A policy that requires Trusted Types refuses it, Node
  has no parser there, and each renderer would have a rule of its own.
- Parsing every render costs a server up to a third more CPU for each page.
- A warning beside a shipped document comes too late. Nobody reads it before the first
  visitor arrives.

## Decision

A render is admitted when the parser reads each tag, text and comment back as the page wrote
it. `admitCapture` decides it for both renderers (ADR-0166).

- `nodesWritten` runs where the page is. It lists the nodes the page holds in the order HTML
  writes them, with the length of each text. A `<template>` counts with its content.
- `misread` parses the render with parse5 and lists what the tokenizer gives. The first node
  that differs is the one the error names.
- The tags may build another tree. A `<tbody>` more or a `<form>` less adds nothing the page
  didn't write, so it is neither an error nor a warning. The live page draws its own tree
  again.
- A comment or an element inside a `<style>` or a `<textarea>` counts as text, because a
  document shows it as text. lit puts its markers there.
- A render with a `<noscript>` is read twice, as a browser with scripts reads it and as one
  without. One with an element of text inside a `<select>` is read by the old rules and by
  the new ones.
- A `<template shadowrootmode>` is refused. It is inert in the page, and the parser makes a
  live shadow root of it. A `<plaintext>` is refused because nothing ends it.
- A page without a `<template>`, an element of text or a comment with a `>` in it isn't
  parsed. The tokenizer finds only tags, whole comments and escaped text there. Most pages
  are like that.

What each caller does is what it does for any page that fails.

| Caller | Answer |
|---|---|
| `srl build --prerender` | The build fails, and names the route and the node. |
| `srl prerender` | The route keeps its old document, and the command exits non-zero. |
| `createRenderer` | The fallback with a 500. The log names the node, and the response doesn't (ADR-0163). |

- The error names the node by its place, such as `a comment in the <p> of <blog-note>`, and
  never quotes it, because it can hold a visitor's data.
- The head and the attributes of `<html>` don't pass through here. The build writes them
  from names and values, and escapes each value.
- The server's DOM reads a `<noscript>` inside a template as elements, as Chrome does.
  Otherwise a static one would look like text that turns into markup.

## Consequences

- The walk costs about 3 ms for 1 MB of markup. A page of that size that has to be parsed
  costs about 45 ms more.
- An application that prints harmless text with a `-->` in a comment doesn't build.
- A `<noframes>` with markup in it fails though a browser reads it as text, because parse5 6
  reads it as markup. So does a text with a `<` in a `<style>` inside a `<select>`, which
  older browsers read as markup.
- The parser is a class inside parse5, loaded by its path. `cli/package.json` pins the
  version, and a newer one exports the class.
- A change to the walk needs more than the suite. Random trees with hostile text, read back
  by Chrome, Firefox and WebKit, found holes that every written case had missed.
- Reopen this if browsers read a new element as text, or if HTML gets an escape for a
  comment.
