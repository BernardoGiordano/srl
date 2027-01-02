# ADR-0172: Development serves the packages the import map names

- Status: accepted
- Date: 2027-01-02
- Affects: `cli/package/interface.mjs`, `cli/dev/serve.mjs`, `cli/dev/updates.mjs`, `cli/checks/importmap-check.mjs`, `cli/testing/web-test-runner.mjs`

## Context

The build resolves a bare import the import map names from `node_modules`. Development had
no URL for that file, so an application that used `mediabunny` or `html2canvas-pro` copied
the package's bundle into its own directory. Two such copies put 1.3 MB of somebody else's
code in one repository, with hand-written declarations beside them. A symlink to the
package was refused, because its real path leaves the application's mount (ADR-0131).

Four alternatives lost.

- **Serving all of `node_modules`.** The origin would offer every installed package,
  the toolchain included, to any page that reaches it. ADR-0131 made it narrow.
- **Rewriting the import map as the page is sent.** The map would no longer say what the
  browser loads, and its Content Security Policy hash would differ from the checked one.
- **A command that copies the package into the application.** The copy would still be
  committed, reviewed and updated by hand.
- **Building each dependency ahead, as Vite does.** Development would need the bundler,
  and `srl serve` runs without one.

## Decision

An import map names a package's file under `/npm/<package>/`. `packageMounts()` in
`cli/package/interface.mjs` turns the map into one mount per package.

- The nearest `node_modules` above the application that holds the package wins, as it does
  for Node and the build.
- A package the map doesn't name has no URL. Each mount is the package's own directory, so
  a link out of it is refused as in any other mount.
- An application with an `npm/<package>/` directory of its own keeps its URLs. A vendored
  copy at any other URL is untouched.
- `srl serve` reads the map again for each entry document it sends, so a new dependency
  needs no restart. A map that doesn't parse keeps the previous mounts.
- The update session doesn't watch a package, because only an install changes one.
- The test runner preset rewrites the same URLs.
- `srl check importmap` resolves the same URLs. It says when the package isn't installed.
  It doesn't ask for a hash, because the lockfile pins the package and a hash would need an
  edit on every update. A hash the application writes is still checked.

The build resolves the bare name through the package's `exports` and doesn't read the
mapped URL. The library's own dependencies stay vendored and pinned (ADR-0032).

## Consequences

- Development and the build can load different files of one package. Development needs a
  file that runs without a bundler, and the build drops unused exports only from the
  modules `exports` names. In one application the `mediabunny` chunk is 286 KB from those
  modules and 758 KB from the vendored bundle. The guide tells the reader to test the
  artifact.
- A Remote that shares a package gets the mapped file. The shell's own import can be the
  other one, and then the page holds two copies.
- A package's bare imports need their own entries, because the browser resolves them
  through the same map.
- A deployment that serves source without a build serves `/npm/` itself.
- Reopen this if common packages stop shipping a file a browser can load directly.
