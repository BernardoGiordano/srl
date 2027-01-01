/**
 * Serve a built artifact on this machine, by the rules a production host follows.
 * ADR-0164.
 *
 *   srl preview --artifact dist/web [--render] [--proxy /api/=http://127.0.0.1:8001]
 *
 * `cli/server/host.mjs` does the serving. This command reads the flags, and closes the host
 * when it is stopped, so a render thread leaves nothing behind.
 */

import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { REPORT } from '../delivery/artifact-report.mjs';
import { parseUpstream } from '../origin/forwarding.mjs';
import { reach } from '../origin/index.mjs';
import { serveArtifact } from './host.mjs';
import { PREVIEW_HELP } from './preview-help.mjs';

/** Not the dev server's port, so the two run side by side. */
const PORT = '4173';

/** @param {string} value */
function parsePort(value) {
  const port = Number(value);
  if (!/^\d+$/u.test(value) || port > 65_535) throw new Error(`--port must be a number from 0 to 65535: ${value}`);
  return port;
}

/** @param {string[]} args an unknown flag, a stray argument or a missing value throws */
async function preview(args) {
  const { values } = parseArgs({
    args,
    options: {
      artifact: { type: 'string', default: '' },
      port: { type: 'string', default: PORT },
      host: { type: 'string', default: '127.0.0.1' },
      proxy: { type: 'string', multiple: true, default: [] },
      render: { type: 'boolean', default: false },
      'remote-report': { type: 'string', multiple: true, default: [] },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || values.artifact === '') {
    (values.help ? process.stdout : process.stderr).write(`usage: srl ${PREVIEW_HELP}\n`);
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  const { artifact, host, render } = values;
  const port = parsePort(values.port);
  const upstreams = values.proxy.map(parseUpstream);
  const site = await serveArtifact({
    artifactRoot: artifact,
    remotes: values['remote-report'].map((path) => dirname(resolve(path))),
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
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    await preview(process.argv.slice(2));
  } catch (cause) {
    const { code, path, message } = /** @type {NodeJS.ErrnoException} */ (cause);
    const unbuilt = code === 'ENOENT' && path?.endsWith(REPORT) === true;
    console.error(unbuilt ? `preview: there is no ${path}. \`srl build\` writes an artifact.` : message);
    process.exitCode = 1;
  }
}
