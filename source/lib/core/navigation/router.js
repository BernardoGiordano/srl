import { defineComponent } from '@core/elements/component.js';
import { defineElementDefault } from '@core/elements/element-defaults.js';
import { MountSequence, assignProps, createElement, defineTag } from '@core/elements/mount.js';
import { whenRendered } from '@core/elements/settled.js';
import { carriedChain, isCarried } from '@core/elements/takeover.js';
import { pageEnvironment } from '@core/foundation/environment.js';
import { destination } from '@core/foundation/paths.js';
import { scopedSignal, signal } from '@core/foundation/reactive.js';
import { attached } from '@core/navigation/attachment.js';
import { PageHead, routeHead } from '@core/navigation/head.js';
import { assignProperty } from '@core/template/security.js';

/** @import { MountAttempt } from '@core/elements/mount.js' */
/** @import { MountRequest } from '@core/elements/types.js' */
/** @import { Destination } from '@core/foundation/paths.js' */
/** @import { CompiledRoute, HeadContext, NavigationOutcome, RouteDef, RouteMatch } from '@core/navigation/types.js' */

/**
 * Client-side router with path parameters, wildcards, guards, redirects, lazy
 * loading, link interception and history integration.
 *
 * Mounting lives in `@core/elements/mount.js`, shared with `<x-outlet>` and the
 * remote loader. This file handles matching, guards, redirects, the frame chain and
 * which `<x-route-outlet>` each level renders into.
 *
 * `attachRouter` is the interface an application uses. A navigation completes as a
 * promise and fails as state.
 *
 * A navigation settles as one transaction. Every entering level is built before
 * anything is torn down, so what is published always matches what is mounted.
 * ADR-0002. A route's `resolve` data is part of that transaction. ADR-0145.
 *
 * A prerendered page arrives with the chain already on screen. The first navigation
 * keeps each carried view its chain names and gives it the level's data before it
 * renders. ADR-0150.
 *
 * Each navigation writes the chain's head when it commits. ADR-0157.
 *
 * A navigation says how it ended, with a status and a reason. A URL that names nothing
 * ends on the application's not-found page. ADR-0163.
 */

/* ── Navigation state, as signals ──────────────────────────────────────── */

/*
 * Each signal holds one value per application scope, as does `attached`, so two requests
 * on a server each follow their own URL. ADR-0152.
 */

/** Path parameters for the active route. Angular's `ActivatedRoute.params`. */
export const routeParams = scopedSignal(() =>
  signal(/** @type {Readonly<Record<string, string>>} */ ({})),
);

/**
 * Parsed query string. Angular's `ActivatedRoute.queryParams`.
 *
 * The first read takes it from the page environment's URL, so it also answers in an
 * application without a router. Only a router follows the URL after that. ADR-0147.
 */
export const queryParams = scopedSignal(() => signal(pageEnvironment().url.searchParams));

/**
 * Active pathname, with any base path. Read this to mark navigation links active. It
 * starts from the page environment's URL, like `queryParams`.
 */
export const currentPath = scopedSignal(() => signal(pageEnvironment().url.pathname));

/** True while a navigation is resolving, including any lazy module fetch. */
export const isNavigating = scopedSignal(() => signal(false));

/**
 * Why the latest navigation failed, or null when it succeeded.
 *
 * Failure is state, because a link click and the back button have no caller to
 * reject. ADR-0003. A successful navigation clears it, so it always describes the
 * URL on screen. The entry navigation also rejects `attachRouter`.
 */
export const navigationError = scopedSignal(() => signal(/** @type {Error | null} */ (null)));

/**
 * Name of the User Timing measure a navigation leaves when it settles.
 *
 * Only the newest navigation leaves one, so the measure also says the router has
 * nothing in flight. It runs from the navigation's start to its outcome. Its `detail` is
 * a `NavigationOutcome`. A prerenderer, a server or a field beacon reads it without
 * holding a promise from the page. ADR-0148, ADR-0163.
 */
export const NAVIGATION_MEASURE = 'srl:navigation';

/**
 * Name of the User Timing mark `attachRouter` leaves. A page without one has no
 * navigation to wait for, which a prerenderer says when its wait runs out.
 */
export const ROUTER_MARK = 'srl:router';

/**
 * Where the toolchain waits for the routes when it asks which pages the application has.
 * `cli/delivery/page-list.mjs` repeats it. ADR-0167.
 */
const ASKED = Symbol.for('srl.pages');

/* ── The child outlet──────────────────────────────────────────────────── */

const ROUTE_OUTLET_TAG = 'x-route-outlet';

/**
 * `<x-route-outlet>` marks where a layout route renders its active child, like
 * Angular's `<router-outlet>`. The child renders inside the marker, so clearing it
 * can't disturb the layout's own markup. The router fills it directly.
 */
export class RouteOutlet extends HTMLElement {}

/**
 * `display: contents`, because a route outlet usually sits inside the flex or grid
 * container that positions the page, and a wrapper box would break that layout. The
 * rule sorts below Tailwind's utilities, so a class on the outlet still wins.
 * ADR-0119.
 */
defineElementDefault(ROUTE_OUTLET_TAG, 'display:contents');

// The tag is a literal, because the template checker reads
// `defineComponent({ tag: '...' })` statically and wouldn't see a constant.
//
// A layout template lists `RouteOutlet` in `uses`. `template: false`, because the
// router fills the element.
await defineComponent({
  tag: 'x-route-outlet',
  element: RouteOutlet,
  module: import.meta.url,
  template: false,
});

/* ── Path patterns ─────────────────────────────────────────────────────── */

/*
 * Matching is private to this file. Callers only see which route answered, so the
 * list of regular expressions can become an index or a trie without changing them.
 */

/**
 * Compile a path pattern to a regular expression.
 *
 *   /users            literal
 *   /users/:id        one named parameter, matching a single segment
 *   /billing/*        prefix match, remainder captured as `rest`
 *   *                 catch-all, for the not-found route
 *
 * A trailing slash always matches, so `/users` and `/users/` are the same route.
 *
 * @param {string} pattern
 * @returns {{ regex: RegExp, names: string[] }}
 */
function compilePath(pattern) {
  /** @type {string[]} */
  const names = [];
  let source = '';

  for (const segment of pattern.split('/')) {
    if (segment === '') continue;

    const name = paramName(segment);
    if (name === null) {
      source += `/${escapeRegExp(segment)}`;
      continue;
    }
    names.push(name);
    // Optional, so `/billing/*` also matches `/billing`.
    source += segment === '*' ? '(?:/(.*))?' : '/([^/]+)';
  }

  return { regex: new RegExp(`^${source}/?$`, 'u'), names };
}

/**
 * The param a path segment captures. A wildcard captures `rest`, `:id` captures `id`,
 * and a literal segment captures nothing.
 *
 * @param {string} segment
 * @returns {string | null}
 */
function paramName(segment) {
  if (segment === '*') return 'rest';
  return segment.startsWith(':') ? segment.slice(1) : null;
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Flatten a route tree into one compiled matcher per leaf, each carrying its chain of
 * routes from the root. Flattening once at configuration time keeps "first match
 * wins" literal. A matcher that walked the tree would need a rule for a parent whose
 * children all failed to match.
 *
 * A child's path joins its parent's, so `/settings` plus `users` matches
 * `/settings/users`, and a child path of `''` matches the parent's URL. A parameter
 * name repeated across levels resolves to the deepest one.
 *
 * Configuration errors throw here, inside `attachRouter`, so an unreachable tree fails
 * at startup.
 *
 * @param {readonly RouteDef[]} routes
 * @param {string} [prefix]
 * @param {readonly RouteDef[]} [ancestors]
 * @returns {CompiledRoute[]}
 */
function flattenRoutes(routes, prefix = '', ancestors = []) {
  /** @type {CompiledRoute[]} */
  const flattened = [];

  for (const route of routes) {
    const chain = [...ancestors, route];
    const pattern = `${prefix}/${route.path}`;
    const children = route.children ?? [];

    if (route.resolve !== undefined && route.redirect !== undefined) {
      throw new Error(
        `Route "${route.path}" has both \`resolve\` and \`redirect\`. A redirect renders ` +
          `nothing, so its data would have nowhere to go.`,
      );
    }
    if (route.head !== undefined && route.redirect !== undefined) {
      throw new Error(
        `Route "${route.path}" has both \`head\` and \`redirect\`. A redirect never ` +
          `commits, so its head would never be written.`,
      );
    }
    if (
      route.resolve !== undefined &&
      route.component === undefined &&
      route.load === undefined &&
      route.mount === undefined
    ) {
      throw new Error(
        `Route "${route.path}" has \`resolve\` and no component. Resolved data is assigned ` +
          `to the level's element, and a componentless route has none.`,
      );
    }

    if (children.length === 0) {
      flattened.push({ chain, catchAll: /^\/?\*\/?$/u.test(route.path), ...compilePath(pattern) });
      continue;
    }

    if (route.redirect !== undefined) {
      throw new Error(
        `Route "${route.path}" has both \`children\` and \`redirect\`. A parent that ` +
          `redirects can never render a child; put the redirect on a child whose path is "".`,
      );
    }
    if (route.path.split('/').includes('*')) {
      throw new Error(
        `Route "${route.path}" has \`children\` behind a wildcard. The wildcard consumes the ` +
          `rest of the path, so none of them could ever match.`,
      );
    }

    flattened.push(...flattenRoutes(children, pattern, chain));
  }

  return flattened;
}

/* ── Router ────────────────────────────────────────────────────────────── */

const MAX_REDIRECTS = 10;

/** The answer while no screen stands, before the first commit or after a broken one. */
const NO_SCREEN = { status: 500, reason: null };

/**
 * What a level's resolvers returned, keyed by element property.
 *
 * @typedef {Readonly<Record<string, unknown>>} RouteData
 */

/**
 * One mounted level of the active chain. `element` is null for a componentless
 * grouping route, which adds a prefix and a guard and renders nothing.
 *
 * `paramsKey` serializes the params this level can see. A retained level resolves its
 * data again only when the key changes. `data` is what the element was last given,
 * and is undefined for a route without `resolve`.
 *
 * @typedef {{
 *   route: RouteDef,
 *   element: HTMLElement | null,
 *   paramsKey: string,
 *   data: RouteData | undefined,
 * }} ActiveFrame
 */

/**
 * One level that is built but not yet placed. The request travels with it because it
 * holds `release`, which an abandoned level still needs.
 *
 * @typedef {{
 *   route: RouteDef,
 *   request: MountRequest,
 *   element: HTMLElement | null,
 *   paramsKey: string,
 *   data: RouteData | undefined,
 * }} EnteringLevel
 */

/**
 * One level of the matched chain after its module and its data arrived, before
 * anything is published.
 *
 * `tag` is the element an entering level creates. It is undefined for a retained
 * level, a componentless level and a route with `mount`. `data` is undefined when
 * the level resolved nothing on this navigation.
 *
 * @typedef {{
 *   route: RouteDef,
 *   tag: string | undefined,
 *   data: RouteData | undefined,
 *   paramsKey: string,
 * }} FetchedLevel
 */

/**
 * The state a navigation may publish, captured before it starts. It holds the route
 * signals and the href of the mounted chain. ADR-0002.
 *
 * Params must be published before the component that reads them is created, so the
 * updates can't all happen at once. Staging lets them roll back together.
 *
 * `mutated` marks the first DOM change. After it the old view is gone, so a failure
 * is reported against the destination.
 *
 * `refreshed` holds each retained frame with the key and data it held before this
 * navigation, so a rollback can give them back.
 *
 * @typedef {{
 *   params: Readonly<Record<string, string>>,
 *   query: URLSearchParams,
 *   path: string,
 *   committed: string,
 *   mutated: boolean,
 *   refreshed: Array<{ frame: ActiveFrame, paramsKey: string, data: RouteData | undefined }>,
 * }} StagedNavigation
 */

/**
 * What a level says when the URL names nothing it can show. `status` is 404 or 410, and
 * the message says why, for a developer. ADR-0163.
 */
class NothingThere extends Error {
  /**
   * @param {RouteDef} route
   * @param {number} status
   * @param {string} reason
   */
  constructor(route, status, reason) {
    super(reason);
    this.route = route;
    this.status = status;
  }
}

/**
 * The router. Applications and tests reach it through `RouterAttachment`, which also
 * owns outlet readiness and navigation completion.
 */
class AppRouter {
  #outlet;

  /** @type {CompiledRoute[]} */
  #compiled = [];

  /**
   * Discards stale navigations, so a slow lazy import can't mount after the user
   * moved on. Navigation and mounting share one sequence, because a superseded
   * navigation and a superseded mount are the same event.
   */
  #sequence = new MountSequence();

  /**
   * The mounted chain, root first, with one frame per route level. Going from
   * `/settings/users` to `/settings/roles` replaces only the second frame.
   *
   * @type {ActiveFrame[]}
   */
  #frames = [];

  /**
   * The absolute href of the mounted chain, as published. A rollback restores it, and
   * the query string matters because it can hold a table's filter state. Empty until
   * the first navigation commits.
   */
  #committed = '';

  /**
   * The views a snapshot carried into the outlet, and what the visitor did in them. The
   * first navigation that places a chain keeps the views it names. ADR-0150, ADR-0161.
   */
  #carried;

  #listeners = new AbortController();

  #head = new PageHead();

  /**
   * What a server answers the screen with, and why when the URL names nothing.
   *
   * @type {{ status: number, reason: string | null }}
   */
  #answer = NO_SCREEN;

  /**
   * Aborts the resolvers of the navigation in flight. A newer navigation, a failed
   * sibling resolver and `stop` all abort it. `#fetch` puts a new one in its place.
   */
  #fetchController = new AbortController();

  /**
   * The operation in flight, either a navigation or a `stop` teardown. It never
   * rejects, because its outcome already went to `navigationError`.
   *
   * @type {Promise<void>}
   */
  #pending = Promise.resolve();

  /** @param {HTMLElement} outlet */
  constructor(outlet) {
    this.#outlet = outlet;
    this.#carried = carriedChain(outlet, ROUTE_OUTLET_TAG, pageEnvironment().url.href);
  }

  /**
   * @param {readonly RouteDef[]} routes
   */
  setRoutes(routes) {
    this.#compiled = flattenRoutes(routes);
  }

  /**
   * Start listening and resolve the current URL.
   *
   * Rejects when this first navigation fails, because an application whose entry URL
   * doesn't resolve hasn't started.
   *
   * @returns {Promise<void>}
   */
  async start() {
    const { signal: abort } = this.#listeners;
    const entry = pageEnvironment().url;

    // Seeded before the entry navigation, so its guards read the entry URL even when an
    // earlier read took another. Each URL holds its own `searchParams`, so an equal
    // query is compared as text and wakes no reader.
    if (queryParams.peek().toString() !== entry.searchParams.toString()) {
      queryParams.value = entry.searchParams;
    }
    currentPath.value = entry.pathname;

    window.addEventListener(
      'popstate',
      () => {
        void this.#dispatch(location.href, false);
      },
      { signal: abort },
    );

    // One delegated listener, so every `<a href>` works, including links rendered
    // later.
    document.addEventListener('click', (event) => this.#onClick(event), { signal: abort });

    await this.#dispatch(entry.href, false);
  }

  /** Detach listeners and release the whole active chain. */
  stop() {
    this.#sequence.cancel();
    this.#fetchController.abort();
    this.#listeners.abort();
    this.#listeners = new AbortController();
    this.#head.stop();

    // Tracked like a navigation, so `settled` covers teardown and a throwing
    // `unmount` hook gets published.
    void this.#remember(this.#deactivateFrom(0));
  }

  /**
   * Resolve when nothing is in flight. It loops, so a navigation that starts while
   * waiting, such as a guard's redirect, is covered too.
   *
   * @returns {Promise<void>}
   */
  async settled() {
    for (let awaited = null; awaited !== this.#pending; ) {
      awaited = this.#pending;
      await awaited;
    }
  }

  /**
   * Resolves when the navigation has settled, whether or not it succeeded. See
   * `navigationError`.
   *
   * The URL travels whole from here on. Its pathname is never parsed again as a
   * reference, where `//host/x` would name another origin. ADR-0133.
   *
   * @param {Destination} target
   * @param {{ replace?: boolean }} [options]
   * @returns {Promise<void>}
   */
  async navigate(target, options) {
    const { href } = target.url;
    if (target.kind === 'external') {
      location.assign(href);
      return;
    }

    if (options?.replace === true) history.replaceState(null, '', href);
    else history.pushState(null, '', href);

    void this.#dispatch(href, true);
    await this.settled();
  }

  /**
   * Start a navigation and make it the operation in flight.
   *
   * Returns the navigation itself, so `start` can reject with it. The tracked copy
   * handles the rejection, so voiding this in a `popstate` listener is safe.
   *
   * @param {string} href
   * @param {boolean} isPush
   * @returns {Promise<void>}
   */
  #dispatch(href, isPush) {
    this.#carried?.leave(href);
    return this.#remember(this.#resolve(href, isPush), performance.now());
  }

  /**
   * Track `work` as the operation in flight and publish its outcome.
   *
   * Only the newest operation publishes. A superseded navigation can still fail
   * later, and that failure must not describe the current view. A navigation passes
   * its start time and also leaves `NAVIGATION_MEASURE`. A teardown passes none.
   *
   * @param {Promise<void>} work
   * @param {number} [started]
   * @returns {Promise<void>} `work` itself, now carrying a rejection handler
   */
  #remember(work, started) {
    /** @param {Error | null} error */
    const settle = (error) => {
      if (this.#pending !== outcome) return;
      navigationError.value = error;
      if (started === undefined) return;
      const { status, reason } = this.#answer;
      /** @type {NavigationOutcome} */
      const detail = {
        url: pageEnvironment().url.href,
        failed: error !== null,
        status,
        reason: error === null ? reason : error.message,
      };
      performance.measure(NAVIGATION_MEASURE, { start: started, detail });
    };
    const outcome = work.then(
      () => settle(null),
      (cause) => settle(asError(cause)),
    );
    this.#pending = outcome;
    return work;
  }

  /**
   * @param {MouseEvent} event
   */
  #onClick(event) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    // `composedPath` also finds anchors inside third-party shadow roots.
    const anchor = event
      .composedPath()
      .find(
        (node) => node instanceof HTMLAnchorElement && node.hasAttribute('href'),
      );
    if (!(anchor instanceof HTMLAnchorElement)) return;

    if (anchor.hasAttribute('download')) return;
    if (anchor.relList.contains('external')) return;
    if (anchor.target !== '' && anchor.target !== '_self') return;
    if (anchor.dataset.routerIgnore !== undefined) return;

    const url = new URL(anchor.href, location.origin);
    if (url.origin !== location.origin) return;

    // A fragment change on the current page stays with the browser, so in-page
    // anchors keep working.
    if (url.pathname === location.pathname && url.search === location.search && url.hash !== '') {
      return;
    }

    event.preventDefault();
    void this.navigate({ kind: 'route', url });
  }

  /**
   * @param {string} href Absolute, on this origin.
   * @param {boolean} isPush
   * @returns {Promise<void>}
   */
  async #resolve(href, isPush) {
    const attempt = this.#sequence.begin();
    this.#fetchController.abort();

    // Stage before asking or publishing anything, so every early exit rolls back to
    // one prior state.
    const staged = this.#stage();
    isNavigating.value = true;

    try {
      let url = new URL(href);

      // Frames that already agreed to be left during this navigation. A redirect hop
      // checks the chain again, and one click must not prompt twice.
      /** @type {Set<ActiveFrame>} */
      const cleared = new Set();

      /**
       * What said that `url` names nothing, the first one first.
       *
       * @type {NothingThere[]}
       */
      let missing = [];

      let hops = 0;
      /** @param {string} href */
      const redirect = (href) => {
        hops += 1;
        url = redirectUrl(href);
        missing = [];
        history.replaceState(null, '', url.href);
      };

      while (hops <= MAX_REDIRECTS) {
        const match = this.#match(url, missing);

        // Ask about leaving before entering, fetching or tearing down, because a
        // screen that refuses to be left must see nothing happen. A URL that matches
        // nothing releases the whole chain, so it asks too.
        //
        // Await only when some frame has a guard. Awaiting a plain `true` still costs
        // a microtask, and route tables without `canDeactivate` shouldn't pay it.
        const mayLeave = this.#mayLeave(match, attempt, cleared);
        if (mayLeave !== true && !(await mayLeave)) {
          if (!attempt.live) return;
          // The URL already moved, because `navigate` pushed or the back button
          // popped, so restore the staged URL. Nothing else was published yet. After
          // a refused back the history stack stays slightly off, because
          // `history.go(1)` would race the popstate it triggers.
          this.#rollback(staged);
          return;
        }
        if (!attempt.live) return;

        if (match === null) {
          // Release before publishing the URL, so the empty screen and the route
          // state agree.
          staged.mutated = true;
          this.#carried?.drop([]);
          await this.#deactivateFrom(0);
          if (!attempt.live) return;
          publish(url, {});
          this.#committed = url.href;
          this.#answer = answerOf(missing) ?? { status: 404, reason: `no route matches ${url.pathname}` };
          this.#head.commit(routeHead([]), { announce: staged.committed !== '' });
          return;
        }

        if (match.route.redirect !== undefined) {
          redirect(match.route.redirect);
          continue;
        }

        // Guards run parent to child on every navigation, including levels already
        // mounted. A scope guard must still refuse when scopes change inside its
        // section, and a parent's verdict comes before a child's module is fetched.
        const verdict = await this.#authorize(match, attempt);
        if (!attempt.live) return;
        if (verdict !== true) {
          redirect(verdict);
          continue;
        }

        // Modules and data arrive before anything is published, so a failed fetch
        // leaves the old screen and its state untouched.
        const retained = this.#retainedDepth(match.chain);
        const fetched = await this.#fetch(match, retained, attempt);
        if (fetched === null) return;

        // The level's record doesn't exist, so ask again for the not-found page.
        if (fetched instanceof NothingThere) {
          missing.push(fetched);
          continue;
        }

        // Before anything is published, so a head or a status that throws fails a
        // navigation that can still roll back.
        const levels = this.#levelsOf(match, fetched, retained);
        const head = routeHead(levels);
        const answer = answerOf(missing) ?? { status: routeStatus(levels), reason: null };

        // Publish before creating the component, so its first render sees the right
        // params. `staged` lets a render that never reaches the screen roll this back.
        //
        // Retained levels take their new data in the same turn, so they render once
        // with params and data that agree.
        publish(url, match.params);
        this.#committed = url.href;
        this.#refresh(fetched.slice(0, retained), staged);

        await this.#render(fetched.slice(retained), retained, attempt, staged);
        if (!attempt.live) return;

        this.#answer = answer;
        this.#head.commit(head, { announce: staged.committed !== '' });
        if (isPush && url.hash === '') window.scrollTo({ top: 0 });
        return;
      }

      throw new Error(`Redirect loop while resolving ${href}.`);
    } catch (cause) {
      // Roll back only while the staged state still matches the screen. Once the old
      // chain is released there's nothing to return to, and a superseded attempt must
      // not touch its successor's state.
      if (attempt.live) {
        if (staged.mutated) this.#answer = NO_SCREEN;
        else this.#rollback(staged);
      }
      throw cause;
    } finally {
      if (attempt.live) isNavigating.value = false;
    }
  }

  /**
   * Capture what this navigation may publish, so it can be rolled back as one.
   *
   * @returns {StagedNavigation}
   */
  #stage() {
    return {
      params: routeParams.value,
      query: queryParams.value,
      path: currentPath.value,
      committed: this.#committed,
      mutated: false,
      refreshed: [],
    };
  }

  /**
   * Restore the route state, the URL and the retained levels' data to the mounted
   * chain.
   *
   * Uses `replaceState` instead of `history.back()`, which would race its popstate. A
   * failed push therefore leaves one extra history entry holding the URL on screen.
   *
   * @param {StagedNavigation} staged
   */
  #rollback(staged) {
    // Nothing was ever committed, so this is the entry navigation, which fails by
    // rejecting `attachRouter`.
    if (staged.committed === '') return;

    routeParams.value = staged.params;
    queryParams.value = staged.query;
    currentPath.value = staged.path;
    this.#committed = staged.committed;
    history.replaceState(null, '', staged.committed);

    for (const { frame, paramsKey, data } of staged.refreshed) {
      frame.paramsKey = paramsKey;
      if (data === undefined || data === frame.data) continue;
      frame.data = data;
      assignData(frame, data);
    }
  }

  /**
   * The first route that answers `url`.
   *
   * Once something said that the URL names nothing, only a catch-all answers it, and none
   * that sits below the level that said so. A param that can't be decoded says it too, and
   * joins `missing`. ADR-0163.
   *
   * @param {URL} url
   * @param {NothingThere[]} missing
   * @returns {RouteMatch | null}
   */
  #match(url, missing) {
    for (const { chain, regex, names, catchAll } of this.#compiled) {
      // `route` is the leaf, the route that renders the page.
      const route = chain[chain.length - 1];
      if (route === undefined) continue;
      if (missing.length > 0 && !catchAll) continue;
      if (missing.some((level) => chain.includes(level.route))) continue;

      const result = regex.exec(url.pathname);
      if (result === null) continue;

      const params = decodeParams(names, result);
      if (params === null) {
        missing.push(new NothingThere(route, 404, `${url.pathname} holds an escape that is not UTF-8`));
        continue;
      }

      return { route, chain, params, pathname: url.pathname, query: url.searchParams };
    }
    return null;
  }

  /**
   * Ask each level about to be released whether it may go.
   *
   * Levels are asked deepest first, in release order, so a tab is asked before the
   * screen that holds it.
   *
   * Only departing levels are asked. `#retainedDepth` matches `#render`, so a layout
   * that survives its children changing isn't asked, and `/users/1` to `/users/2`
   * re-renders without asking anyone.
   *
   * @param {RouteMatch | null} match Null when the URL matches nothing, which
   *   releases every level.
   * @param {MountAttempt} attempt
   * @param {Set<ActiveFrame>} cleared Frames that already said yes this navigation.
   * @returns {true | Promise<boolean>} `true` synchronously when no level has a guard,
   *   which avoids a microtask. The promise also resolves false for a superseded
   *   attempt, so the caller checks `attempt.live` first.
   */
  #mayLeave(match, attempt, cleared) {
    const retained = match === null ? 0 : this.#retainedDepth(match.chain);
    const leaving = this.#frames
      .slice(retained)
      .reverse()
      .filter((frame) => frame.route.canDeactivate !== undefined && !cleared.has(frame));

    return leaving.length === 0 ? true : this.#askToLeave(leaving, match, attempt, cleared);
  }

  /**
   * @param {readonly ActiveFrame[]} leaving Deepest first.
   * @param {RouteMatch | null} match
   * @param {MountAttempt} attempt
   * @param {Set<ActiveFrame>} cleared
   * @returns {Promise<boolean>}
   */
  async #askToLeave(leaving, match, attempt, cleared) {
    for (const frame of leaving) {
      const allowed = await frame.route.canDeactivate?.({
        route: frame.route,
        element: frame.element,
        to: match,
      });
      if (!attempt.live) return false;
      if (allowed !== true) return false;

      // Remember the answer, so a redirect hop doesn't ask the same question again.
      cleared.add(frame);
    }
    return true;
  }

  /**
   * Run every guard on the matched chain, parent first.
   *
   * @param {RouteMatch} match
   * @param {MountAttempt} attempt
   * @returns {Promise<true | string>}
   */
  async #authorize(match, attempt) {
    for (const route of match.chain) {
      if (route.canActivate === undefined) continue;

      // Each guard learns which level it guards, so one function can serve a parent
      // and a child.
      const verdict = await route.canActivate({ ...match, route });
      if (!attempt.live) return true;
      if (verdict !== true) return verdict;
    }
    return true;
  }

  /**
   * Fetch every entering level's module and every level's data, all in parallel.
   *
   * An entering level resolves its data. A retained level resolves again only when the
   * params it can see changed, so a layout keeps its data while its children change.
   * Guards already ran in sequence, because a parent's verdict decides whether a
   * child is fetched.
   *
   * The first failure aborts the sibling resolvers and is the one thrown, because the
   * siblings then fail only with the abort. A resolver that says its record doesn't
   * exist fails nothing, and its `NothingThere` is the answer. Returns null when the
   * navigation was superseded, even when its resolvers then failed, because the newer
   * navigation aborted them.
   *
   * @param {RouteMatch} match
   * @param {number} retained
   * @param {MountAttempt} attempt
   * @returns {Promise<FetchedLevel[] | NothingThere | null>}
   */
  async #fetch(match, retained, attempt) {
    const { chain } = match;

    // One per call, because a missing record aborts its siblings and the navigation
    // then fetches again.
    const controller = new AbortController();
    this.#fetchController = controller;

    /**
     * Holds the first failure. Its abort makes every other level fail too.
     *
     * @type {unknown[]}
     */
    const failures = [];

    const work = chain.map(async (route, depth) => {
      const entering = depth >= retained;
      const params = levelParams(chain, depth, match.params);
      const paramsKey = JSON.stringify(params);
      const stale = entering || this.#frames[depth]?.paramsKey !== paramsKey;

      try {
        const [tag, data] = await Promise.all([
          entering && route.mount === undefined ? defineTag(loadRequest(route)) : undefined,
          stale ? resolveLevel(route, params, controller.signal) : undefined,
        ]);
        return /** @type {FetchedLevel} */ ({ route, tag, data, paramsKey });
      } catch (cause) {
        // Abort the siblings now, so they stop fetching for a navigation that failed.
        if (failures.length === 0) failures.push(cause);
        controller.abort();
        throw cause;
      }
    });

    // `allSettled`, so no level leaves a rejection unhandled.
    const settled = await Promise.allSettled(work);
    if (!attempt.live) return null;
    if (failures[0] instanceof NothingThere) return failures[0];
    if (failures.length > 0) throw failures[0];

    return settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  }

  /**
   * What each level's `head` and `status` read, root first. A retained level that
   * resolved nothing this time gives them the data it holds.
   *
   * @param {RouteMatch} match
   * @param {readonly FetchedLevel[]} fetched
   * @param {number} retained
   * @returns {HeadContext[]}
   */
  #levelsOf(match, fetched, retained) {
    return fetched.map(({ route, data }, depth) => ({
      route,
      params: levelParams(match.chain, depth, match.params),
      data: data ?? (depth < retained ? this.#frames[depth]?.data : undefined) ?? {},
      pathname: match.pathname,
      query: match.query,
    }));
  }

  /**
   * Hand retained levels their new data and params key. Runs in the same turn as
   * `publish`, and records what each level held in `staged` for a rollback.
   *
   * @param {readonly FetchedLevel[]} levels The retained levels, root first.
   * @param {StagedNavigation} staged
   */
  #refresh(levels, staged) {
    for (const [depth, level] of levels.entries()) {
      const frame = this.#frames[depth];
      if (frame === undefined) continue;

      staged.refreshed.push({ frame, paramsKey: frame.paramsKey, data: frame.data });
      frame.paramsKey = level.paramsKey;
      if (level.data === undefined) continue;
      frame.data = level.data;
      assignData(frame, level.data);
    }
  }

  /**
   * Mount the entering levels below the retained ones.
   *
   * It runs in two phases, which together form the transaction. First every entering
   * level is built while the old screen still shows. Then the outgoing chain is
   * released and the new one placed. Modules that don't define their element and
   * throwing `mount()` calls fail in the first phase, while the navigation can still
   * roll back.
   *
   * @param {readonly FetchedLevel[]} entering
   * @param {number} retained
   * @param {MountAttempt} attempt
   * @param {StagedNavigation} staged
   * @returns {Promise<void>}
   */
  async #render(entering, retained, attempt, staged) {
    // The whole chain is already mounted, so only params, data or a remote's sub-path
    // changed. Each level re-renders from its signals, which keeps scroll, focus and
    // component state, as in Angular.
    if (entering.length === 0) return;

    const prepared = await this.#prepare(entering, attempt);
    if (prepared === null) return;

    await this.#place(prepared, retained, attempt, staged);
  }

  /**
   * Build every entering level before anything on screen changes.
   *
   * Building touches no DOM. `@core/elements/mount.js` creates elements without
   * connecting them, so a child can be built before its parent is placed. `#fetch`
   * already loaded the modules, so only a route's `mount` factory still waits here.
   * `#place` handles ordering at commit.
   *
   * A level the snapshot carried keeps its view instead. The view receives the
   * level's data while it still waits to take over. ADR-0150.
   *
   * Returns null when the navigation was superseded mid-build, after releasing
   * whatever it built.
   *
   * @param {readonly FetchedLevel[]} entering Levels below the retained depth, root first.
   * @param {MountAttempt} attempt
   * @returns {Promise<EnteringLevel[] | null>}
   */
  async #prepare(entering, attempt) {
    // A route with `mount` builds its own element, so it keeps no view.
    const carried = this.#carried?.claim(
      entering.map(({ route, tag }) => (route.mount === undefined ? tag : null)),
      this.#committed,
    );

    const staging = entering.map(async (level, index) => {
      const request = mountRequest(level);
      const view = carried?.[index];
      if (view !== undefined) assignProps(view, request);
      const element =
        view ?? (await this.#instantiate(level.route, request, index === entering.length - 1));
      return /** @type {EnteringLevel} */ ({
        route: level.route,
        request,
        element,
        paramsKey: level.paramsKey,
        data: level.data,
      });
    });

    // `allSettled`, so a failed level doesn't leave a sibling built and unreleased,
    // and no rejection goes unhandled.
    const settled = await Promise.allSettled(staging);

    /** @type {EnteringLevel[]} */
    const prepared = [];
    /** @type {{ cause: unknown } | null} */
    let failure = null;

    for (const result of settled) {
      if (result.status === 'fulfilled') {
        prepared.push(result.value);
        continue;
      }
      // Report the shallowest failure, since a broken parent explains a broken child.
      failure ??= { cause: result.reason };
    }

    if (failure !== null) {
      // The built levels will never be placed, so release them now and run each
      // route's `unmount`.
      await releaseAll(prepared);
      throw failure.cause;
    }

    if (!attempt.live) {
      await releaseAll(prepared);
      return null;
    }

    return prepared;
  }

  /**
   * Release the outgoing chain and place the prepared levels.
   *
   * The navigation's first DOM change happens here, and `staged` records it. After
   * that, restoring the URL would describe a screen that is gone.
   *
   * @param {readonly EnteringLevel[]} entering
   * @param {number} retained
   * @param {MountAttempt} attempt
   * @param {StagedNavigation} staged
   * @returns {Promise<void>}
   */
  async #place(entering, retained, attempt, staged) {
    if (this.#frames.length > retained) {
      staged.mutated = true;

      try {
        await this.#deactivateFrom(retained);
      } catch (cause) {
        // A throwing `unmount` still removed the old chain, so the navigation can't
        // roll back or continue. Release the built levels before the failure is
        // published.
        await releaseAll(entering);
        throw cause;
      }

      if (!attempt.live) {
        await releaseAll(entering);
        return;
      }
    }

    this.#carried?.drop(entering.map((level) => level.element));

    for (const [index, level] of entering.entries()) {
      const { route, request, element, paramsKey, data } = level;

      /** @type {HTMLElement} */
      let container;
      try {
        // A layout without `<x-route-outlet>` fails here, after its own level is on
        // screen, because the outlet only exists once the layout renders.
        container = await this.#containerFor(retained + index);
      } catch (cause) {
        await releaseAll(entering.slice(index));
        throw cause;
      }

      staged.mutated = true;
      if (!(await attempt.place(container, element, request))) {
        await releaseAll(entering.slice(index + 1));
        return;
      }

      this.#frames.push({ route, element, paramsKey, data });
    }
  }

  /**
   * How many leading levels of `chain` are already mounted. Levels compare by route
   * identity, so a layout survives its children changing.
   *
   * @param {readonly RouteDef[]} chain
   * @returns {number}
   */
  #retainedDepth(chain) {
    let depth = 0;
    for (const frame of this.#frames) {
      if (chain[depth] !== frame.route) break;
      depth += 1;
    }
    return depth;
  }

  /**
   * Create one level's element, or null for a componentless parent that only adds a
   * prefix and a guard. A leaf that names nothing is a misconfiguration.
   *
   * @param {RouteDef} route
   * @param {MountRequest} request
   * @param {boolean} isLeaf
   * @returns {Promise<HTMLElement | null>}
   */
  async #instantiate(route, request, isLeaf) {
    const element = await createElement(request);
    if (element !== null || !isLeaf) return element;
    throw new Error(`Route "${route.path}" resolved to no component and has no redirect.`);
  }

  /**
   * Where the level at `depth` renders. The root level uses the router's outlet, and
   * deeper levels use the `<x-route-outlet>` of the nearest ancestor with an element.
   * Componentless levels are skipped, so their children render in the grandparent's
   * outlet.
   *
   * @param {number} depth
   * @returns {Promise<HTMLElement>}
   */
  async #containerFor(depth) {
    for (const frame of this.#frames.slice(0, depth).reverse()) {
      if (frame.element === null) continue;
      return await outletIn(frame.element, frame.route);
    }
    return this.#outlet;
  }

  /**
   * Release the levels at `depth` and below, deepest first, so a child goes before
   * its layout.
   *
   * @param {number} depth
   * @returns {Promise<void>}
   */
  async #deactivateFrom(depth) {
    while (this.#frames.length > depth) {
      const frame = this.#frames.pop();
      if (frame === undefined) return;

      // The frame is popped before the await, so an interleaving navigation never
      // sees a frame that is being released.
      try {
        if (frame.element !== null) await frame.route.unmount?.(frame.element);
      } finally {
        frame.element?.remove();
      }
    }
  }
}

/**
 * The child outlet inside one layout element.
 *
 * Waits for the element's first render, since the outlet doesn't exist before it. A
 * layout's outlet is an ancestor of any deeper one, so the first match is this
 * level's.
 *
 * @param {HTMLElement} element
 * @param {RouteDef} route
 * @returns {Promise<HTMLElement>}
 */
async function outletIn(element, route) {
  await whenRendered(element);

  const outlet = element.querySelector(ROUTE_OUTLET_TAG);
  if (!(outlet instanceof HTMLElement)) {
    throw new Error(
      `Route "${route.path}" renders <${element.localName}>, which contains no ` +
        `<${ROUTE_OUTLET_TAG}>. A route with \`children\` needs one to render them into, ` +
        `and it must not be inside an *if that can remove it.`,
    );
  }
  return outlet;
}

/**
 * Release levels that were built and will never be placed, deepest first.
 *
 * A carried view stays as it is. It belongs to the screen until a navigation places
 * the chain.
 *
 * @param {readonly EnteringLevel[]} levels
 * @returns {Promise<void>}
 */
async function releaseAll(levels) {
  for (let index = levels.length - 1; index >= 0; index -= 1) {
    const level = levels[index];
    if (level === undefined || level.element === null || isCarried(level.element)) continue;
    await level.request.release?.(level.element);
  }
}

/**
 * The request that loads a route level's module and names its element.
 *
 * A route without `component` may still resolve its class through `load`, so a lazy
 * route never names its element twice.
 *
 * @param {RouteDef} route
 * @returns {MountRequest}
 */
function loadRequest(route) {
  return {
    where: `Route "${route.path}"`,
    tag: route.component,
    load: route.load,
    create: route.mount,
    release: route.unmount,
  };
}

/**
 * The request that mounts a fetched level. `#fetch` already loaded its module, so
 * the request names the defined tag and drops `load`, and the route's `load` runs
 * once. The level's data becomes props.
 *
 * @param {FetchedLevel} level
 * @returns {MountRequest}
 */
function mountRequest(level) {
  return {
    ...loadRequest(level.route),
    tag: level.tag ?? level.route.component,
    load: undefined,
    props: level.data,
  };
}

/**
 * Give a level's element its resolved data, through the same property sink as
 * `MountRequest.props`.
 *
 * @param {ActiveFrame} frame
 * @param {RouteData} data
 */
function assignData(frame, data) {
  if (frame.element === null) return;
  for (const [name, value] of Object.entries(data)) {
    assignProperty(frame.element, name, value, `Route "${frame.route.path}"`);
  }
}

/**
 * The params one level of a chain can see. Those are the names its own path and its
 * ancestors' paths declare, so a child's `:id` doesn't reach its layout.
 *
 * @param {readonly RouteDef[]} chain
 * @param {number} depth
 * @param {Readonly<Record<string, string>>} params
 * @returns {Readonly<Record<string, string>>}
 */
function levelParams(chain, depth, params) {
  /** @type {Record<string, string>} */
  const visible = {};
  for (const route of chain.slice(0, depth + 1)) {
    for (const segment of route.path.split('/')) {
      const name = paramName(segment);
      const value = name === null ? undefined : params[name];
      if (name !== null && value !== undefined) visible[name] = value;
    }
  }
  return visible;
}

/**
 * The answer for a URL that names nothing, from what said so first, or null.
 *
 * @param {readonly NothingThere[]} missing
 * @returns {{ status: number, reason: string } | null}
 */
function answerOf([first]) {
  return first === undefined ? null : { status: first.status, reason: first.message };
}

/**
 * A route's params, decoded, or null when one of them can't be. What a wildcard captures
 * stays as the URL has it then, because the route owns every URL below it.
 *
 * @param {readonly string[]} names
 * @param {RegExpExecArray} captured
 * @returns {Record<string, string> | null}
 */
function decodeParams(names, captured) {
  /** @type {Record<string, string>} */
  const params = {};
  for (const [index, name] of names.entries()) {
    const value = captured[index + 1];
    if (value === undefined) continue;
    try {
      params[name] = decodeURIComponent(value);
    } catch {
      if (name !== 'rest') return null;
      params[name] = value;
    }
  }
  return params;
}

/**
 * What a server answers the chain with. The deepest level that names a status wins.
 *
 * @param {readonly HeadContext[]} levels
 * @returns {number}
 */
function routeStatus(levels) {
  let status = 200;
  for (const level of levels) {
    const { path, status: declared } = level.route;
    const named = typeof declared === 'function' ? declared(level) : declared;
    if (named === undefined) continue;
    if (!Number.isInteger(named)) throw new Error(`Route "${path}" has a status that is not a whole number.`);
    status = named;
  }
  return status;
}

/**
 * Run one level's resolvers in parallel, or none when the route declares none.
 *
 * A resolver that rejects with a status of 404 or 410 says the level's record doesn't
 * exist, so this rejects with `NothingThere`. `ApiError` carries the status.
 *
 * @param {RouteDef} route
 * @param {Readonly<Record<string, string>>} params
 * @param {AbortSignal} signal
 * @returns {Promise<RouteData | undefined>}
 */
async function resolveLevel(route, params, signal) {
  if (route.resolve === undefined) return undefined;

  const entries = await Promise.all(
    Object.entries(route.resolve).map(async ([name, resolver]) => {
      const value = await resolver({ route, params, signal });
      return /** @type {const} */ ([name, value]);
    }),
  ).catch((/** @type {unknown} */ cause) => {
    const status = /** @type {{ status?: unknown } | null | undefined} */ (cause)?.status;
    if (status === 404 || status === 410) throw new NothingThere(route, status, asError(cause).message);
    throw cause;
  });
  return Object.fromEntries(entries);
}

/**
 * @param {URL} url
 * @param {Readonly<Record<string, string>>} params
 */
function publish(url, params) {
  // A new params object each time, so subscribers always notify.
  routeParams.value = { ...params };
  queryParams.value = url.searchParams;
  currentPath.value = url.pathname;
}

/**
 * A guard's or a route's redirect, as a URL on this origin. Leaving the origin is
 * `navigate`'s job, so a redirect that tries is a configuration error.
 *
 * @param {string} href
 * @returns {URL}
 */
function redirectUrl(href) {
  const { kind, url } = destination(href, pageEnvironment().url.origin);
  if (kind === 'external') {
    throw new Error(
      `Redirect to ${JSON.stringify(href)} leaves the origin. Guards and route redirects stay ` +
        `on it, and \`navigate\` leaves.`,
    );
  }
  return url;
}

/**
 * @param {unknown} cause
 * @returns {Error}
 */
function asError(cause) {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/* ── Attachment ────────────────────────────────────────────────────────── */

/**
 * The default outlet selector. `<main>` is also the landmark screen readers announce
 * as the page's main content.
 */
const DEFAULT_OUTLET = 'main';

/**
 * @typedef {object} AttachOptions
 * @property {string} [outlet] Selector for the element inside the host that
 *   routed views render into. Defaults to `main`.
 */

/**
 * A router attached to one shell, created by `attachRouter`.
 *
 * `navigate` and `settled` resolve when the navigation settles, so tests never wait
 * on a timer.
 */
export class RouterAttachment {
  /** @type {AppRouter | null} */
  #router = null;

  /** @type {HTMLElement | null} */
  #outlet = null;

  #stopped = false;

  /** @type {Promise<void>} */
  #started;

  /**
   * @param {HTMLElement} host
   * @param {readonly RouteDef[]} routes
   * @param {string} selector
   */
  constructor(host, routes, selector) {
    this.#started = this.#begin(host, routes, selector);
  }

  /**
   * Resolves once the entry URL is on screen. Rejects when attaching failed, because
   * the host had no outlet or the first navigation couldn't resolve.
   *
   * @returns {Promise<void>}
   */
  get started() {
    return this.#started;
  }

  /**
   * The element the top route level renders into. Null until attaching resolves it.
   *
   * @returns {HTMLElement | null}
   */
  get outlet() {
    return this.#outlet;
  }

  /**
   * Navigate, resolving when the navigation settles. `navigationError` says whether
   * it succeeded.
   *
   * Throws synchronously for an href that is not http or https, before waiting on
   * anything, so the error reaches the caller that wrote it.
   *
   * @param {string} href
   * @param {{ replace?: boolean }} [options]
   * @returns {Promise<void>}
   */
  navigate(href, options) {
    const target = destination(href, location.origin);
    return this.#navigate(target, options);
  }

  /**
   * @param {Destination} target
   * @param {{ replace?: boolean }} [options]
   * @returns {Promise<void>}
   */
  async #navigate(target, options) {
    const router = await this.#ready();
    await router?.navigate(target, options);
  }

  /**
   * Resolve when attaching and any navigation under it are done.
   *
   * @returns {Promise<void>}
   */
  async settled() {
    const router = await this.#ready();
    await router?.settled();
  }

  /**
   * Stop listening, tear down the mounted chain and stop being the attachment the
   * module-level functions use. Safe to call before attaching finishes.
   */
  stop() {
    this.#stopped = true;
    this.#router?.stop();
    const current = attached();
    if (current.router === this) current.router = null;
  }

  /**
   * @param {HTMLElement} host
   * @param {readonly RouteDef[]} routes
   * @param {string} selector
   * @returns {Promise<void>}
   */
  async #begin(host, routes, selector) {
    const outlet = await outletOf(host, selector);
    if (this.#stopped) return;

    const router = new AppRouter(outlet);
    router.setRoutes(routes);
    this.#router = router;
    this.#outlet = outlet;

    await router.start();
  }

  /**
   * The router once attaching finishes, or null when attaching failed or was stopped.
   * `attachRouter` has already reported that failure.
   *
   * @returns {Promise<AppRouter | null>}
   */
  async #ready() {
    await this.#started.catch(() => undefined);
    return this.#router;
  }
}

/**
 * Attach the router to a shell and resolve its entry URL.
 *
 * Pass the shell element, whose own markup contains the outlet. This waits for the
 * shell's render, finds the outlet, compiles the routes and starts listening. It
 * rejects when there is no outlet or the entry URL doesn't resolve.
 *
 * When the toolchain asks which pages the application has, the call hands the routes over
 * and never returns, because no page is drawn.
 *
 * @param {HTMLElement} host
 * @param {readonly RouteDef[]} routes
 * @param {AttachOptions} [options]
 * @returns {Promise<RouterAttachment>}
 */
export async function attachRouter(host, routes, options) {
  const asked = /** @type {Partial<Record<symbol, (routes: readonly RouteDef[]) => void>>} */ (globalThis)[ASKED];
  if (asked !== undefined) {
    asked(routes);
    return new Promise(() => {});
  }

  // Stop the previous attachment first, so two routers never answer the same click.
  const current = attached();
  current.router?.stop();

  const attachment = new RouterAttachment(host, routes, options?.outlet ?? DEFAULT_OUTLET);
  current.router = attachment;
  performance.mark(ROUTER_MARK);

  try {
    await attachment.started;
  } catch (cause) {
    // `start` already added the document listeners, so release them.
    attachment.stop();
    throw cause;
  }
  return attachment;
}

/**
 * Navigate. Resolves when the view is mounted or a guard's redirect has resolved. It
 * never rejects, because `navigationError` holds the outcome, so an event handler can
 * `void` it.
 *
 * Throws synchronously when no router is attached, or when `href` is not an http or
 * https URL. Both are misuse, and `javascript:` is also an attack.
 *
 * @param {string} href
 * @param {{ replace?: boolean }} [options]
 * @returns {Promise<void>}
 */
export function navigate(href, options) {
  return requireAttachment().navigate(href, options);
}

/**
 * Resolve when the attached router has nothing in flight. Use it to wait for
 * navigations no caller holds a promise for, such as link clicks and the back button.
 *
 * @returns {Promise<void>}
 */
export function navigationSettled() {
  return requireAttachment().settled();
}

/**
 * @returns {RouterAttachment}
 */
function requireAttachment() {
  const { router } = attached();
  if (router === null) {
    throw new Error(
      'No router is attached. A shell attaches one from `onMount` with ' +
        '`attachRouter(this, routes)`; this ran before that, or after `stop()`.',
    );
  }
  return router;
}

/**
 * The element inside `host` that the router renders into.
 *
 * Waits for the host's render first. In a shell's `onMount`, a projecting layout may
 * not have put `<main>` back yet, and the router would silently never start.
 *
 * @param {HTMLElement} host
 * @param {string} selector
 * @returns {Promise<HTMLElement>}
 */
async function outletOf(host, selector) {
  await whenRendered(host);

  const outlet = host.querySelector(selector);
  if (!(outlet instanceof HTMLElement)) {
    throw new Error(
      `<${host.localName}> renders no element matching "${selector}", so the router has ` +
        `nowhere to mount routed views. The outlet belongs in the shell's own template, and ` +
        `must not be inside an *if that can remove it.`,
    );
  }
  return outlet;
}

/**
 * Wrap a predicate as a guard, like Angular's `canActivate`.
 *
 * @param {() => boolean | Promise<boolean>} allowed
 * @param {string} redirectTo
 * @returns {NonNullable<RouteDef['canActivate']>}
 */
export function guard(allowed, redirectTo) {
  return async () => ((await allowed()) ? true : redirectTo);
}
