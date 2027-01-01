/**
 * A root module that awaits the service worker's registration while it evaluates, before
 * it defines its element.
 */

import { registerServiceWorker } from '@core/application/worker.js';

export const registration = await registerServiceWorker();

export const rootTag = 'worker-fixture-root';

customElements.define(rootTag, class extends HTMLElement {});
