/**
 * Which pages an application has. ADR-0167.
 *
 * A route says so with `pages`. Its answer can need a service or an API, so nothing reads it
 * from the source. A renderer starts the application with `holdRoutes` in the page, and
 * `attachRouter` then hands its routes over instead of navigating. `askPages` runs beside
 * them in the page and asks each one.
 *
 * Both run in Chrome as text, so neither may name anything outside itself.
 */

import { because } from './page-render.mjs';

/** @import { PageParams, RouteDef } from '@srljs/core/lib/core/navigation/types.js' */
/** @import { DocumentRecord } from './render-record.mjs' */

/** Where `attachRouter` finds that it is being asked, under `Symbol.for`. */
export const PAGES_HOOK = 'srl.pages';

/** One page, with its params as the router would give them. @typedef {{ route: string, params: Readonly<Record<string, string>> }} ListedPage */

/**
 * What one route of the table answered. `pattern` is its whole path, such as `/posts/:id`. A
 * list that failed has no pages, and `error` says why.
 *
 * @typedef {{ pattern: string, pages: readonly ListedPage[], error: string | null }} RouteList
 */

/**
 * Every list of an application, in the order of its table, and the render record of asking.
 * The record is null unless the renderer records reads.
 *
 * @typedef {{ lists: readonly RouteList[], record: DocumentRecord | null }} PageListing
 */

/** @typedef {((routes: readonly RouteDef[]) => void) & { routes: Promise<readonly RouteDef[]> }} RouteHolder */

/**
 * The pages of every list, each with the pattern of the first list that names it.
 *
 * @param {readonly RouteList[]} lists
 * @returns {Map<string, string>}
 */
export function patternsOf(lists) {
  /** @type {Map<string, string>} */
  const patterns = new Map();
  for (const { pattern, pages } of lists) {
    for (const { route } of pages) if (!patterns.has(route)) patterns.set(route, pattern);
  }
  return patterns;
}

/**
 * The lists, or a refusal that names every route whose list failed.
 *
 * @param {readonly RouteList[]} lists
 * @returns {readonly RouteList[]}
 */
export function wholeLists(lists) {
  const failures = lists.flatMap(({ pattern, error }) =>
    error === null ? [] : [`pages: ${pattern}: ${listFailed(error)}`],
  );
  if (failures.length > 0) throw new Error(failures.join('\n'));
  return lists;
}

/** @param {string} error */
export function listFailed(error) {
  return `its list failed${because(error)}.`;
}

/* ── In the page ───────────────────────────────────────────────────────── */

/** Runs before any of the page's scripts. @param {string} hook */
export function holdRoutes(hook) {
  /** @type {(routes: readonly RouteDef[]) => void} */
  let give = () => {};
  const routes = new Promise((resolve) => {
    give = resolve;
  });
  /** @type {Record<symbol, unknown>} */ (globalThis)[Symbol.for(hook)] = Object.assign(give, { routes });
}

/**
 * Ask every route that has `pages`. The routes are asked side by side, and one that fails
 * doesn't stop the others. A route below a parent that lists pages is asked for one of
 * them after another.
 *
 * @param {{ hook: string, clockRead: string, timeout: number }} names `timeout` is how long the
 *   application may take to attach its router, and then how long the lists may take.
 * @returns {Promise<{ lists: RouteList[], clock: boolean }>}
 */
export async function askPages({ hook, clockRead, timeout }) {
  const page = /** @type {Record<symbol, unknown>} */ (globalThis);
  const waited = `${String(timeout)} ms`;

  const routes = await Promise.race([
    /** @type {RouteHolder} */ (page[Symbol.for(hook)]).routes,
    new Promise((_resolve, reject) => {
      setTimeout(() => {
        reject(new Error(`it attached no router within ${waited}`));
      }, timeout);
    }),
  ]);

  const stop = new AbortController();
  /** @type {Promise<never>} */
  const late = new Promise((_resolve, reject) => {
    setTimeout(() => {
      const reason = new Error(`it gave no answer within ${waited}`);
      stop.abort(reason);
      reject(reason);
    }, timeout);
  });
  late.catch(() => undefined);

  /** @param {readonly RouteDef[]} chain */
  const segmentsOf = (chain) => chain.flatMap(({ path }) => path.split('/')).filter((segment) => segment !== '');

  /** The param a segment captures, as the router names it. @param {string} segment */
  const nameOf = (segment) => (segment === '*' ? 'rest' : segment.startsWith(':') ? segment.slice(1) : null);

  /**
   * The params a level gives for one page of its parent.
   *
   * @param {RouteDef} route
   * @param {Readonly<Record<string, string>>} params
   * @returns {Promise<readonly PageParams[]>}
   */
  const ask = async (route, params) => {
    const { pages = true } = route;
    /** @type {unknown} */
    const answer =
      typeof pages === 'function' ? await Promise.race([pages({ route, params, signal: stop.signal }), late]) : pages;
    if (answer === true) return [{}];
    if (answer === false) return [];
    const given = Array.isArray(answer) ? /** @type {unknown[]} */ (answer) : null;
    if (given === null || given.some((entry) => typeof entry !== 'object' || entry === null)) {
      throw new Error('its `pages` gave something else than an array of params, true or false');
    }
    if (given.length === 0) {
      throw new Error('it listed no page. An empty list can be a fault, so a route without pages says false');
    }
    return /** @type {PageParams[]} */ (given);
  };

  /** Two children share their parent's answer. @type {Map<RouteDef, Map<string, ReturnType<typeof ask>>>} */
  const asked = new Map();
  /** @type {typeof ask} */
  const askOnce = (route, params) => {
    /** @type {Map<string, ReturnType<typeof ask>>} */
    const answers = asked.get(route) ?? new Map();
    asked.set(route, answers);
    const key = JSON.stringify(params);
    const answer = answers.get(key) ?? ask(route, params);
    answers.set(key, answer);
    return answer;
  };

  /**
   * @param {readonly RouteDef[]} chain
   * @returns {Promise<ListedPage[]>}
   */
  const pagesOf = async (chain) => {
    if (chain.at(-1)?.redirect !== undefined) throw new Error('it redirects, so it has no page');
    const segments = segmentsOf(chain);
    const names = segments.map(nameOf).filter((name) => name !== null);

    /** @type {Array<Record<string, string>>} */
    let found = [{}];
    for (const route of chain) {
      /** @type {typeof found} */
      const next = [];
      for (const params of found) {
        for (const given of await askOnce(route, params)) {
          const merged = { ...params };
          for (const name of names) {
            const value = given[name];
            if (typeof value === 'string' || typeof value === 'number') merged[name] = String(value);
          }
          next.push(merged);
        }
      }
      found = next;
    }

    return found.map((params) => {
      const path = segments.flatMap((segment) => {
        const name = nameOf(segment);
        if (name === null) return [segment];
        const value = params[name];
        if (value === undefined || (value === '' && segment !== '*')) {
          throw new Error(`one of its pages has no \`${name}\``);
        }
        // A wildcard's value is a path, and any other one is a single segment of it.
        const parts = segment === '*' ? value.split('/').filter((part) => part !== '') : [value];
        return parts.map(encodeURIComponent);
      });
      return { route: `/${path.join('/')}`, params };
    });
  };

  /** @type {Array<Promise<RouteList>>} */
  const lists = [];
  /** @param {readonly RouteDef[]} chain @param {() => Promise<ListedPage[]>} answer */
  const list = (chain, answer) => {
    const pattern = `/${segmentsOf(chain).join('/')}`;
    lists.push(
      answer().then(
        (pages) => ({ pattern, pages, error: null }),
        (/** @type {unknown} */ cause) => ({
          pattern,
          pages: [],
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      ),
    );
  };
  /** @param {readonly RouteDef[]} table @param {readonly RouteDef[]} above */
  const walk = (table, above) => {
    for (const route of table) {
      const chain = [...above, route];
      if (route.children === undefined || route.children.length === 0) {
        if (route.pages !== undefined) list(chain, () => pagesOf(chain));
        continue;
      }
      const before = lists.length;
      walk(route.children, chain);
      if (route.pages !== undefined && lists.length === before) {
        list(chain, () => Promise.reject(new Error('none of its children has `pages`, and a parent is no page')));
      }
    }
  };
  walk(routes, []);

  const answered = await Promise.all(lists);
  return { lists: answered, clock: page[Symbol.for(clockRead)] === true };
}
