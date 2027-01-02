# ADR-0157: A route writes the document's head

- Status: accepted
- Date: 2026-12-21
- Affects: `source/lib/core/navigation/head.js`, `source/lib/core/navigation/router.js`, `source/lib/core/navigation/types.d.ts`, `cli/delivery/page-render.mjs`, `cli/delivery/prerender.mjs`, `cli/delivery/document-head.mjs`

## Context

A crawler and a link preview read the head without running the page, so each document needs the
title and tags of its own route. A client navigation has to leave the same head, and a screen
reader has to hear that the page changed.

Seven alternatives lost.

- A `title` string on the route, as Angular's, can't name the data the route resolved. Angular
  needs a `TitleStrategy` and the `Meta` service for that.
- Keeping the previous title when no level names one, as Angular's `DefaultTitleStrategy` does,
  gives a visitor who navigates to a page another head than one who loads it.
- Defaults declared only in code would repeat the fallback document, which still answers every
  URL with no document of its own.
- A `<template>` in the head could hold the fallback's tags. One attribute per element keeps each
  fallback value beside the element that replaced it.
- An effect would let a title follow its signals. It would also change the head outside a
  navigation, and a head that throws there has nobody to fail.
- A copy of the live `document.head` holds what the runtime and Chrome add, such as the element
  defaults' `<style>` (ADR-0119).
- Screen readers generally don't announce a title that changes without a page load, so leaving
  them to notice is no answer.

## Decision

A route may declare `head`, an object or a function of its level. It gives a `title` and a list
of `<meta>` tags, each named by `name` or by `property`.

- The router runs every level's head after the resolvers and before anything is published. A head
  that throws, or a tag named by both or by neither, fails the navigation, which rolls back.
- A retained level that resolved nothing gets the data it holds.
- `head.js` merges the heads root first and writes the result when the navigation commits. A
  deeper level wins, and a tag no level names shows what the fallback says.
- Each written element carries `data-srl-head`, whose value is the fallback's for that tag, or
  empty when the fallback has none. A navigation reads it back from there, so a prerendered
  document can give the fallback's head back too.
- A navigation after the entry one that changes the title writes it into `<x-route-announcer>`, a
  hidden `aria-live="assertive"` region. The router adds the region at its entry navigation,
  because a region added together with its text may go unheard.
- A prerender reads every marked element from the live head. It admits a `<title>` and a `<meta>`
  with `name`, `property`, `content` and the mark, and fails the route on anything else, because
  the document carries them to every visitor.
- `withRouteHead` puts each of them in place of the fallback's element of the same name. A new one
  follows the fallback's last title or `<meta>`, ahead of the inlined stylesheet.

## Consequences

- A head reads a signal's value once per navigation, so an edit shows in the title at the next
  navigation.
- A URL with no document answers with the fallback's head until the page runs.
- A head that reads the visitor's language writes it after takeover, while the document holds the
  build's language (ADR-0153).
- Reopen this when a route needs a `<link rel="canonical">`, alternates per language or structured
  data, because the head writes only titles and `<meta>`.
