/**
 * Types every subsystem depends on: signals, injection tokens, the clock and the page
 * environment. Types that belong to one subsystem live beside it.
 */

import type { ReadonlySignal, Signal } from '@preact/signals-core';
import type { KeyValueStorage } from '@core/preferences/types.js';

export type { ReadonlySignal, Signal };

/**
 * A typed key for the injector. The `__type` field never exists at runtime. It carries
 * `T` through a value for JSDoc.
 */
export interface InjectionToken<T> {
  readonly description: string;
  readonly __type?: T;
}

export type Provider<T> = () => T;

/**
 * Schedules delayed callbacks away from the wall clock. ADR-0079.
 *
 * `schedule` returns the call that cancels the callback, so a cancel always reaches the
 * clock that scheduled it.
 */
export interface Clock {
  schedule(callback: () => void, delayMs: number): () => void;
}

export interface ClockConfig {
  /** Defaults to real `setTimeout` timers. */
  readonly clock?: Clock;
}

/** The test clock from `createManualClock()`. It adds two controls for tests. */
export interface ManualClock extends Clock {
  /** How many scheduled callbacks are waiting. */
  readonly pending: number;
  /** Run everything waiting, in the order it came due. */
  flush(): void;
}

/**
 * The state of one application, keyed by the slot that reads it. Only
 * `@core/foundation/scope.js` looks inside. ADR-0152.
 */
export type ApplicationScope = Map<object, object>;

/**
 * Carries a scope through asynchronous work. Node's `AsyncLocalStorage` is one.
 *
 * `getStore` answers undefined outside `run`. `exit` runs its body as if outside `run`, for
 * state every request shares. Without it, such a body runs in the request that asked.
 */
export interface ScopeCarrier {
  getStore(): ApplicationScope | undefined;
  run<T>(scope: ApplicationScope, body: () => T): T;
  exit?<T>(body: () => T): T;
}

/**
 * What startup reads about the page it runs in. ADR-0147.
 *
 * `browserEnvironment()` reads the live tab and `requestEnvironment()` an incoming
 * request. Library modules read it through `pageEnvironment()` at call time.
 */
export interface PageEnvironment {
  /** The page's address. Each read returns a new `URL`. */
  readonly url: URL;
  /** What a relative reference resolves against, `document.baseURI` in a browser. */
  readonly base: string;
  /** The visitor's languages, most preferred first. */
  readonly languages: readonly string[];
  /**
   * Where preferences persist, or undefined when nothing can. Only
   * `@core/preferences/persistence.js` reads it, and `configurePreferences({ storage })`
   * overrides it. It shares the global's name, so `npm run verify` refuses any other
   * reader.
   */
  readonly localStorage: KeyValueStorage | undefined;
  /** The colour scheme the visitor prefers. */
  readonly colorScheme: 'light' | 'dark';
  /** Call `listener` when `colorScheme` changes. Returns the call that stops it. */
  watchColorScheme(listener: (scheme: 'light' | 'dark') => void): () => void;
  /** The text of the page's import map, or null when it has none. */
  readonly importMap: string | null;
  /**
   * The element that takes `lang`, `dir` and the theme, or null when there is no
   * document. A server then writes them from `locale`, `direction` and `resolvedTheme`.
   */
  readonly documentElement: HTMLElement | null;
}

/** The parts of an incoming request `requestEnvironment()` reads. A `Request` has them. */
export interface IncomingRequest {
  readonly url: string;
  readonly headers: Headers;
}

export interface RequestEnvironmentOptions {
  /** What relative references resolve against. Defaults to the request URL, and resolves against it. */
  readonly base?: string;
  /** The import map of the document the server sends. */
  readonly importMap?: string;
  /** Where preferences persist. Defaults to none, so each starts at its default. */
  readonly localStorage?: KeyValueStorage;
}
