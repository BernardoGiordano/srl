/**
 * Serve a built artifact on this machine, by the rules a production host follows.
 * ADR-0164.
 *
 *   srl preview --artifact dist/web [--render] [--proxy /api/=http://127.0.0.1:8001]
 *
 * `cli/server/host.mjs` does the serving. This command closes the host when it is stopped, so
 * a render thread leaves nothing behind.
 */

import { dirname, resolve } from 'node:path';

import { commandLine } from '../commands/index.mjs';
import { REPORT } from '../delivery/artifact-report.mjs';
import { reach } from '../origin/index.mjs';
import { serveArtifact } from './host.mjs';

/** @import { COMMANDS } from '../commands/table.mjs' */
/** @import { Line } from '../commands/types.js' */

/** @param {Line<typeof COMMANDS['preview']>} line */
async function preview({ artifact, port, host, proxy: upstreams, render, 'remote-report': remoteReports }) {
  const site = await serveArtifact({
    artifactRoot: artifact,
    remotes: remoteReports.map((path) => dirname(resolve(path))),
    origin: reach(host, port).address,
    upstreams,
    render,
    port,
    host,
    grace: 0,
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void site.close());

  const { address, exposed } = reach(host, site.port);
  console.log('\n  %s', address);
  if (exposed) console.log('  listening on %s, so other machines on this network can reach it', host);
  console.log('  %s', `${artifact}, ${render ? 'with a page rendered' : 'with the fallback'} for each URL no file has`);
  for (const { prefix, origin } of upstreams) console.log('  %s/ -> %s', prefix, origin.origin);
  console.log('');
}

/* Guarded CLI adapter. */
const line = commandLine(import.meta, 'preview');
if (line !== null) {
  try {
    await preview(line);
  } catch (cause) {
    const { code, path, message } = /** @type {NodeJS.ErrnoException} */ (cause);
    const unbuilt = code === 'ENOENT' && path?.endsWith(REPORT) === true;
    console.error(unbuilt ? `preview: there is no ${path}. \`srl build\` writes an artifact.` : message);
    process.exitCode = 1;
  }
}
