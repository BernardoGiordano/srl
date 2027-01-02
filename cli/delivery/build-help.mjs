/**
 * What `srl build` takes.
 *
 * `srl --help` prints it in its command list, and `srl build --help` prints it alone. It
 * has its own module because `srl.mjs` runs when imported and `build.mjs` loads the bundler.
 */
export const BUILD_HELP = `build [--app <name>] [--out <dir>] [--force] [--remote <name>]
        [--templates split|split-lazy|bundle] [--worker cache|retire]
        [--prerender <route> ...] [--pages] [--proxy <prefix>=<origin> ...]
        [--renderer chrome|node] [--concurrency <n>]
        [--base <path>] [--remote-report <file> ...] [--compose-from <dir>]
        [--help]
                            the production artifact: minified, hash-named
                            chunks, a production document pinning a sha384
                            for each, and artifact.json describing all of it.
                            index.csr.html answers every URL that has no
                            document of its own.
                            Templates are minified and emitted one immutable
                            file each. split (the default) starts each chunk's
                            templates beside its code; split-lazy announces
                            none and each component fetches its own; bundle
                            adds the single JSON the manifest seeds from at
                            startup. --worker retire emits a sw.js that
                            retires every installed worker. --prerender,
                            once per route, renders that route in headless
                            Chrome and ships its document beside the
                            fallback. --pages renders every page the
                            routes list with \`pages\`, and goes with
                            --prerender. --proxy forwards the page's GET and
                            HEAD requests under a prefix, as serve does.
                            --renderer node renders without a browser.
                            --concurrency is how many routes Chrome renders
                            at once, four unless given.
                            --out replaces only a directory a
                            build wrote, and --force replaces any other
                            except one that holds the project or the home
                            directory.
                            --remote builds one Remote, and --base is the
                            versioned path it is published under. A shell
                            takes each Remote's artifact.json with
                            --remote-report. --compose-from puts Remotes into
                            a shell that is already built. It needs --out, and
                            --remote-report then names the release.json of
                            each Remote's release`;
