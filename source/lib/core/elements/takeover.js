/**
 * Taking over a page that arrives already rendered.
 *
 * Every host of a prerendered page holds its own earlier render. This module decides
 * what happens to it, and every page runs it, because a clone of a live host holds an
 * earlier render too.
 *
 * - A carried host keeps showing its earlier render until it may connect. ADR-0150.
 * - A host that connects keeps its authored nodes and the views its mounts placed, and
 *   renders the rest again. ADR-0143.
 *
 * `@core/elements/carried.js` holds what only a prerendered page needs, which is the
 * routed chain, the visitor's input and the marks a loss leaves. Its document loads that
 * module, and no other page requests it. ADR-0169.
 *
 * Two attributes in the markup carry the facts. `data-projects-content` marks a host
 * that rendered, and `data-mounts-view` an element whose children a mount placed.
 */

import { settled } from '@core/elements/settled.js';

/** @import { RoutedChain, TakeoverShare } from '@core/elements/types.js' */

/**
 * The projection marker. `@core/elements/projection.js` fills it.
 *
 * @internal
 */
export const MARKER_TAG = 'x-content';

const HOST_ATTR = 'data-projects-content';
const MOUNT_ATTR = 'data-mounts-view';
const HOST = `[${HOST_ATTR}]`;

/**
 * Name of the User Timing mark each loss leaves. `@core/elements/carried.js` leaves it.
 *
 * Its `detail` is `{ message }`, which says what the document showed that the live page
 * didn't keep. A page without a loss leaves none. The development server, a build and a
 * field beacon read it without importing this module.
 */
export const TAKEOVER_MARK = 'srl:takeover';

/**
 * What one mount point held in a host's earlier render. `path` gives the element
 * indexes from the host down to the mount point.
 *
 * @typedef {{ path: readonly number[], tag: string, nodes: Node[] }} Handover
 */

/**
 * What a host's earlier render holds that outlives it. `authored` are the children
 * of the host's own markers, and `mounted` what each mount point showed.
 *
 * @typedef {{ authored: Node[], mounted: Handover[] }} EarlierRender
 */

/**
 * Mounted nodes waiting for the host's first render to draw their mount point.
 *
 * @type {WeakMap<Element, Handover[]>}
 */
const handovers = new WeakMap();

/**
 * Hosts that own their children. A host that carries the mark and is missing here still
 * shows the render a snapshot carried.
 *
 * @type {WeakSet<Element>}
 */
const live = new WeakSet();

/**
 * Carried views whose mount placed them again, so they may connect.
 *
 * @type {WeakSet<Element>}
 */
const released = new WeakSet();

/**
 * How each waiting host resumes its connect.
 *
 * @type {WeakMap<Element, () => void>}
 */
const resumes = new WeakMap();

/* ── The rules for a carried page ──────────────────────────────────────── */

/**
 * What this module and `@core/elements/carried.js` offer each other.
 *
 * They meet on the global object, because the document runs that module before the
 * library has arrived. Either one may come first. Its own functions are missing here
 * until it has run, and on a page that never loads it.
 *
 * @type {TakeoverShare}
 */
const share = (/** @type {Record<symbol, TakeoverShare>} */ (/** @type {unknown} */ (globalThis))[
  Symbol.for('srl.takeover')
] ??= {});

/**
 * Hold what the visitor does in the parts of the page that aren't live yet. Call it
 * before anything else runs.
 *
 * It returns nothing when there is nothing to wait for. A carried page whose document
 * didn't load the rules gets a promise for them. If they fail to load, the page still goes
 * live, and the browser reports the request.
 *
 * @returns {Promise<unknown> | undefined}
 * @internal
 */
export function prepareTakeover() {
  if (share.holdInput === undefined && document.querySelector(HOST) !== null) {
    return import('@core/elements/carried.js').catch(() => undefined);
  }
  share.holdInput?.();
  return undefined;
}

/**
 * The routed views a snapshot carried into `outlet`, or undefined on a page without the
 * rules for them.
 *
 * @param {Element} outlet the router's outlet
 * @param {string} nested the selector of the outlet inside a view
 * @param {string} href what the document answers, absolute
 * @returns {RoutedChain | undefined}
 * @internal
 */
export function carriedChain(outlet, nested, href) {
  return share.chain?.(outlet, nested, href);
}

/* ── A host and its earlier render ─────────────────────────────────────── */

/**
 * Whether an element still shows the render a snapshot carried, because it hasn't
 * taken over.
 *
 * @param {Element} element
 * @returns {boolean}
 * @internal
 */
export function isCarried(element) {
  return element.hasAttribute(HOST_ATTR) && !live.has(element);
}

share.isCarried = isCarried;
share.settled = settled;

/**
 * Whether a host may connect, or must keep showing its earlier render. ADR-0150.
 *
 * - A carried host inside another host's earlier render waits. That host's takeover
 *   drops it or moves it, and a move connects it again.
 * - A carried view, the child of a mount point, waits until its mount places it again
 *   with `placeView`.
 *
 * `resume` runs when a placed view may connect. A host that waits is asked again on
 * every connect.
 *
 * @param {Element} host
 * @param {() => void} resume
 * @returns {boolean}
 * @internal
 */
export function mayConnect(host, resume) {
  resumes.delete(host);
  if (!isCarried(host)) return true;

  const parent = host.parentElement;
  const owner = parent?.closest(HOST);
  const waits =
    (owner !== null && owner !== undefined && !live.has(owner)) ||
    (parent?.hasAttribute(MOUNT_ATTR) === true && !released.has(host));

  if (waits) resumes.set(host, resume);
  return !waits;
}

/**
 * Make `host` the owner of its children, and return the authored ones.
 *
 * Every host is marked, with or without children. The mark tells an ancestor's
 * projection where its own markers end. ADR-0141.
 *
 * A host that already carries the mark holds its own earlier render, because it was
 * serialized or cloned after rendering. ADR-0143.
 *
 * - The children of the host's own markers are authored content.
 * - The children of a mount point wait for the first render to draw the same mount
 *   point. The mount that placed them later keeps them or replaces them.
 * - Everything else is the earlier render, and the host is emptied of it.
 *
 * @param {Element} host
 * @returns {Node[]}
 * @internal
 */
export function claimChildren(host) {
  const rendered = host.hasAttribute(HOST_ATTR);

  // Read before the earlier render goes, because the input names places in it.
  if (rendered) share.repeatInput?.(host);

  host.setAttribute(HOST_ATTR, '');
  live.add(host);
  if (!rendered) return Array.from(host.childNodes);

  /** @type {EarlierRender} */
  const { authored, mounted } = readRender(host, host, [], { authored: [], mounted: [] });
  for (const node of [...authored, ...mounted.flatMap(({ nodes }) => nodes)]) {
    node.parentNode?.removeChild(node);
  }
  host.replaceChildren();

  if (mounted.length > 0) handovers.set(host, mounted);
  return authored;
}

/**
 * Collect the authored and mounted nodes under `parent` into `found`, in document order.
 *
 * A marker inside a nested host belongs to that host, so the walk passes through it
 * like any other element of the render. Nodes under a marker or a mount point travel
 * together, so the walk stops there.
 *
 * @param {Element} host
 * @param {Element} parent
 * @param {readonly number[]} path
 * @param {EarlierRender} found
 * @returns {EarlierRender} `found`
 */
function readRender(host, parent, path, found) {
  for (const [index, child] of Array.from(parent.children).entries()) {
    const at = [...path, index];

    if (child.localName === MARKER_TAG && child.closest(HOST) === host) {
      found.authored.push(...child.childNodes);
    } else if (child.hasAttribute(MOUNT_ATTR)) {
      found.mounted.push({ path: at, tag: child.localName, nodes: Array.from(child.childNodes) });
    } else {
      readRender(host, child, at, found);
    }
  }
  return found;
}

/**
 * Whether views of the host's earlier render wait for its first render.
 *
 * @param {Element} host
 * @returns {boolean}
 * @internal
 */
export function holdsViews(host) {
  return handovers.has(host);
}

/**
 * Give each mount point of the first render what the same mount point held in the
 * earlier render. Runs once, after the first render.
 *
 * A filled mount point holds a view its mount just placed, and that view is newer than
 * the earlier render. A mount point the first render didn't draw loses its view.
 *
 * @param {Element} host
 * @internal
 */
export function restoreViews(host) {
  const waiting = handovers.get(host);
  if (waiting === undefined) return;
  handovers.delete(host);

  for (const { path, tag, nodes } of waiting) {
    const point = path.reduce(
      (/** @type {Element | undefined} */ element, index) => element?.children[index],
      host,
    );
    if (point === undefined || point.localName !== tag) {
      const view = nodes.find((node) => node instanceof Element);
      if (view !== undefined) share.loseView?.(host, tag, view);
      continue;
    }
    if (point.childElementCount > 0) continue;
    point.setAttribute(MOUNT_ATTR, '');
    point.append(...nodes);
  }
}

/**
 * Show `view` as `container`'s only child. A view that is already there stays where it
 * is, and one a snapshot carried may then connect. ADR-0150.
 *
 * The container is marked, so a snapshot of the page names its mount points, and a host
 * that takes over keeps the view on screen until its mount places again. ADR-0143.
 *
 * @param {Element} container
 * @param {Element} view
 * @internal
 */
export function placeView(container, view) {
  container.setAttribute(MOUNT_ATTR, '');
  if (container.childNodes.length !== 1 || container.firstChild !== view) {
    for (const child of container.children) if (child !== view) share.loseInput?.(child);
    container.replaceChildren(view);
  }
  released.add(view);
  const resume = resumes.get(view);
  resumes.delete(view);
  resume?.();
}
