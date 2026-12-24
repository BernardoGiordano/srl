# ADR-0157: A route writes the document's head

- Status: accepted
- Date: 2026-12-21
- Affects: `source/lib/core/navigation/head.js`, `source/lib/core/navigation/router.js`, `source/lib/core/navigation/types.d.ts`, `cli/delivery/prerender.mjs`, `cli/delivery/document-head.mjs`

## Context

The prerender replaced only `<app-root>`, so every document left the build with the
fallback's `<title>` and description (ADR-0148, ADR-0153). A crawler and a link preview
read the same title on every URL. Client navigation never changed `document.title`
either, so the tab kept one title and a screen reader heard no page change.

santella.dev rewrote each head in Python, with regular expressions over the built
document and one database query per URL. The head came from the database and the page
from the API, so the two could disagree, and every site without its own backend had no
way to write a head at all.

Seven alternatives lost.

- **A `title` string on the route, as Angular's.** A title usually comes from the data
  the route resolved, and Angular needs a `TitleStrategy` and the `Meta` service for
  that. A function of the level's data covers both in one place.
- **Keep the previous title when no level names one,** as Angular's
  `DefaultTitleStrategy` does. A visitor who navigates to a page would read another
  head than a visitor who loads it.
- **Declare the defaults only in code.** The fallback already holds them, and it still
  answers every URL with no document of its own.
- **Keep the fallback's tags in a `<template>` in the head.** One attribute per element
  keeps each fallback value beside the element that replaced it.
- **Run the head as an effect, so a title follows its signals.** It would change the head
  outside a navigation, and a head that throws there has nobody to fail.
- **Copy the live `document.head` into the document.** It holds what the runtime and
  Chrome add, such as the element defaults' `<style>` (ADR-0119).
- **Leave screen readers to notice the new title.** They generally don't announce a
  title that changes without a page load.

## Decision

A route may declare `head`, an object or a function of its level. The function receives
`route`, `params`, `data`, `pathname` and `query`, and returns a `title` and a list of
`<meta>` tags, each named by `name` or by `property`.

- The router runs every level's head after the resolvers and before anything is
  published. A head that throws, or returns a tag named twice or not at all, fails the
  navigation, which rolls back.
- A retained level that resolved nothing gets the data it holds.
- The heads merge root first. A deeper level wins the title and any `<meta>` with the
  same name or property.
- `head.js` writes the merged head when the navigation commits. It takes the fallback's
  element of the same name, or adds one. A title or `<meta>` no level names shows what
  the fallback says.
- Each written element carries `data-srl-head`, whose value is the fallback's for that
  tag, or empty when the fallback has none. A navigation reads the fallback's value
  from there, so a prerendered document can give it back.
- A navigation after the entry one that changes the title writes it into an
  `<x-route-announcer>`, a hidden `aria-live="assertive"` region the router adds to the
  body at its entry navigation and removes when it stops.
- The prerender reads every marked element back from the live head. It admits a
  `<title>` and a `<meta>` with `name`, `property`, `content` and the mark, and fails the
  route on anything else.
- `withRouteHead` puts each read element in place of the fallback's element of the same
  name. A new one follows the fallback's last title or `<meta>`, ahead of the inlined
  stylesheet.
- `head` on a redirect fails when attaching, because a redirect never commits.

This extends ADR-0153, which gave each document its own hints and stylesheet and left
its title and description as the fallback's.

## Consequences

- A crawler and a link preview read each route's own title and tags without running the
  page.
- A visitor who navigates to a URL and one who loads it read the same head.
- A head reads a signal's value once per navigation, so an edit shows in the title at
  the next navigation.
- The prerender serves the page from a local origin, so an absolute URL in a head, such
  as `og:url` or `og:image`, must come from the application's own idea of its origin.
- A URL with no document still answers with the fallback's head until the page runs.
- A head that reads the visitor's language writes it after takeover, while the document
  holds the build's language (ADR-0153).
- The head writes only titles and `<meta>`. Reopen this when a route needs a
  `<link rel="canonical">`, alternates per language or structured data.
