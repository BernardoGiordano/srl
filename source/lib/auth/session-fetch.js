import { inject } from '@core/foundation/inject.js';
import { AUTH_SESSION } from '@auth/session.js';

/**
 * The session, as the transport `@core/http/client.js` sends through.
 *
 * `core/` may not import `auth/`, so the HTTP client takes its transport as a parameter. This
 * is the adapter for an application whose API calls are the signed-in user's.
 *
 * The session is injected per call. A transport that resolved it once would authorize
 * requests against a disposed session after a re-bootstrap.
 *
 * @type {import('@core/http/client.js').HttpTransport}
 */
export function sessionFetch(url, init) {
  return inject(AUTH_SESSION).fetch(url, init);
}
