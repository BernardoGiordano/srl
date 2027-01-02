/**
 * Which router the application has attached.
 *
 * It is a module of its own so that code which only asks the question, such as the
 * service worker's registration, doesn't import the router.
 */

import { scoped } from '@core/foundation/scope.js';

/** @import { RouterAttachment } from '@core/navigation/router.js' */

/**
 * The attachment `navigate()` and `navigationSettled()` use, or null when no router is
 * attached.
 *
 * There is one per application scope, because two routers in a page would both claim a
 * link click. `attachRouter` sets it synchronously, so a component that navigates early
 * waits for attaching to finish.
 *
 * @internal
 */
export const attached = scoped(
  /** @returns {{ router: RouterAttachment | null }} */
  () => ({ router: null }),
);
