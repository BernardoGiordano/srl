/**
 * The route table, route matches and guard contracts.
 */

import type { ComponentRef } from '@core/elements/types.js';

/** What the router knows about the URL it just matched. */
export interface RouteMatch {
  /**
   * The leaf route that renders the page. Inside a guard, the level whose guard is
   * running.
   */
  readonly route: RouteDef;
  /** Root to leaf, one entry per nesting level. */
  readonly chain: readonly RouteDef[];
  /** Path parameters, already percent-decoded. Deeper levels win a name clash. */
  readonly params: Readonly<Record<string, string>>;
  readonly pathname: string;
  readonly query: URLSearchParams;
}

/**
 * A guard. Return `true` to allow the navigation, or a path to redirect to.
 *
 * `false` isn't allowed. A blocked navigation that stays put leaves the URL and the
 * view disagreeing, so every denial names a destination such as `'/login'`.
 */
export type RouteGuard = (match: RouteMatch) => true | string | Promise<true | string>;

/** What a `canDeactivate` guard is told about the level it is being asked to release. */
export interface DeactivateContext {
  /** The route being left. */
  readonly route: RouteDef;
  /**
   * The mounted element, which gives the guard access to screen state, such as
   * `element instanceof CustomerEditPage && element.form.dirty.value`. Null for a
   * componentless parent.
   */
  readonly element: HTMLElement | null;
  /** Where the user is going. Null when the router is being detached. */
  readonly to: RouteMatch | null;
}

/**
 * Asked before a level is released, deepest first. Return `false` to stay, like
 * Angular's `CanDeactivate`.
 *
 * `false` is allowed here, unlike in `RouteGuard`. Refusing to leave has an obvious
 * destination, the current screen, and the router restores its URL.
 */
export type DeactivateGuard = (context: DeactivateContext) => boolean | Promise<boolean>;

/** What a resolver is told about the level whose data it fetches. */
export interface ResolveContext {
  /** The level being resolved. */
  readonly route: RouteDef;
  /**
   * The params this level's path and its ancestors' paths declare. A child's params
   * aren't here, so a layout's data never depends on which child is open.
   */
  readonly params: Readonly<Record<string, string>>;
  /**
   * Aborts when a newer navigation starts, a sibling resolver fails or the router
   * stops. Pass it to `fetch` or a service call.
   */
  readonly signal: AbortSignal;
}

/**
 * Fetches one value a level renders. Its result is assigned to the level's element
 * as a property before the element is placed, like `MountRequest.props`.
 *
 * A rejection fails the navigation, which rolls back and reports through
 * `navigationError`. An error whose `status` is 404 or 410, such as an `ApiError`, says
 * that the record doesn't exist. The navigation then ends on the first `*` route that
 * doesn't sit below this level, at the URL that was asked. ADR-0163.
 */
export type RouteResolver = (context: ResolveContext) => unknown;

/** What a `pages` function is told about the level whose pages it lists. */
export interface PagesContext {
  /** The level being listed. */
  readonly route: RouteDef;
  /** The params its parent levels gave, for the pages below one of theirs. */
  readonly params: Readonly<Record<string, string>>;
  /** Aborts when the toolchain stops waiting. Pass it to `fetch` or a service call. */
  readonly signal: AbortSignal;
}

/** One page's params, by their names in the path. What a wildcard captures is `rest`. */
export type PageParams = Readonly<Record<string, string | number>>;

/**
 * The pages of a level. `true` is the one page of a path that needs no params, and `false`
 * says that it has none. An empty array fails the list, because a broken answer looks the
 * same. ADR-0167.
 */
export type RoutePages = boolean | readonly PageParams[];

/**
 * One `<meta>` a route writes into the document's head. Open Graph names its tags with
 * `property`, and everything else, Twitter's cards included, uses `name`.
 */
export type HeadMeta =
  | { readonly name: string; readonly property?: undefined; readonly content: string }
  | { readonly property: string; readonly name?: undefined; readonly content: string };

/**
 * What one level writes into the document's head. Angular's route `title` and
 * `Meta` service. The chain's heads merge root first, and a deeper level wins a
 * title or a `<meta>` with the same name or property. A tag no level names shows
 * what the fallback document says.
 */
export interface RouteHead {
  readonly title?: string;
  readonly meta?: readonly HeadMeta[];
}

/** What a `head` or a `status` function is told about its level. */
export interface HeadContext {
  /** The level that declares the function. */
  readonly route: RouteDef;
  /** The params this level's path and its ancestors' paths declare. */
  readonly params: Readonly<Record<string, string>>;
  /**
   * What the level's resolvers returned, keyed as in `resolve`. A retained level's
   * data is what it holds. Empty for a route without `resolve`.
   */
  readonly data: Readonly<Record<string, unknown>>;
  readonly pathname: string;
  readonly query: URLSearchParams;
}

/**
 * How a navigation ended. The `detail` of the `srl:navigation` measure, so it holds only
 * what can be cloned. ADR-0163.
 */
export interface NavigationOutcome {
  /** The URL on screen. A failed navigation names the screen that stayed. */
  readonly url: string;
  /** Whether the navigation failed, as `navigationError` says. */
  readonly failed: boolean;
  /** What a server answers that screen with. It is 500 when a failure left no screen. */
  readonly status: number;
  /**
   * Why the navigation failed, or why its URL names nothing. Null otherwise. It is text
   * for a developer and may hold private data, so keep it out of what a visitor or a third
   * party reads.
   */
  readonly reason: string | null;
}

/** One entry in the route table. Angular's `Route`. */
export interface RouteDef {
  /**
   * `/users`, `/users/:id`, `/billing/*`, or `*` for a catch-all. A child's path is
   * relative to its parent's, and `''` matches the parent's URL.
   */
  readonly path: string;
  /**
   * Component to mount, as a class, definition or tag. Omit it when `load` resolves
   * the component, when `redirect` or `mount` is set, or on a componentless parent
   * that only adds a path prefix and a guard.
   */
  readonly component?: ComponentRef;
  /**
   * Loads the component's module on first match. Resolve it to the class, as in
   * `() => import('@app/pages/users-page.js').then((m) => m.UsersPage)`, and omit
   * `component`.
   */
  readonly load?: () => Promise<unknown>;
  /** Create one route-owned element. Used when mounting also owns external resources. */
  readonly mount?: () => HTMLElement | Promise<HTMLElement>;
  /** Release resources associated with an element created by `mount`. */
  readonly unmount?: (element: HTMLElement) => void | Promise<void>;
  /** Unconditional redirect target. */
  readonly redirect?: string;
  readonly canActivate?: RouteGuard;
  /**
   * Asked only when this level is actually released. A layout that survives its
   * children changing isn't asked, and neither is a parameter change that re-renders
   * in place.
   */
  readonly canDeactivate?: DeactivateGuard;
  /**
   * Data the level renders, keyed by the element property that receives it. Angular's
   * `resolve`. Every resolver on the matched chain runs after the guards, in parallel
   * with the module fetch, and the navigation commits only once all of them settle.
   *
   * A retained level resolves again only when its own params change. A query change
   * resolves nothing, so data that follows the query stays in a `resource`.
   */
  readonly resolve?: Readonly<Record<string, RouteResolver>>;
  /**
   * The document head this level writes, or a function of its resolved data. Every
   * level of the matched chain runs it after the resolvers, and a head that throws
   * fails the navigation. The router writes the merged head when the navigation
   * commits, and a prerendered document carries it. ADR-0157.
   *
   * A value read from a signal is read once per navigation.
   */
  readonly head?: RouteHead | ((context: HeadContext) => RouteHead);
  /**
   * The HTTP status a server answers this route with, such as 404 on a catch-all, or a
   * function of its resolved data, for a page that draws its own not-found view. The
   * deepest level that names one wins, and 200 is the default. A function that returns
   * undefined names none. A browser and a static host ignore it. ADR-0162, ADR-0163.
   */
  readonly status?: number | ((context: HeadContext) => number | undefined);
  /**
   * The pages this route has, for `srl build --pages`, `srl prerender --pages` and
   * `srl pages`. Angular's `getPrerenderParams`. A route without it is on no list.
   *
   * The toolchain asks the running application once `ready` has settled, so a function may
   * call `inject` and reads the API as a page does. A parent's function gives the params of
   * its own path, and each child is then asked once for each of them. A parent lists
   * nothing by itself.
   *
   * It ships to the browser, which never calls it. ADR-0167.
   */
  readonly pages?: RoutePages | ((context: PagesContext) => RoutePages | Promise<RoutePages>);
  /**
   * Child routes, rendered into this route's `<x-route-outlet>`. A parent never
   * matches alone, so give it a child with `path: ''` to render at its own URL.
   */
  readonly children?: readonly RouteDef[];
}

/**
 * One leaf of the route tree, with its compiled path pattern and its chain of routes.
 * Internal to the router, and free to change shape.
 */
export interface CompiledRoute {
  /** Root to leaf. The last entry is the route that renders the page. */
  readonly chain: readonly RouteDef[];
  readonly regex: RegExp;
  /** Capture-group names in order, parent levels first. */
  readonly names: string[];
  /** Whether the leaf's own path is `*`, which makes it a not-found page. */
  readonly catchAll: boolean;
}
