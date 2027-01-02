import { createAnalyticsRoot } from './analytics-root.js';

/**
 * The micro-frontend that shares nothing with the shell.
 *
 * It imports one relative path and no bare specifier, so nothing in this folder resolves
 * through the shell's import map. It would behave the same as React with its own bundler.
 * `remotes/billing/` is the same-stack case.
 *
 * It receives the user's identity, permission to call an API as that user, the active locale
 * and a way to navigate as arguments. The coupling is one mount path, one tag and one
 * function call.
 *
 * `host.auth` offers an authorized `fetch` and no way to obtain a credential. Whether the
 * shell runs `bff`, `memory` or `dpop` is invisible here.
 */

/**
 * The host contract version this remote is written against. The shell refuses to load a
 * remote whose number does not match its own, so a shell upgrade that changes a capability
 * is a failed load naming both versions rather than a `TypeError` on the first click.
 */
export const contract = 2;

/** Tag of this remote's root element. Defined by `mount` below. */
export const rootTag = 'analytics-root';

/**
 * @param {import('../../../source/lib/core/remotes/types.js').HostContext} host
 * @returns {HTMLElement}
 */
export function mount(host) {
  // Each root receives this mount's context before it is connected. No context is stored at
  // module scope, so a second visit cannot reuse the revoked first mount's authority.
  return createAnalyticsRoot(rootTag, host);
}
