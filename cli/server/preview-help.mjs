/**
 * What `srl preview` takes. `srl --help` prints it in its command list, and
 * `srl preview --help` prints it alone.
 */
export const PREVIEW_HELP = `preview --artifact <dir> [--port <n>] [--host <address>]
        [--proxy <prefix>=<origin> ...] [--render]
        [--remote-report <file> ...] [--help]
                            serve a built artifact on this machine, by the
                            rules of a production host: each file's cache
                            policy, the content security policy, and the
                            document of each route. --port is 4173 unless
                            given. --host binds another address than
                            127.0.0.1. --proxy forwards a prefix to a backend,
                            as serve does. --render renders a page for each
                            URL no file has, as a Node server does in
                            production, which is experimental. --remote-report
                            serves the artifact of a Remote the application
                            mounts, by the artifact.json its build took`;
