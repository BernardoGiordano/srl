/**
 * Light-DOM content projection, the equivalent of `<ng-content>`.
 *
 * Components render into light DOM because Tailwind v4 can't style a shadow root.
 * It registers theme values with `@property`, which shadow roots don't support, and
 * emits its variables on `:root`. `<slot>` only works in shadow DOM, so projection
 * is manual. Authored children are captured before the first render and put back at
 * `<x-content>` markers after each render. The authoring syntax matches the native
 * API.
 *
 * This module decides who owns a host's children. A host that upgrades over its own
 * earlier render, such as a prerendered page, keeps its authored and mounted nodes
 * and replaces the rest. ADR-0143.
 *
 * It also decides when such a host may take over. A carried host waits while the
 * host whose render carries it hasn't taken over, and a carried view waits for its
 * mount to place it again. ADR-0150.
 */

import { defineElementDefault } from '@core/elements/element-defaults.js';

/** @import { ContentBuckets } from '@core/elements/types.js' */

/** Slot name used for children that carry no `slot` attribute. */
const DEFAULT_SLOT = '';

const MARKER_TAG = 'x-content';
const HOST_ATTR = 'data-projects-content';
const MOUNT_ATTR = 'data-mounts-view';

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
 * Hosts that captured their content. A host that carries the mark and is missing
 * here still shows the render a snapshot carried.
 *
 * @type {WeakSet<Element>}
 */
const captured = new WeakSet();

/**
 * Carried views whose mount placed them again, so they may take over.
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

/**
 * The marker uses `display: contents`, so it disappears from layout. A wrapper
 * between a flex or grid parent and its children would break the parent's
 * utilities.
 *
 * `defineElementDefault` puts the rule in a layer below Tailwind's, so a class on
 * the marker still wins.
 */
defineElementDefault(MARKER_TAG, 'display:contents');

if (!customElements.get(MARKER_TAG)) {
  customElements.define(MARKER_TAG, class ContentMarker extends HTMLElement {});
}

/**
 * Remove the element's authored children and group them by slot name. Runs before
 * the first render.
 *
 * Removing the nodes up front means the result doesn't depend on when lit-html
 * clears its container.
 *
 * Every node moves, comments and whitespace included. A lit `ChildPart` is a range
 * between two anchor nodes, and an anchor left behind would make later renders
 * write to the wrong parent.
 *
 * Non-elements go to the default slot. A comment has no `slot` attribute, so a named
 * slot needs a whole element.
 *
 * Every host is marked, with or without children. The mark tells an ancestor's
 * `projectContent` where its markers end. ADR-0141.
 *
 * A host that already carries the mark holds its own earlier render, because it was
 * serialized or cloned after rendering. `takeOver` reads that render instead.
 *
 * @param {Element} host
 * @returns {ContentBuckets}
 * @internal
 */
export function captureContent(host) {
  const rendered = host.hasAttribute(HOST_ATTR);
  host.setAttribute(HOST_ATTR, '');
  captured.add(host);

  return rendered ? takeOver(host) : sortIntoBuckets(Array.from(host.childNodes));
}

/**
 * Whether a host must keep showing its earlier render instead of taking over now.
 * ADR-0150.
 *
 * - A carried host inside another host's earlier render waits. That host's takeover
 *   drops it or moves it, and a move connects it again.
 * - A carried view, the child of a mount point, waits until its mount places it
 *   again. `releaseView` lets it go.
 *
 * `resume` runs when a released view may take over. A host that waits is asked
 * again on every connect.
 *
 * @param {Element} host
 * @param {() => void} resume
 * @returns {boolean}
 * @internal
 */
export function waitsForTakeover(host, resume) {
  resumes.delete(host);
  if (!isCarried(host)) return false;

  const parent = host.parentElement;
  const owner = parent?.closest(`[${HOST_ATTR}]`);
  const waits =
    (owner !== null && owner !== undefined && !captured.has(owner)) ||
    (parent?.hasAttribute(MOUNT_ATTR) === true && !released.has(host));

  if (waits) resumes.set(host, resume);
  return waits;
}

/**
 * Whether an element still shows the render a snapshot carried, because it hasn't
 * taken over.
 *
 * @param {Element} element
 * @returns {boolean}
 * @internal
 */
export function isCarried(element) {
  return element.hasAttribute(HOST_ATTR) && !captured.has(element);
}

/**
 * Let a carried view take over, because its mount placed it again. A view still
 * inside another host's earlier render keeps waiting for that host. ADR-0150.
 *
 * @param {Element} view
 * @internal
 */
export function releaseView(view) {
  released.add(view);
  const resume = resumes.get(view);
  resumes.delete(view);
  resume?.();
}

/**
 * Read a host's earlier render and empty the host. ADR-0143.
 *
 * - The children of the host's own markers are authored content. They go to the
 *   buckets, as a fresh host's children would.
 * - The children of a mount point wait for the first render to draw the same mount
 *   point. The mount that placed them later keeps them or replaces them.
 * - Everything else is the earlier render, and the first render replaces it.
 *
 * @param {Element} host
 * @returns {ContentBuckets}
 */
function takeOver(host) {
  /** @type {EarlierRender} */
  const found = { authored: [], mounted: [] };
  readRender(host, host, [], found);
  const { authored, mounted } = found;

  const buckets = sortIntoBuckets(authored);
  for (const { nodes } of mounted) {
    for (const node of nodes) node.parentNode?.removeChild(node);
  }
  host.replaceChildren();

  if (mounted.length > 0) handovers.set(host, mounted);
  return buckets;
}

/**
 * Collect the authored and mounted nodes under `parent`, in document order.
 *
 * A marker inside a nested host belongs to that host, so the walk passes through it
 * like any other element of the render. Nodes under a marker or a mount point travel
 * together, so the walk stops there.
 *
 * @param {Element} host
 * @param {Element} parent
 * @param {readonly number[]} path
 * @param {EarlierRender} found
 */
function readRender(host, parent, path, found) {
  for (const [index, child] of Array.from(parent.children).entries()) {
    const at = [...path, index];

    if (child.localName === MARKER_TAG && child.closest(`[${HOST_ATTR}]`) === host) {
      found.authored.push(...child.childNodes);
      continue;
    }
    if (child.hasAttribute(MOUNT_ATTR)) {
      found.mounted.push({ path: at, tag: child.localName, nodes: Array.from(child.childNodes) });
      continue;
    }
    readRender(host, child, at, found);
  }
}

/**
 * Group nodes by slot name and detach them.
 *
 * @param {readonly Node[]} nodes
 * @returns {ContentBuckets}
 */
function sortIntoBuckets(nodes) {
  // A host with only whitespace doesn't project. Treating it as projecting would
  // make its first render synchronous and keep its buckets alive.
  const meaningful = nodes.some(
    (node) => node instanceof Element || node.nodeType === Node.COMMENT_NODE,
  );

  /** @type {ContentBuckets} */
  const buckets = new Map();
  if (!meaningful) return buckets;

  for (const node of nodes) {
    const name =
      node instanceof Element ? (node.getAttribute('slot') ?? DEFAULT_SLOT) : DEFAULT_SLOT;

    let bucket = buckets.get(name);
    if (bucket === undefined) {
      bucket = [];
      buckets.set(name, bucket);
    }
    bucket.push(node);
    node.parentNode?.removeChild(node);
  }

  return buckets;
}

/**
 * Fill this host's empty `<x-content>` markers from its captured buckets. Safe to
 * call after every render.
 *
 * - If lit reused a marker, it still holds the projected nodes and nothing moves.
 * - If lit replaced a marker, the new one is empty. Nodes move into it and keep
 *   their identity and listeners.
 *
 * A marker counts as filled when a captured node still sits in it. A caller's `*if`
 * can delete a branch, so having some child proves nothing.
 *
 * A replacement marker receives the old marker's current children, because the
 * captured list may still name a branch the application has since removed.
 *
 * @param {Element} host
 * @param {ContentBuckets} buckets
 * @internal
 */
export function projectContent(host, buckets) {
  handOver(host);
  if (buckets.size === 0) return;

  for (const marker of host.querySelectorAll(MARKER_TAG)) {
    // Skip markers that belong to a nested component.
    if (marker.closest(`[${HOST_ATTR}]`) !== host) continue;

    const bucket = buckets.get(marker.getAttribute('name') ?? DEFAULT_SLOT);
    if (bucket === undefined || bucket.length === 0) continue;
    if (bucket.some((node) => node.parentNode === marker)) continue;

    marker.append(...liveNodes(bucket));
  }
}

/**
 * The nodes to move. That is the previous marker's current children, or the
 * captured list on the first projection.
 *
 * @param {readonly Node[]} bucket
 * @returns {Node[]}
 */
function liveNodes(bucket) {
  for (const node of bucket) {
    const parent = node.parentNode;
    if (parent instanceof Element && parent.localName === MARKER_TAG) {
      return Array.from(parent.childNodes);
    }
  }
  return Array.from(bucket);
}

/**
 * Whether the host holds detached nodes that its first render puts back. Such a host
 * renders synchronously on connect, because a parent's `firstUpdated` can observe
 * the gap. ADR-0019.
 *
 * @param {Element} host
 * @param {ContentBuckets} buckets
 * @returns {boolean}
 * @internal
 */
export function holdsDetachedNodes(host, buckets) {
  return buckets.size > 0 || handovers.has(host);
}

/**
 * Mark an element whose children a mount places. A host that takes over its earlier
 * render keeps those children on screen until the mount places again. ADR-0143.
 *
 * @param {Element} container
 * @internal
 */
export function markMountPoint(container) {
  container.setAttribute(MOUNT_ATTR, '');
}

/**
 * Whether a mount placed this element's children.
 *
 * @param {Element} container
 * @returns {boolean}
 * @internal
 */
export function isMountPoint(container) {
  return container.hasAttribute(MOUNT_ATTR);
}

/**
 * Give each mount point of the first render what the same mount point held in the
 * earlier render. Runs once, after the first render.
 *
 * A mount point's nodes are dropped when the first render didn't draw it or already
 * filled it. A filled mount point holds a view its mount just placed, and that view
 * is newer than the earlier render.
 *
 * @param {Element} host
 */
function handOver(host) {
  const waiting = handovers.get(host);
  if (waiting === undefined) return;
  handovers.delete(host);

  for (const { path, tag, nodes } of waiting) {
    const point = elementAt(host, path);
    if (point === undefined || point.localName !== tag || point.childElementCount > 0) continue;
    markMountPoint(point);
    point.append(...nodes);
  }
}

/**
 * @param {Element} root
 * @param {readonly number[]} path
 * @returns {Element | undefined}
 */
function elementAt(root, path) {
  /** @type {Element | undefined} */
  let element = root;
  for (const index of path) {
    element = element.children[index];
    if (element === undefined) return undefined;
  }
  return element;
}
