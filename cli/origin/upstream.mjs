/**
 * What `--proxy` takes, read into an upstream.
 *
 * It imports nothing, so reading a command line starts no server code.
 */

/** @import { Upstream } from './forwarding.mjs' */

/**
 * `/api/=http://127.0.0.1:8001` as an upstream.
 *
 * Refused when parsed rather than at the first request, because a typo in an origin
 * is a startup error and not a 502 half an hour later. The trailing slash is dropped,
 * so `/api/` and `/api` mean the same prefix.
 *
 * @param {string} value
 * @returns {Upstream}
 */
export function parseUpstream(value) {
  const separator = value.indexOf('=');
  if (separator === -1) {
    throw new Error(
      `--proxy ${value} is not <prefix>=<origin>. For example: --proxy /api/=http://127.0.0.1:8001`,
    );
  }

  const prefix = value.slice(0, separator);
  const target = value.slice(separator + 1);
  if (!prefix.startsWith('/')) {
    throw new Error(`--proxy prefix ${prefix} does not start with "/".`);
  }

  let origin;
  try {
    origin = new URL(target);
  } catch {
    throw new Error(
      `--proxy origin ${target} is not a URL. For example: --proxy ${prefix}=http://127.0.0.1:8001`,
    );
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    throw new Error(`--proxy origin ${target} is not http or https.`);
  }

  return { prefix: prefix.endsWith('/') ? prefix.slice(0, -1) : prefix, origin };
}
