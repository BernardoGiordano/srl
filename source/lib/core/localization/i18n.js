/**
 * Runtime internationalization that switches language without a reload.
 *
 * It rests on two signals. `t()` reads the message table, so a template that calls it
 * is subscribed, and a new table re-renders exactly those components. Both belong to
 * the application scope, so two requests on a server never share a language. ADR-0152.
 *
 * A bundle is a URL pattern containing `{locale}` that resolves to JSON. Registered
 * bundles merge, so a micro-frontend can ship its own translations. Keys are flattened
 * to dotted paths on load.
 *
 * `Intl` handles plurals and formatting. Pass `count`, and `Intl.PluralRules` picks the
 * category. `num`, `cur`, `dt` and `rel` wrap the formatters, cached per locale and
 * reactive like `t`.
 */

import { pageEnvironment } from '@core/foundation/environment.js';
import { pinFor, pinned } from '@core/foundation/pins.js';
import { batch, computed, scopedSignal, signal } from '@core/foundation/reactive.js';
import { scoped } from '@core/foundation/scope.js';
import { registerTemplateGlobals } from '@core/template/expression.js';
import { migrateLegacyKey, savePreference } from '@core/preferences/persistence.js';

/** @import { BundleRules, I18nConfig, MessageTable } from '@core/localization/types.js' */

/**
 * The chosen locale is stored through the preference module, so swapping the store
 * covers it too. `ui.locale` is an older key, adopted once so saved choices survive the
 * upgrade.
 */
const STATE_COMPONENT = 'locale';
const STATE_ID = 'ui.locale';
const LOCALE_STATE_VERSION = 1;

/** Locales written right to left. */
const RTL = new Set(['ar', 'fa', 'he', 'ur']);

/* ── State ─────────────────────────────────────────────────────────────── */

/**
 * The bundles one application registered, one per application scope. ADR-0152.
 *
 * `patterns` lists the URL patterns contributing messages, in registration order.
 * `rules` holds what a registered pattern loads under, and a shell bundle has none.
 * `fetched` holds tables by resolved bundle URL, so each bundle is fetched once.
 *
 * @typedef {{
 *   config: I18nConfig,
 *   patterns: string[],
 *   rules: Map<string, BundleRules>,
 *   fetched: Map<string, Promise<MessageTable>>,
 * }} Bundles
 */

const bundles = scoped(
  /** @returns {Bundles} */
  () => ({
    config: { defaultLocale: 'en', supportedLocales: ['en'], bundles: [] },
    patterns: [],
    rules: new Map(),
    fetched: new Map(),
  }),
);

/** The active locale. Read it to react to changes; write through `setLocale`. */
export const locale = scopedSignal(() => signal('en'));

/** Merged message table for the active locale. Read by `t`. */
const messages = scopedSignal(() => signal(emptyTable()));

/**
 * Read-only view of the message table.
 *
 * Components don't need it, because calling `t()` subscribes them. It serves a remote
 * built on another stack, which gets `onChange` callbacks. Watching `locale` alone
 * would miss a bundle merged at the same locale.
 *
 * @type {import('@core/foundation/types.js').ReadonlySignal<MessageTable>}
 */
export const messageTable = scopedSignal(() => computed(() => messages.value));

/** True while `setLocale` is fetching bundles. Bind it to disable a picker. */
export const isLoadingLocale = scopedSignal(() => signal(false));

/** Text direction for the active locale, for `dir` bindings. */
export const direction = scopedSignal(() =>
  computed(() => (RTL.has(baseLanguage(locale.value)) ? 'rtl' : 'ltr')),
);

/** The locales this application offers, with their names in their own language. */
export const availableLocales = scopedSignal(() =>
  computed(() =>
    bundles().config.supportedLocales.map((code) => ({ code, label: localeLabel(code) })),
  ),
);

/* ── Configuration ─────────────────────────────────────────────────────── */

/**
 * Apply the manifest's `i18n` block and load the starting locale.
 *
 * Startup awaits this before the first render, so no component flashes untranslated
 * text.
 *
 * @param {I18nConfig} next
 * @returns {Promise<void>}
 */
export async function configureI18n(next) {
  const state = bundles();
  const { patterns } = state;
  state.config = next;
  for (const pattern of next.bundles) {
    if (!patterns.includes(pattern)) patterns.push(pattern);
  }
  await setLocale(preferredLocale());
}

/**
 * Add a message bundle. It is safe after startup, and the merged table re-renders
 * whatever is on screen.
 *
 * A remote's bundle passes `rules`. `namespace` keeps only the keys under it, so a
 * remote can't replace a shell message. `pinned` loads a locale only when the page
 * pins its file, and reads an unpinned one as empty. ADR-0129.
 *
 * @param {string} pattern URL containing `{locale}`.
 * @param {BundleRules} [rules]
 * @returns {Promise<void>}
 */
export async function registerMessages(pattern, rules) {
  const state = bundles();
  if (state.patterns.includes(pattern)) return;
  state.patterns.push(pattern);
  if (rules !== undefined) state.rules.set(pattern, rules);
  messages.value = await mergeFor(locale.value);
}

/**
 * Switch locale.
 *
 * Both signals are written in one `batch`, so components re-render once with a matching
 * table and locale.
 *
 * @param {string} requested BCP-47 tag. Negotiated against the supported list.
 * @returns {Promise<void>}
 */
export async function setLocale(requested) {
  const next = negotiate(requested);
  if (next === locale.value && Object.keys(messages.value).length > 0) return;

  isLoadingLocale.value = true;
  try {
    const table = await mergeFor(next);
    batch(() => {
      messages.value = table;
      locale.value = next;
    });

    // A save that fails, as in private browsing, returns `false` and doesn't break
    // startup.
    savePreference(STATE_COMPONENT, STATE_ID, next, {
      schemaVersion: LOCALE_STATE_VERSION,
    });

    // A server has no element here, and writes both from the signals.
    const root = pageEnvironment().documentElement;
    if (root !== null) {
      root.lang = next;
      root.dir = direction.value;
    }
  } finally {
    isLoadingLocale.value = false;
  }
}

/* ── Translation ───────────────────────────────────────────────────────── */

/**
 * Translate a key.
 *
 * Reading `messages.value` subscribes the calling template to the message table.
 *
 * A missing key renders as the key itself and doesn't throw, so the defect is visible
 * without breaking the component.
 *
 * @param {string} key
 * @param {Readonly<Record<string, unknown>>} [params]
 * @returns {string}
 */
export function t(key, params) {
  const table = messages.value;

  let pattern = table[key];

  const count = params?.count;
  if (typeof count === 'number') {
    const category = pluralRules(locale.value).select(count);
    pattern = table[`${key}.${category}`] ?? table[`${key}.other`] ?? pattern;
  }

  // A key with no message renders as itself.
  if (pattern === undefined) return key;
  return params === undefined ? pattern : interpolate(pattern, params);
}

/**
 * Hoisted, because a regex literal is a new object per evaluation and this runs for
 * every parameterized `t()`. `replace` resets `lastIndex`, so sharing it is safe.
 */
const PLACEHOLDER = /\{(\w+)\}/gu;

/**
 * Fill `{name}` placeholders. Numbers and dates are formatted for the active locale, so
 * `{count}` reads `1.234` in Italian.
 *
 * @param {string} pattern
 * @param {Readonly<Record<string, unknown>>} params
 * @returns {string}
 */
function interpolate(pattern, params) {
  return pattern.replace(PLACEHOLDER, (all, name) => {
    if (typeof name !== 'string' || !(name in params)) return all;
    const value = params[name];
    if (typeof value === 'number') return num(value);
    if (value instanceof Date) return dt(value);
    if (value === null || value === undefined) return '';
    // Objects, functions and symbols render nothing, which beats `[object Object]`.
    if (typeof value === 'string') return value;
    if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
    return '';
  });
}

/* ── Formatters ────────────────────────────────────────────────────────── */

/**
 * Cached `Intl` formatters. Building one per render is measurable in a list, so they
 * are kept per locale and options.
 *
 * @type {Map<string, Intl.NumberFormat | Intl.DateTimeFormat | Intl.RelativeTimeFormat | Intl.PluralRules>}
 */
const formatters = new Map();

/**
 * Look up or build a formatter by a key the caller composes.
 *
 * Callers with fixed options pass a fixed key, so they skip stringifying an options
 * object on every call. Only `num` and `dt` with custom options stringify them.
 *
 * @template {Intl.NumberFormat | Intl.DateTimeFormat | Intl.RelativeTimeFormat | Intl.PluralRules} T
 * @param {string} key
 * @param {() => T} build
 * @returns {T}
 */
function memoize(key, build) {
  const existing = formatters.get(key);
  if (existing !== undefined) return /** @type {T} */ (existing);
  const built = build();
  formatters.set(key, built);
  return built;
}

/**
 * Format a number for the active locale.
 *
 * @param {number} value
 * @param {Intl.NumberFormatOptions} [options]
 * @returns {string}
 */
export function num(value, options) {
  const tag = locale.value;
  const key = options === undefined ? `number|${tag}` : `number|${tag}|${JSON.stringify(options)}`;
  return memoize(key, () => new Intl.NumberFormat(tag, options)).format(value);
}

/**
 * Format money. The currency comes from the data, never from the locale, so an Italian
 * user sees a dollar price in dollars.
 *
 * @param {number} value
 * @param {string} currency ISO 4217, e.g. `EUR`.
 * @returns {string}
 */
export function cur(value, currency) {
  const tag = locale.value;
  return memoize(
    `number|${tag}|currency=${currency}`,
    () => new Intl.NumberFormat(tag, { style: 'currency', currency }),
  ).format(value);
}

/** What `dt` formats with when the caller names no options. */
const DEFAULT_DATE_OPTIONS = /** @type {Intl.DateTimeFormatOptions} */ ({ dateStyle: 'medium' });

/**
 * Format a date or timestamp.
 *
 * @param {Date | number | string} value
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function dt(value, options) {
  const tag = locale.value;
  const key = options === undefined ? `date|${tag}` : `date|${tag}|${JSON.stringify(options)}`;
  return memoize(key, () => new Intl.DateTimeFormat(tag, options ?? DEFAULT_DATE_OPTIONS)).format(
    value instanceof Date ? value : new Date(value),
  );
}

/** The one options object `rel` uses. */
const RELATIVE_OPTIONS = /** @type {Intl.RelativeTimeFormatOptions} */ ({ numeric: 'auto' });

/**
 * Format a relative time, e.g. `3 days ago`.
 *
 * @param {number} value Signed; negative is in the past.
 * @param {Intl.RelativeTimeFormatUnit} unit
 * @returns {string}
 */
export function rel(value, unit) {
  const tag = locale.value;
  return memoize(
    `relative|${tag}`,
    () => new Intl.RelativeTimeFormat(tag, RELATIVE_OPTIONS),
  ).format(value, unit);
}

/**
 * @param {string} tag
 * @returns {Intl.PluralRules}
 */
function pluralRules(tag) {
  return memoize(`plural|${tag}`, () => new Intl.PluralRules(tag));
}

/* ── Loading ───────────────────────────────────────────────────────────── */

/**
 * Build the merged table for a locale.
 *
 * Bundles load in parallel and merge in registration order, so a later remote can
 * override a shell key. Fallback locales merge underneath, so a partial translation
 * falls back key by key.
 *
 * @param {string} tag
 * @returns {Promise<MessageTable>}
 */
async function mergeFor(tag) {
  const { patterns } = bundles();
  const chain = fallbackChain(tag);
  const tables = await Promise.all(
    chain.flatMap((candidate) => patterns.map((pattern) => load(pattern, candidate))),
  );

  // Reverse, so earlier chain entries win. The requested locale beats its base
  // language, which beats the default.
  const merged = emptyTable();
  for (const table of tables.reverse()) Object.assign(merged, table);
  return merged;
}

/**
 * @param {string} tag
 * @returns {string[]}
 */
function fallbackChain(tag) {
  const { defaultLocale } = bundles().config;
  const chain = [tag];
  const base = baseLanguage(tag);
  if (base !== tag) chain.push(base);
  if (!chain.includes(defaultLocale)) chain.push(defaultLocale);
  return chain;
}

/**
 * Load one bundle for a locale. A 404 or a failure yields an empty table, because a
 * missing translation file is normal during translation work. A file that fails its
 * pin is a failure too, so changed bytes read as untranslated text.
 *
 * The URL the pattern resolves to is the bundle's identity and cache key. `bundleFiles`
 * maps it to the hash-named file a build emitted.
 *
 * @param {string} pattern
 * @param {string} tag
 * @returns {Promise<MessageTable>}
 */
async function load(pattern, tag) {
  const url = pattern.replace('{locale}', tag);
  const { config, rules: rulesByPattern, fetched } = bundles();
  const rules = rulesByPattern.get(pattern);
  let pending = fetched.get(url);
  if (pending === undefined) {
    pending = fetchTable(config.bundleFiles?.[url] ?? url, rules?.pinned === true);
    fetched.set(url, pending);
  }
  const table = await pending;
  return rules?.namespace === undefined ? table : within(table, rules.namespace);
}

/**
 * @param {string} file
 * @param {boolean} pinnedOnly
 * @returns {Promise<MessageTable>}
 */
async function fetchTable(file, pinnedOnly) {
  if (pinnedOnly && pinFor(file) === undefined) return emptyTable();
  try {
    const response = await fetch(file, pinned(file));
    if (response.ok) return flatten(/** @type {unknown} */ (await response.json()));
  } catch {
    // Fall back to the locales already merged. An untranslated page beats a blank one.
  }
  return emptyTable();
}

/**
 * The keys of a table under one namespace, such as `billing.title` under `billing`.
 *
 * @param {MessageTable} table
 * @param {string} namespace
 * @returns {MessageTable}
 */
function within(table, namespace) {
  const prefix = `${namespace}.`;
  const kept = emptyTable();
  for (const [key, value] of Object.entries(table)) {
    if (key.startsWith(prefix)) kept[key] = value;
  }
  return kept;
}

/**
 * Flatten nested JSON to dotted keys, once at load.
 *
 * Keys that start with `$` are translator notes, such as `$comment`, and are skipped
 * here and by `verify-deps.mjs` alike.
 *
 * @param {unknown} value
 * @returns {MessageTable}
 */
function flatten(value) {
  const flat = emptyTable();

  /**
   * @param {unknown} node
   * @param {string} prefix
   */
  const walk = (node, prefix) => {
    if (typeof node !== 'object' || node === null) return;
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith('$')) continue;
      const path = prefix === '' ? key : `${prefix}.${key}`;
      if (typeof child === 'string') flat[path] = child;
      else if (typeof child === 'number') flat[path] = String(child);
      else if (typeof child === 'object' && child !== null) walk(child, path);
    }
  };

  walk(value, '');
  return flat;
}

/**
 * An empty message table with no prototype. Keys come from bundles and lookups may come
 * from data, so `t('constructor')` must find nothing and a `__proto__` entry must stay
 * a plain key.
 *
 * @returns {MessageTable}
 */
function emptyTable() {
  /** @type {unknown} */
  const table = Object.create(null);
  return /** @type {MessageTable} */ (table);
}

/* ── Negotiation ───────────────────────────────────────────────────────── */

/**
 * Pick the starting locale, from `?lang=`, then the stored choice, then the visitor's
 * languages, then the default. The URL and the languages come from the page
 * environment.
 *
 * `?lang=` wins, so a link can pin a language for a screenshot without changing the
 * user's saved choice.
 *
 * @returns {string}
 */
function preferredLocale() {
  const environment = pageEnvironment();
  const requested = environment.url.searchParams.get('lang');
  if (requested !== null && requested !== '') return requested;

  // `accept` checks only an old bare key. A saved preference comes back as stored, and
  // may name a locale this build dropped or hold something that isn't a tag, so the
  // result is checked again.
  const stored = /** @type {unknown} */ (
    migrateLegacyKey(STATE_COMPONENT, STATE_ID, STATE_ID, {
      schemaVersion: LOCALE_STATE_VERSION,
      accept: (raw) => (isSupported(raw) ? raw : undefined),
    })
  );
  if (typeof stored === 'string' && isSupported(stored)) return stored;

  for (const candidate of environment.languages) {
    if (isSupported(candidate)) return candidate;
  }
  return bundles().config.defaultLocale;
}

/**
 * @param {string} requested
 * @returns {string}
 */
function negotiate(requested) {
  return match(requested) ?? bundles().config.defaultLocale;
}

/**
 * Startup checks the stored choice and the browser's languages with this, so it
 * accepts exactly the tags `negotiate` resolves.
 *
 * @param {string} tag
 * @returns {boolean}
 */
function isSupported(tag) {
  return match(tag) !== undefined;
}

/**
 * The supported locale a requested tag resolves to, tried in this order:
 *
 * 1. The tag itself.
 * 2. Its base language, so `it-CH` reaches `it`.
 * 3. A locale with the same likely language and script, so `zh-Hans` and `zh-SG` reach
 *    `zh-CN`. `zh-TW` is written in Traditional script and does not. Among several
 *    matches, the one in the same region wins, then the first listed.
 *
 * It returns the supported tag, never the requested one, so the bundle URL, the stored
 * value and `lang` agree.
 *
 * @param {string} requested
 * @returns {string | undefined}
 */
function match(requested) {
  const supported = bundles().config.supportedLocales;
  if (supported.includes(requested)) return requested;

  const base = baseLanguage(requested);
  if (supported.includes(base)) return base;

  const wanted = maximize(requested);
  if (wanted === undefined) return undefined;

  /** @type {string | undefined} */
  let first;
  for (const code of supported) {
    const offered = maximize(code);
    if (offered === undefined) continue;
    if (offered.language !== wanted.language || offered.script !== wanted.script) continue;
    if (offered.region === wanted.region) return code;
    first ??= code;
  }
  return first;
}

/**
 * The tag with its likely script and region filled in, so `zh` reads as `zh-Hans-CN`.
 * A tag `Intl` rejects, such as a malformed `?lang=`, gives `undefined`.
 *
 * @param {string} tag
 * @returns {Intl.Locale | undefined}
 */
function maximize(tag) {
  try {
    return new Intl.Locale(tag).maximize();
  } catch {
    return undefined;
  }
}

/**
 * @param {string} tag
 * @returns {string}
 */
function baseLanguage(tag) {
  return tag.split('-')[0] ?? tag;
}

/**
 * @param {string} code
 * @returns {string}
 */
function localeLabel(code) {
  try {
    // Name each language in itself, so someone looking for Italian finds "italiano".
    const names = new Intl.DisplayNames([code], { type: 'language' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/* ── Template globals ──────────────────────────────────────────────────── */

/**
 * Expose the helpers above to every template by bare name, like Angular's built-in
 * pipes, so no component injects anything to translate.
 */
registerTemplateGlobals({
  t,
  num,
  cur,
  dt,
  rel,
  locale,
  direction,
  isLoadingLocale,
  availableLocales,
  setLocale,
});
