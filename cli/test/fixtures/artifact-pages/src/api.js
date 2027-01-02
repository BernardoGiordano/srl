import { token } from '@core/foundation/inject.js';

/** What the application reads, as a service a route injects. */
export class Api {
  /**
   * @param {string} path
   * @param {AbortSignal} signal
   * @returns {Promise<any>}
   */
  async read(path, signal) {
    const response = await fetch(`/api${path}`, { signal });
    if (!response.ok) {
      throw Object.assign(new Error(`/api${path} answered ${String(response.status)}`), { status: response.status });
    }
    return response.json();
  }
}

/** @type {import('@core/foundation/types.js').InjectionToken<Api>} */
export const API = token('Api');
