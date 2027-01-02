# ADR-0070: A production template is minified, and the minified bytes are proved equivalent

- Status: accepted
- Date: 2026-08-26
- Affects: `cli/delivery/template-html.mjs`, `cli/delivery/build.mjs`

## Context

A component's template is authored HTML, indented and commented for its reader. The runtime
compiler drops the comments and needs none of the indentation, so a visitor downloads both
for nothing. They are about a third of the markup.

Development serves the authored bytes. No developer looks at the minified ones, so a greedy
transform would be a rendering bug that appears only in the artifact.

## Decision

The artifact build minifies a template and proves the result equivalent to its source before
it emits it.

- The transform drops comments, collapses each run of ASCII whitespace in text to one space,
  collapses `class` as the token list it is, and trims the template's own edges.
- It never removes a run of whitespace, because `a<span> </span>b` and `a<span></span>b` are
  two different renderings.
- It leaves a subtree alone when the markup says that whitespace matters there. That is
  `pre`, `textarea`, `script`, `style`, an inline `white-space` that keeps it, or a Tailwind
  `whitespace-pre*` class.
- `templateShape` reduces markup to what the compiler reads, which is every element with its
  attributes and every text run. `minifyTemplate` throws when source and output disagree,
  and names the node that differs.
- The proof runs inside the transform, so no caller can take the bytes without it.
- A template ships as authored when parse5 drops one of its start tags. Source and output
  then lose the same element, so the proof can't see the loss (ADR-0132).
- A template is hash-named after the bytes that are served, so its URL changes when they do.
- parse5 owns HTML syntax, as it does for `index.html`
  ([ADR-0080](0080-the-entry-document-names-the-graph.md)).
- `srl templates`, the optional bundle for a deployment without a build, writes authored
  bytes, because nothing verifies its output.

## Consequences

- A transform that deletes a node, reorders one, drops an attribute or eats the one space
  between two words fails the build and names the template.
- The build can't see a stylesheet. An element that only a class of the application makes
  preformatted has its whitespace collapsed. `<pre>` or an inline `white-space` keeps it.
