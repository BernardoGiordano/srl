/**
 * The page environment startup reads. ADR-0147.
 *
 * Startup needs facts about the page it runs in. It reads the URL and the base, the
 * visitor's languages and colour scheme, where preferences persist, the import map that
 * pins the page's bytes, and the element that takes `lang`, `dir` and the theme. Library
 * modules ask `pageEnvironment()` at call time and never read those globals
 * themselves, so one installed value answers for all of them.
 *
 * Two adapters fill it. `browserEnvironment()` reads the live tab on every access, and
 * `requestEnvironment()` reads an incoming request, for a renderer outside a browser. A
 * test installs either, or a plain object, with `useEnvironment`.
 *
 * Importing the module reads nothing, so Node can import it. It names `scope.js` by a
 * relative path, because Node has no import map.
 */

import { scoped } from './scope.js';

/**
 * @import { IncomingRequest, PageEnvironment,
 *   RequestEnvironmentOptions } from '@core/foundation/types.js'
 */

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** @type {PageEnvironment} */
const browser = {
  get url() {
    return new URL(location.href);
  },
  get base() {
    return document.baseURI;
  },
  get languages() {
    return navigator.languages;
  },
  get localStorage() {
    // Reading `localStorage` throws where storage is blocked, as in a sandboxed frame.
    try {
      return globalThis.localStorage;
    } catch {
      return undefined;
    }
  },
  get colorScheme() {
    return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
  },
  watchColorScheme(listener) {
    const media = window.matchMedia(DARK_QUERY);
    /** @param {MediaQueryListEvent} event */
    const changed = (event) => {
      listener(event.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', changed);
    return () => {
      media.removeEventListener('change', changed);
    };
  },
  get importMap() {
    return document.querySelector('script[type="importmap"]')?.textContent ?? null;
  },
  get documentElement() {
    return document.documentElement;
  },
};

/** The installed environment, one per application scope. */
const installed = scoped(() => ({ environment: browser }));

/**
 * The environment of the live tab. Each read asks the browser, so it follows the
 * address bar and the system colour scheme.
 *
 * @returns {PageEnvironment}
 */
export function browserEnvironment() {
  return browser;
}

/**
 * The environment of an incoming request, for a renderer outside a browser.
 *
 * - `url` is the request's. `base` defaults to it, and a relative one resolves against
 *   it, as a `<base href>` does.
 * - `languages` come from `Accept-Language`, most preferred first.
 * - `colorScheme` comes from the `Sec-CH-Prefers-Color-Scheme` client hint and is light
 *   without it. A browser sends the hint only to a server that asks for it with
 *   `Accept-CH`. It never changes during a request.
 * - `localStorage` is the option of that name, or none, so each preference starts at its
 *   default.
 * - `importMap` is the map of the document the server sends.
 * - `documentElement` is null, so startup writes no attributes. The server writes
 *   `lang`, `dir` and `data-theme` from `locale`, `direction` and `resolvedTheme`.
 *
 * @param {IncomingRequest} request
 * @param {RequestEnvironmentOptions} [options]
 * @returns {PageEnvironment}
 */
export function requestEnvironment(request, options = {}) {
  const url = new URL(request.url);
  const languages = Object.freeze(acceptedLanguages(request.headers.get('accept-language')));
  // The hint is a structured-header string, sent as `"dark"`.
  const hint = request.headers.get('sec-ch-prefers-color-scheme')?.trim().replace(/^"(.*)"$/u, '$1');
  return {
    get url() {
      return new URL(url);
    },
    base: new URL(options.base ?? url, url).href,
    languages,
    localStorage: options.localStorage,
    colorScheme: hint === 'dark' ? 'dark' : 'light',
    watchColorScheme: () => () => {},
    importMap: options.importMap ?? null,
    documentElement: null,
  };
}

/**
 * Install the environment library modules read. Call it with no argument to restore
 * the browser's. `startApplication` installs `spec.environment` before its first step.
 *
 * @param {PageEnvironment} [environment]
 */
export function useEnvironment(environment = browser) {
  installed().environment = environment;
}

/**
 * The installed environment. Read it at call time, never at import, so an environment
 * installed after the import still answers.
 *
 * @returns {PageEnvironment}
 * @internal
 */
export function pageEnvironment() {
  return installed().environment;
}

/**
 * The tags of an `Accept-Language` header, most preferred first.
 *
 * `*` names no language and `q=0` refuses one, so both are dropped, as is a weight
 * outside 0 to 1. Tags of equal weight keep their order.
 *
 * @param {string | null} header
 * @returns {string[]}
 */
function acceptedLanguages(header) {
  if (header === null) return [];

  /** @type {Array<{ tag: string, weight: number }>} */
  const ranked = [];
  for (const range of header.split(',')) {
    const [tag = '', ...parameters] = range.split(';').map((part) => part.trim());
    if (tag === '' || tag === '*') continue;
    const q = parameters.find((parameter) => /^q=/iu.test(parameter));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    if (weight > 0 && weight <= 1) ranked.push({ tag, weight });
  }
  return ranked.sort((a, b) => b.weight - a.weight).map(({ tag }) => tag);
}
