# ADR-0140: A pipe is a call

- Status: accepted
- Date: 2026-10-12
- Affects: `source/lib/core/template/expression-parser.js`, `cli/message-catalog/index.mjs`, `tools/checks/dialect-reference.mjs`

## Context

Angular templates format values with pipes, as in `{{ created | date:'short' }}`, and a ported
application has one at almost every formatted value. Template globals such as `dt` and `cur`
and public component methods already do what a pipe does. Only the spelling is missing. Lit has
no pipe to borrow, because a Lit template holds JavaScript, where `|` is bitwise OR.

Three alternatives lost.

- Refusing `|` makes every port rewrite every pipe by hand. A chain such as
  `{{ note | trim | truncate:40 }}` becomes `{{ truncate(trim(note), 40) }}`, which reads inside
  out.
- A pipe registry, as Angular's `@Pipe`, declares a class with a purity flag. Angular needs the
  flag because change detection re-runs every binding on every pass. A binding here re-runs only
  when a signal it read changes. A registry would also give the evaluator, the checker and the
  language server a second kind of name to resolve.
- A `pipe` node in the expression tree needs a case in the evaluator, in the checker's type
  emitter and in the message catalog, for a node that behaves exactly like a call.

## Decision

The parser reads a pipe and builds the call it stands for. Nothing after the parser knows pipes
exist.

- `value | name:a:b` is the call `name(value, a, b)`, and `a | f | g` is `g(f(a))`.
- The pipe name is a bare identifier that resolves like any other name. A method keeps the
  component as its receiver.
- A pipe binds looser than every other operator, and each argument is parsed as a conditional.
  A conditional's branch takes a pipe only in parentheses.
- An event binding refuses a pipe with `templates/expression-syntax`, as Angular's action
  expressions do. A handler calls the function.
- The message catalog places a finding on the key, whether the key comes after `t` or before it,
  as in `'orders.title' | t`.

The [template guide](../guide/templates.md#pipes) shows the syntax.

## Consequences

- One call has two spellings, and the checker treats them the same.
- `a | p ? b : c` is a syntax error, because the pipe's argument list ends before `?`. Write
  `(a | p) ? b : c`.
- Reopen this if a quick fix needs a diagnostic code of its own for a pipe in an event binding.
- Reopen this if a pipe needs state that a function cannot hold, such as an asynchronous value.
  `resource()` covers that case.
