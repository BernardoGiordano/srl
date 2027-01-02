# ADR-0125: A failure in the page reaches the terminal

- Status: accepted
- Date: 2026-10-06
- Affects: `cli/dev/update-client.js`, `cli/dev/updates.mjs`, `cli/diagnostics/index.mjs`, `cli/diagnostics/catalog.mjs`, `source/lib/core/application/runtime.js`, `source/lib/core/template/expression.js`, `docs/guide/startup.md`

## Context

A failed startup leaves a blank page and a line in the browser console. So does a lazy route whose module is missing. A template that reads a name the component lacks renders `undefined` without a word. A developer has to open the console to learn any of it, and an agent in the terminal can't.

Two alternatives lost.

- A headless browser started by `srl serve` would load every route of every application on each save, and it would put a browser in the CLI's dependencies.
- Printing the browser console through a debugging protocol ties the server to one engine and carries no codes.

## Decision

`srl serve` injects two scripts, and the page posts each failure to `/__updates/diagnostics` once.

- A classic script first in the head queues every `error` and `unhandledrejection` event, so a failure while the entry module evaluates is kept. The update client drains the queue.
- A diagnostic carries the deepest catalogued code in the error's `cause` chain. The innermost error names the problem, and the outer ones name where it surfaced. An error with no code is `runtime/uncaught`, and a failed dynamic import is `runtime/module-load`.
- The server refuses a body that is not a diagnostic, maps the URL to the file behind it and prints one line. ADR-0131 says who may post and how the text is escaped.
- The template evaluator calls a reporter when nothing answers a name. None is installed by default, so a production page pays one map lookup on that path. The update client installs one through `reportUnknownNames`, which is public, so a suite can install its own.
- A panel in the page lists each error. It is built with DOM calls and a constructed stylesheet, so a page with Trusted Types or a strict `style-src` still shows it.

## Consequences

- Only `srl serve` and servers built on `cli/dev/updates.mjs` relay failures.
- Most runtime errors are plain `Error`s, so they arrive as `runtime/uncaught` with their message and place.
- A startup error's place is the line in the library that threw it. Its message names the step and the cause.
- Reopen this if an engine reports module failures in a way the client can't tell apart, or if development needs failures from a page nobody has open.
