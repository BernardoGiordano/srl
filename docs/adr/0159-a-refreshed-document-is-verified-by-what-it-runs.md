# ADR-0159: A refreshed document is verified by what it runs

- Status: accepted
- Date: 2026-12-24
- Affects: `cli/delivery/verify-http.mjs`, `cli/delivery/document-reader.mjs`, `cli/delivery/build.mjs`, `cli/bin/srl.mjs`

## Context

`verify-http` compares every served file with the digest its report records. `srl
prerender` writes a route's document again after the build (ADR-0151), and the artifact
is only read, so the report never learns the new bytes. A host that refreshes failed the
check after its first edit, and nothing else checked a live origin.

Four alternatives lost.

- **Write the new digests somewhere the check can read.** The file would sit on the
  server that is being checked, so whoever changed a document could change its digest.
- **Render each route again and compare.** Lit names its markers at random and the data
  moves on, so two renders of one route differ.
- **Skip every route document.** A document of the previous build would pass, and its
  import map names files the deploy deleted.
- **Admit a refreshed document without a flag.** Most hosts never refresh, and there a
  document that differs is an error.

The build had the opposite fault. It searched each document's HTML for `/src/`, `/lib/`
and five other marks of a development document, so a page that wrote about its own
source failed the build. The home page `srl new` writes does. A refresh accepted the same
text, so an edit that went live broke the next deploy.

## Decision

`srl verify-http <artifact-dir> <origin> --refreshed` admits a route's document whose
bytes differ when the same build could have rendered it.

- Its `<script>` elements are the fallback's, by attribute and text. They hold the import
  map, so a document of another build fails, and so does an added script.
- Each `modulepreload` carries the pin the report records for that file.
- Its `<app-root>` holds a render, so the fallback in its place fails.
- The CSP and `Cache-Control` rules hold for it as for any document.
- The fallback and every other file must still have the report's bytes.
- The result lists the routes that differ, as `refreshed`.

This replaces ADR-0151's consequence that a refreshed host can't be verified.

`document-reader.mjs` lists a document's elements for both `verify-http` and the build,
including those inside a `<template>` or a `<noscript>`. Neither searches the HTML. The
build refuses a document that still carries something from development.

- A script, a stylesheet, an image or another file the browser would fetch from `/src/`,
  `/lib/`, `/components/style.css` or `/components/theme-default.css`. The reader looks
  at URL attributes, `srcset`, `@import` and `url()`.
- An inline script, import map or event handler that names one of those paths.
- The browser Tailwind build or its `text/tailwindcss` input.
- A `data-artifact` attribute.

The build looks for the root, the `<noscript>`, the import map and the stylesheet among
the same elements, so text can't stand in for them.

## Consequences

- A deployment that refreshes can be checked at any time, not only after a deploy.
- The check proves which code a refreshed document runs. It doesn't prove its text, its
  title or its data.
- A document added by a refresh isn't in the report, and no host lists its documents. With
  `--pages` the check asks the application for its list, so it finds each page a refresh added
  and each one it withdrew ([ADR-0167](0167-an-application-lists-its-own-pages.md)). Nothing
  checks a route that was only named with `--route`.
- A page's text, links, `alt`, `<meta>` tags and JSON-LD may name any path. So may a
  custom element's attributes, because the browser fetches nothing for them.
- Another origin's `/src/` or `/lib/` passes the build. Only a loopback address counts as
  the development server's.
- `verify-http --refreshed` doesn't look for development files, and neither does `srl
  prerender`. An edit that adds `<img src="/src/a.png">` goes live and fails the next build.
- The command reads the fallback from the artifact, so it needs the artifact's `public/`
  as well as its report.
