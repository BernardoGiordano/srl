# ADR-0142: The palette writes each colour once

- Status: accepted
- Date: 2026-10-28
- Affects: `source/components/theme-default.css`, `example/src/brand.css`

## Context

A dark palette has to apply under the system preference and under an explicit choice. A selector
cannot join a media query to an attribute, so a palette built on `prefers-color-scheme` and
`[data-theme='dark']` writes every dark value twice. That shape also misses a registered theme
with `colorScheme: 'dark'`, which matches neither block and keeps the light value of every token
it does not list.

Two alternatives lost.

- A generator could write the dark copies. The palette is linked and served as written, and
  nothing builds it in development.
- `registerTheme` could carry the dark palette. Its tokens arrive only once JavaScript runs, so
  the first paint would be light on a dark system.

## Decision

The palette is one `:root` block. A token whose light and dark values differ is a `light-dark()`
pair, and a token with one value for both schemes is written once. `:root` sets
`color-scheme: light dark`, which follows the system while no theme is chosen.
`[data-theme='light']` and `[data-theme='dark']` set only `color-scheme`.

Each element resolves a pair by its own used `color-scheme`. The theme controller writes that
inline, so a registered theme takes the arm of its own `colorScheme` for every token it does not
list. `[data-theme='dark']` on a subtree darkens that subtree.

## Consequences

- `light-dark()` needs Chrome 123, Firefox 120 or Safari 17.5. A browser without it leaves every
  paired token unset, which is a visible failure.
- `light-dark()` takes colours only. A gradient pairs each of its colour stops. A token whose
  non-colour part differs between schemes would need a block of its own, and would reopen this.
- A script that reads a token through `getPropertyValue` gets the `light-dark()` text. It reads
  the colour from a computed style instead.
- An application palette may keep the two-block shape, because the controller writes both the
  attribute and the scheme.
