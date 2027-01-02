/**
 * Runtime theme selection for the document and its light-DOM components.
 *
 * Components use semantic custom properties such as `--ui-color-surface`, and this
 * module picks which theme supplies them. The `light` and `dark` values come from the
 * linked palette stylesheet (`@components/theme-default.css` by default), so both work
 * before JavaScript runs and follow `prefers-color-scheme` under `system`. A registered
 * theme supplies its tokens through this module instead.
 *
 * The colour scheme and the default target come from the page environment. The module
 * reads it when something first resolves, sets or configures the theme, never at import.
 * ADR-0147.
 */

import { pageEnvironment } from '@core/foundation/environment.js';
import { computed, scopedSignal, signal } from '@core/foundation/reactive.js';
import { scoped } from '@core/foundation/scope.js';
import { migrateLegacyKey, savePreference } from '@core/preferences/persistence.js';

/** @import { ThemeConfig, ThemeDefinition, ThemePreference } from '@core/appearance/types.js' */

/**
 * The preference this module owns. `storageKey` is the preference id, so the stored key
 * is `ui.component-state:theme:<storageKey>`. A value an older build wrote under the
 * bare key is adopted once, so saved themes survive the upgrade.
 */
const STATE_COMPONENT = 'theme';
const THEME_STATE_VERSION = 1;
const DEFAULT_STORAGE_KEY = 'ui.theme';
const BUILTIN_NAMES = /** @type {const} */ (['light', 'dark']);

/**
 * What one application configured, one per application scope. ADR-0152.
 *
 * `target` is the element the theme applies to, or null when there is none, as on a
 * server. It is undefined until a theme is first applied. `unwatch` stops following the
 * environment's colour scheme, and is undefined until the scheme is first read.
 *
 * @typedef {{
 *   definitions: Map<string, ThemeDefinition>,
 *   target: HTMLElement | null | undefined,
 *   storageKey: string,
 *   configured: boolean,
 *   appliedTokens: Set<string>,
 *   unwatch: (() => void) | undefined,
 * }} ThemeState
 */

const themeState = scoped(
  /** @returns {ThemeState} */
  () => ({
    definitions: new Map([
      ['light', { colorScheme: 'light', tokens: {} }],
      ['dark', { colorScheme: 'dark', tokens: {} }],
    ]),
    target: undefined,
    storageKey: DEFAULT_STORAGE_KEY,
    configured: false,
    appliedTokens: new Set(),
    unwatch: undefined,
  }),
);

/** The selected theme name, including the special `system` preference. */
/** @type {import('@core/foundation/types.js').Signal<ThemePreference>} */
export const theme = scopedSignal(() => signal(/** @type {ThemePreference} */ ('system')));

/** Whether the environment prefers dark. The first read starts following it. */
const systemDark = scopedSignal(() => {
  const environment = pageEnvironment();
  followColorScheme(environment);
  return signal(environment.colorScheme === 'dark');
});

/**
 * The concrete theme whose tokens are applied to the document.
 *
 * `system` resolves to the page environment's colour scheme and follows it, with or
 * without `configureTheme`. Reading it applies nothing.
 */
export const resolvedTheme = scopedSignal(() => {
  // A computed keeps the error of a page with no environment yet, and a scope keeps none.
  if (theme.peek() === 'system') systemDark.peek();
  return computed(() =>
    theme.value === 'system' ? (systemDark.value ? 'dark' : 'light') : theme.value,
  );
});

/** Names an application can show in a theme picker, in registration order. */
/** @type {import('@core/foundation/types.js').Signal<ReadonlyArray<ThemePreference>>} */
export const availableThemes = scopedSignal(() =>
  signal(/** @type {ReadonlyArray<ThemePreference>} */ (['system', ...BUILTIN_NAMES])),
);

/**
 * Register custom themes and restore the starting preference.
 *
 * @param {ThemeConfig} [next]
 */
export function configureTheme(next = {}) {
  const state = themeState();
  const { definitions, target, appliedTokens } = state;
  const environment = readEnvironment();
  const nextTarget = next.target ?? environment.documentElement;
  if (state.configured && target !== undefined && target !== null && target !== nextTarget) {
    for (const token of appliedTokens) target.style.removeProperty(token);
    delete target.dataset.theme;
    delete target.dataset.themePreference;
    target.style.colorScheme = '';
    appliedTokens.clear();
  }
  state.target = nextTarget;
  state.storageKey = next.storageKey ?? DEFAULT_STORAGE_KEY;

  for (const name of [...definitions.keys()]) {
    if (!BUILTIN_NAMES.includes(/** @type {'light' | 'dark'} */ (name))) definitions.delete(name);
  }

  for (const [name, definition] of Object.entries(next.themes ?? {})) {
    registerTheme(name, definition, false);
  }
  publishAvailableThemes();

  const fallback = next.defaultTheme ?? 'system';
  assertKnownTheme(fallback);
  const stored = readPreference();
  const starting = stored !== undefined && isKnownTheme(stored) ? stored : fallback;

  state.configured = true;
  setTheme(starting, { persist: false });
}

/**
 * Add or replace a named custom theme at runtime.
 *
 * @param {string} name
 * @param {ThemeDefinition} definition
 * @param {boolean} [publish]
 */
export function registerTheme(name, definition, publish = true) {
  if (name === 'system' || BUILTIN_NAMES.includes(/** @type {'light' | 'dark'} */ (name))) {
    throw new Error(`[theme] "${name}" is reserved.`);
  }
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) {
    throw new Error(`[theme] "${name}" must be a lowercase CSS identifier.`);
  }
  if (definition.colorScheme !== 'light' && definition.colorScheme !== 'dark') {
    throw new Error(`[theme] "${name}" must declare colorScheme as "light" or "dark".`);
  }

  const tokens = { ...(definition.tokens ?? {}) };
  for (const [token, value] of Object.entries(tokens)) {
    if (!/^--ui-[a-z0-9-]+$/u.test(token)) {
      throw new Error(`[theme] Custom token "${token}" must start with --ui-.`);
    }
    if (value.trim() === '') {
      throw new Error(`[theme] Custom token "${token}" must have a non-empty string value.`);
    }
  }

  const state = themeState();
  state.definitions.set(name, { colorScheme: definition.colorScheme, tokens });
  if (publish) publishAvailableThemes();
  if (state.configured && resolvedTheme.peek() === name) applyTheme();
}

/**
 * Select `system`, a built-in theme, or a registered custom theme.
 *
 * @param {ThemePreference} name
 * @param {{ persist?: boolean }} [options]
 */
export function setTheme(name, options = {}) {
  assertKnownTheme(name);
  theme.value = name;
  applyTheme();

  if (options.persist === false) return;
  // A failed save returns `false`, as in private browsing, and the theme still applies.
  savePreference(STATE_COMPONENT, themeState().storageKey, name, {
    schemaVersion: THEME_STATE_VERSION,
  });
}

function applyTheme() {
  // Null means no element, so only undefined reads the environment.
  const state = themeState();
  if (state.target === undefined) state.target = readEnvironment().documentElement;
  const { target: element, definitions, appliedTokens } = state;
  const resolved = resolvedTheme.peek();
  const definition = definitions.get(resolved);
  if (definition === undefined || element === null) return;

  element.dataset.theme = resolved;
  element.dataset.themePreference = theme.peek();
  element.style.colorScheme = definition.colorScheme;

  for (const token of appliedTokens) element.style.removeProperty(token);
  appliedTokens.clear();

  const entries = /** @type {Array<[string, string]>} */ (
    Object.entries(definition.tokens ?? {})
  );
  for (const [token, value] of entries) {
    element.style.setProperty(token, value);
    appliedTokens.add(token);
  }

  element.dispatchEvent(
    new CustomEvent('themechange', {
      detail: { theme: theme.peek(), resolvedTheme: resolved },
      bubbles: true,
      composed: true,
    }),
  );
}

/**
 * Read the colour scheme from the installed environment and follow it from now on.
 * `configureTheme` reads afresh each time, so a newly installed environment takes over.
 *
 * @returns {import('@core/foundation/types.js').PageEnvironment}
 */
function readEnvironment() {
  const environment = pageEnvironment();
  systemDark.value = environment.colorScheme === 'dark';
  followColorScheme(environment);
  return environment;
}

/**
 * Apply each change of the environment's colour scheme under `system`, in place of the
 * environment followed before.
 *
 * @param {import('@core/foundation/types.js').PageEnvironment} environment
 */
function followColorScheme(environment) {
  const state = themeState();
  state.unwatch?.();
  state.unwatch = environment.watchColorScheme((scheme) => {
    systemDark.value = scheme === 'dark';
    if (theme.peek() !== 'system') return;
    if (state.target === undefined) state.target = environment.documentElement;
    applyTheme();
  });
}

function publishAvailableThemes() {
  availableThemes.value = /** @type {ReadonlyArray<ThemePreference>} */ ([
    'system',
    ...themeState().definitions.keys(),
  ]);
}

/** @param {string} name @returns {boolean} */
function isKnownTheme(name) {
  return name === 'system' || themeState().definitions.has(name);
}

/** @param {string} name */
function assertKnownTheme(name) {
  if (!isKnownTheme(name)) {
    throw new Error(
      `[theme] Unknown theme "${name}". Available themes: ${availableThemes.peek().join(', ')}.`,
    );
  }
}

/**
 * The stored preference, or undefined when there's nothing to restore. `accept` drops a
 * theme the application no longer registers, and every other failure is already
 * `undefined`.
 *
 * @returns {string | undefined}
 */
function readPreference() {
  const { storageKey } = themeState();
  return migrateLegacyKey(STATE_COMPONENT, storageKey, storageKey, {
    schemaVersion: THEME_STATE_VERSION,
    accept: (raw) => (isKnownTheme(raw) ? raw : undefined),
  });
}
