import { defineElementDefault } from '@core/elements/element-defaults.js';

/** @import { HeadContext, HeadMeta, RouteDef, RouteHead } from '@core/navigation/types.js' */

/**
 * The document head a navigation leaves. ADR-0157.
 *
 * Each level of the matched chain may declare a head. The heads merge root first, and
 * the document shows the fallback's head with the merged one written over it. A title
 * or `<meta>` no level names shows what the fallback says, so the head of a URL is the
 * same whether the visitor loaded it or navigated to it.
 *
 * Every element written here carries `data-srl-head`. Its value is what the fallback
 * says for that tag, or empty when the fallback has no such tag. A prerendered document
 * carries the marks, so a navigation away from it can give the fallback's head back.
 */

/**
 * The attribute that marks a written element. `cli/delivery/prerender.mjs` repeats it,
 * because the prerender reads the marked elements back.
 *
 * @internal
 */
export const HEAD_MARK = 'data-srl-head';

/**
 * One merged `<meta>`. `attribute` is the one that names it.
 *
 * @typedef {{ attribute: 'name' | 'property', key: string, content: string }} MetaTag
 */

/**
 * The merged head of one chain. `meta` is keyed by `name:<name>` or
 * `property:<property>`, in the order the chain first named each tag.
 *
 * @typedef {{ title: string | undefined, meta: ReadonlyMap<string, MetaTag> }} DocumentHead
 */

/**
 * One level of the matched chain, as the router hands it over.
 *
 * @typedef {{
 *   route: RouteDef,
 *   params: Readonly<Record<string, string>>,
 *   data: Readonly<Record<string, unknown>> | undefined,
 * }} HeadLevel
 */

/**
 * The head of a matched chain, root first. Runs each level's head function and refuses
 * a head that isn't one. Pure, so the router runs it before anything is published.
 *
 * @param {readonly HeadLevel[]} levels
 * @param {{ pathname: string, query: URLSearchParams }} location
 * @returns {DocumentHead}
 * @internal
 */
export function routeHead(levels, location) {
  /** @type {string | undefined} */
  let title;
  /** @type {Map<string, MetaTag>} */
  const meta = new Map();

  for (const { route, params, data } of levels) {
    if (route.head === undefined) continue;
    /** @type {HeadContext} */
    const context = { route, params, data: data ?? {}, ...location };
    const head = typeof route.head === 'function' ? route.head(context) : route.head;
    const where = `Route "${route.path}"`;

    if (typeof head !== 'object' || head === null) {
      throw new Error(`${where} has a head function that returned no object.`);
    }
    const declared = /** @type {RouteHead} */ (head);
    if (declared.title !== undefined) {
      if (typeof declared.title !== 'string') throw new Error(`${where} has a title that is not a string.`);
      title = declared.title;
    }
    for (const tag of declared.meta ?? []) {
      const merged = metaTag(tag, where);
      meta.set(`${merged.attribute}:${merged.key}`, merged);
    }
  }
  return { title, meta };
}

/**
 * @param {HeadMeta} tag
 * @param {string} where
 * @returns {MetaTag}
 */
function metaTag(tag, where) {
  const { name, property, content } = /** @type {Partial<Record<string, unknown>>} */ (tag);
  if (typeof content !== 'string') throw new Error(`${where} has a <meta> whose content is not a string.`);
  if (typeof name === 'string' && name !== '' && property === undefined) {
    return { attribute: 'name', key: name, content };
  }
  if (typeof property === 'string' && property !== '' && name === undefined) {
    return { attribute: 'property', key: property, content };
  }
  throw new Error(`${where} has a <meta> that needs exactly one of \`name\` and \`property\`.`);
}

/** The element that announces a new page title to screen readers. */
const ANNOUNCER_TAG = 'x-route-announcer';

/* Hidden from sight and kept in the accessibility tree. */
defineElementDefault(
  ANNOUNCER_TAG,
  'position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;' +
    'overflow:hidden;clip-path:inset(50%);white-space:nowrap',
);

/**
 * The head of one router's document, and the live region that announces its title.
 *
 * Screen readers don't read a title that changes without a page load, so a navigation
 * that changes it also writes it into the region. The entry navigation announces
 * nothing, because the browser reads the loaded document's title. The region exists
 * from the entry navigation on, because a region added together with its text may go
 * unheard.
 *
 * @internal
 */
export class PageHead {
  /** @type {HTMLElement | null} */
  #announcer = null;

  /**
   * Write `head` over the document's head.
   *
   * @param {DocumentHead} head
   * @param {{ announce: boolean }} options
   */
  commit(head, { announce }) {
    const before = document.title;
    writeTitle(head.title);
    writeMeta(head.meta);

    this.#announcer ??= announcer();
    if (announce && document.title !== before && document.title !== '') {
      this.#announcer.textContent = document.title;
    }
  }

  /** Remove the live region. The head stays as the last navigation left it. */
  stop() {
    this.#announcer?.remove();
    this.#announcer = null;
  }
}

/** @returns {HTMLElement} */
function announcer() {
  const element = document.createElement(ANNOUNCER_TAG);
  element.setAttribute('aria-live', 'assertive');
  element.setAttribute('aria-atomic', 'true');
  document.body.append(element);
  return element;
}

/**
 * @param {string | undefined} title
 */
function writeTitle(title) {
  let element = document.head.querySelector('title');
  if (title === undefined) {
    if (element === null || !element.hasAttribute(HEAD_MARK)) return;
    element.textContent = element.getAttribute(HEAD_MARK);
    element.removeAttribute(HEAD_MARK);
    return;
  }
  if (element === null) {
    element = document.createElement('title');
    element.setAttribute(HEAD_MARK, '');
    document.head.append(element);
  } else if (!element.hasAttribute(HEAD_MARK)) {
    element.setAttribute(HEAD_MARK, element.textContent ?? '');
  }
  if (element.textContent !== title) element.textContent = title;
}

/**
 * @param {ReadonlyMap<string, MetaTag>} meta
 */
function writeMeta(meta) {
  /** @type {Map<string, HTMLMetaElement>} */
  const present = new Map();
  for (const element of document.head.querySelectorAll('meta')) {
    const key = metaKey(element);
    if (key !== null && !present.has(key)) present.set(key, element);
  }

  for (const [key, { attribute, key: value, content }] of meta) {
    const element = present.get(key);
    if (element === undefined) {
      const added = document.createElement('meta');
      added.setAttribute(attribute, value);
      added.setAttribute('content', content);
      added.setAttribute(HEAD_MARK, '');
      document.head.append(added);
      continue;
    }
    if (!element.hasAttribute(HEAD_MARK)) element.setAttribute(HEAD_MARK, element.content);
    if (element.content !== content) element.setAttribute('content', content);
  }

  // A tag the fallback has gets its content back, and a tag it lacks goes.
  for (const [key, element] of present) {
    if (meta.has(key) || !element.hasAttribute(HEAD_MARK)) continue;
    const fallback = element.getAttribute(HEAD_MARK) ?? '';
    if (fallback === '') {
      element.remove();
      continue;
    }
    element.setAttribute('content', fallback);
    element.removeAttribute(HEAD_MARK);
  }
}

/**
 * @param {Element} element
 * @returns {string | null}
 */
function metaKey(element) {
  const name = element.getAttribute('name');
  if (name !== null) return `name:${name}`;
  const property = element.getAttribute('property');
  return property === null ? null : `property:${property}`;
}
