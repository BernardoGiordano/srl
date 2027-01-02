# Invariants and constraints

A change that breaks one of these is a design change, not a refactor. Most are
enforced; the enforcement is named.

| Invariant | Enforced by |
|---|---|
| JavaScript and HTML run without bundling or transpilation | The browser loads the committed files; `npm start` needs no `npm install` |
| Ordinary development needs no persistent compiler | Only `npm run css` and `npm run build` build anything, and only for production |
| Runtime dependencies stay committed, same-origin and integrity-pinned | `npm run vendor`, import-map `integrity`, `npm run verify` |
| No runtime dependency is fetched from npm or a CDN | `npm run verify` fails on an undeclared bare specifier or a cross-origin entry |
| Template expressions avoid `eval` and `unsafe-eval` | `core/template/expression.js` is a parser; the shipped CSP has no `unsafe-eval` |
| The runtime compiler and the static checker share one grammar | Both import `core/template/dialect.js` |
| Editors do not carry a second template grammar or component model | `cli/language-server/` adapts the checker and project model; ADR-0090 |
| Trusted Types and context-sensitive sanitisation stay enforced | `core/template/security.js`, the sink tests, `require-trusted-types-for 'script'` in the deployment's CSP |
| Locale switching is reactive and reload-free | `t()` reads a signal; asserted across two independently-owned components |
| Every message the source asks for exists in a bundle it can reach | `npm run verify` and `srl check messages`, over the references `cli/message-catalog/` reads from the same parse the model uses |
| The remote host interface never exposes a credential | No method returns a token; `host.auth.fetch` is the only way out |
| Remote contexts are mount-scoped and revocable | Every `mount(host)` gets a fresh frozen context; leaving the route revokes it |
| Light DOM and Tailwind compatibility are intentional | No shadow roots; projection moves real child elements |
| An Element's stylesheet reaches only the markup its own template rendered | `core/elements/style-scope.js` is the one rewrite, shared by the runtime, the build and the project model; ADR-0119 |
| Dependency direction: application → components → host → {core, auth} → vendor | `npm run verify`, failure mode 6 |
| Tests exercise real browser source, with no transform and no mock loader | `@web/test-runner` serves the same mounts the application does |
| A command does nothing when it is passed an argument it doesn't know | `cli/commands/` reads every command line, and `npm run lint` refuses `process.argv` anywhere else in `cli/` and `tools/`; ADR-0168 |
| Production optimisation stays optional and behaviour-preserving | `npm run build` proves each minified template; `npm run css` and `npm run templates` are separate steps |
