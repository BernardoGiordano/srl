# ADR-0137: The dev server fills the Tailwind input from `app.css`

- Status: accepted
- Date: 2026-10-09
- Affects: `cli/dev/tailwind-source.mjs`, `cli/dev/serve.mjs`, `cli/scaffold/application.mjs`

## Context

Development compiles Tailwind in the page from `<style type="text/tailwindcss">` blocks. The build compiles `src/app.css` with the Tailwind CLI. The browser compiler can't follow an `@import` to a file, so an application would write its theme, custom variants and base rules in both places, and the two would drift.

Two alternatives lost.

- Linking the compiled `app.css` in development needs a Tailwind watch process beside `srl serve`. The page would also stop compiling classes added in the browser.
- Teaching the browser compiler to load files changes vendored bytes that the pin table answers for.

## Decision

An empty Tailwind block names its stylesheet, and `srl serve` fills the block when it sends the entry document. The file on disk keeps the empty block, and the build removes it.

```html
<style type="text/tailwindcss" data-source="src/app.css"></style>
```

- The stylesheet has to be inside the application directory.
- A relative import inside the application is inlined in place, and a cycle stops.
- `@import 'tailwindcss'` is dropped, whatever follows it. The browser compiler adds it to an input with no import, and Chrome's preload scanner would otherwise request `/tailwindcss` from the raw block.
- Any other import is dropped, because `index.html` links what the page needs from the library.
- `@source` with a path is dropped, because the browser compiler scans the page. `@source inline(…)` stays.

## Consequences

- One file styles both development and the build.
- Editing `app.css` reloads the page, because no `<link>` names it.
- A stylesheet that imports a package by bare name loses that import in development.
- Reopen this if the browser compiler learns to import files.
