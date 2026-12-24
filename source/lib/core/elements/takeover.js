/**
 * Taking over a page that arrives already rendered.
 *
 * Every host of a prerendered page holds its own earlier render. This module decides
 * what happens to it, from the first script to the last host.
 *
 * - A carried host keeps showing its earlier render until it may connect. ADR-0150.
 * - A host that connects keeps its authored nodes and the views its mounts placed, and
 *   renders the rest again. ADR-0143.
 * - The router claims the views the entry navigation names, as a `CarriedChain`.
 * - What a visitor clicked or typed while the page was carried is held, and repeated
 *   once its part of the page is live. ADR-0161.
 * - A view or an input that can't be kept leaves a `TAKEOVER_MARK`. ADR-0161.
 *
 * Two attributes in the markup carry the facts. `data-projects-content` marks a host
 * that rendered, and `data-mounts-view` an element whose children a mount placed.
 */

import { settled } from '@core/elements/settled.js';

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
 * Name of the User Timing mark each loss leaves.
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
  host.setAttribute(HOST_ATTR, '');
  live.add(host);
  if (!rendered) return Array.from(host.childNodes);

  // Read before the earlier render goes, because the input names places in it.
  repeatInput(host);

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
      if (view === undefined) continue;
      reportLoss(
        `The first render of ${name(host)} drew no <${tag}> where the document held ${name(view)}, ` +
          `so that view left the page. A mount point behind an *if, or inside a component that ` +
          `renders later, isn't there yet when its host takes over.`,
      );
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
    container.replaceChildren(view);
  }
  released.add(view);
  const resume = resumes.get(view);
  resumes.delete(view);
  resume?.();
}

/* ── The routed chain ──────────────────────────────────────────────────── */

/**
 * The routed views a snapshot carried, root first. The first navigation that places a
 * chain keeps the ones it names, and the rest leave with the old screen. ADR-0150.
 *
 * Each view is the only child of a mount point and still waits to connect. The next
 * mount point is the view's own nested outlet.
 *
 * @internal
 */
export class CarriedChain {
  /** @type {HTMLElement[]} */
  #views = [];

  /** Whether the visitor asked for another page, so losing this one is expected. */
  #left = false;

  /**
   * @param {Element} outlet the router's outlet
   * @param {string} nested the selector of the outlet inside a view
   */
  constructor(outlet, nested) {
    /** @type {Element | null} */
    let container = outlet;
    while (container?.hasAttribute(MOUNT_ATTR) === true && container.childElementCount === 1) {
      /** @type {Element | null} */
      const view = container.firstElementChild;
      if (!(view instanceof HTMLElement) || !isCarried(view)) break;
      this.#views.push(view);
      container = view.querySelector(nested);
    }
  }

  /** Whether no view is left to claim. */
  get empty() {
    return this.#views.length === 0;
  }

  /**
   * Which entering level keeps which view, by index into `tags`.
   *
   * `tags` names each level's element, root first. It is undefined for a level that
   * renders nothing, which is skipped, and null for one that builds its own element.
   * Pairing stops at the first level whose element differs, because the views below it
   * sit in an outlet that element will not have.
   *
   * @param {readonly (string | null | undefined)[]} tags
   * @returns {(HTMLElement | undefined)[]}
   */
  claim(tags) {
    /** @type {(HTMLElement | undefined)[]} */
    const claimed = [];
    let next = 0;
    for (const tag of tags) {
      if (tag === undefined) {
        claimed.push(undefined);
        continue;
      }
      const view = this.#views[next];
      if (view === undefined || view.localName !== tag) break;
      claimed.push(view);
      next += 1;
    }
    return claimed;
  }

  /** The visitor left for another URL before the entry navigation placed its chain. */
  leave() {
    this.#left = true;
  }

  /**
   * Remove the views `placed` doesn't keep, and stop offering any.
   *
   * @param {readonly (Element | null)[]} placed the chain's elements, root first
   */
  drop(placed) {
    const views = this.#views;
    this.#views = [];
    const gone = views.filter((view) => !placed.includes(view));
    for (const view of [...gone].reverse()) view.remove();

    const [first] = gone;
    if (first === undefined || this.#left) return;
    const drawn = placed.find((element) => element !== null && !views.includes(/** @type {HTMLElement} */ (element)));
    reportLoss(
      `The document showed ${name(first)}, and the entry navigation drew ` +
        `${drawn === undefined || drawn === null ? 'nothing' : name(drawn)} in its place. The routes ` +
        `answered this visit differently than the render the document holds.`,
    );
  }
}

/* ── The visitor's input ───────────────────────────────────────────────── */

/**
 * What the visitor did in one part of the page while it was carried. `clicks` holds the
 * last click on each element, and `edited` the controls they changed.
 *
 * @typedef {{ clicks: Map<Element, MouseEventInit>, edited: Set<FormControl> }} HeldInput
 */

/** @typedef {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} FormControl */

/**
 * One step down from an element to one of its children. `label` is there where the
 * position alone doesn't identify the child.
 *
 * @typedef {{ index: number, tag: string, label: string | null }} Step
 */

/**
 * The input held for each host or view that will take over as itself.
 *
 * @type {WeakMap<Element, HeldInput>}
 */
const held = new WeakMap();

/**
 * Elements whose click the browser answers itself. A link loads its page or reaches the
 * router, and a label or a field changes a control, which `change` reports.
 */
const ANSWERED =
  'a[href], area[href], label, select, textarea, summary, [popovertarget], [commandfor], ' +
  'input:not([type="button"], [type="submit"], [type="reset"], [type="image"])';

let holding = false;

/**
 * Hold what the visitor clicks and types in the parts of the page that aren't live yet.
 * Call it before anything else runs. It costs a page without carried hosts nothing.
 *
 * @internal
 */
export function holdInput() {
  if (holding || document.querySelector(HOST) === null) return;
  holding = true;
  document.addEventListener('click', holdClick, { capture: true });
  document.addEventListener('input', holdEdit, { capture: true });
  document.addEventListener('change', holdEdit, { capture: true });
}

/**
 * Keep a click on a carried element for later. Nobody else sees the event now, because
 * the elements around it that are live would otherwise see it twice.
 *
 * A form that names an `action` works without scripts, so its submission goes ahead. One
 * that names none would load this page again with its fields in the URL.
 *
 * @param {MouseEvent} event
 */
function holdClick(event) {
  const { target } = event;
  if (!(target instanceof Element) || !inCarried(target) || target.closest(ANSWERED) !== null) return;

  // An icon inside a button is redrawn with it, so the button stands for the click.
  const clicked = target.closest('button, input') ?? target;
  if (clicked instanceof HTMLButtonElement || clicked instanceof HTMLInputElement) {
    const submits = clicked.type === 'submit' || clicked.type === 'image';
    if (submits && (clicked.hasAttribute('formaction') || clicked.form?.hasAttribute('action') === true)) return;
  }

  event.preventDefault();
  event.stopImmediatePropagation();
  const { ctrlKey, shiftKey, altKey, metaKey, clientX, clientY, detail } = event;
  heldBy(clicked).clicks.set(clicked, { ctrlKey, shiftKey, altKey, metaKey, clientX, clientY, detail });
}

/** @param {Event} event */
function holdEdit({ target }) {
  if (
    (target instanceof HTMLInputElement && target.type !== 'file') ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    if (inCarried(target)) heldBy(target).edited.add(target);
  }
}

/** @param {Element} element */
function inCarried(element) {
  const host = element.closest(HOST);
  return host !== null && isCarried(host);
}

/**
 * The input held with `element`, filed under the nearest host that takes over as itself.
 * A carried view does, because its mount places it again. A host inside a render doesn't,
 * because the render draws a new one.
 *
 * @param {Element} element
 * @returns {HeldInput}
 */
function heldBy(element) {
  let owner = element;
  for (let host = element.closest(HOST); host !== null && isCarried(host); ) {
    owner = host;
    const parent = host.parentElement;
    if (parent?.hasAttribute(MOUNT_ATTR) === true) break;
    host = parent?.closest(HOST) ?? null;
  }
  let input = held.get(owner);
  if (input === undefined) {
    input = { clicks: new Map(), edited: new Set() };
    held.set(owner, input);
  }
  return input;
}

/**
 * Repeat what the visitor did in `host`'s earlier render, once its new render is done.
 * Typed values come first, so a click that submits a form sends them.
 *
 * @param {Element} host
 */
function repeatInput(host) {
  const input = held.get(host);
  if (input === undefined) return;
  held.delete(host);

  const edits = [...input.edited].map((control) => ({ steps: stepsTo(host, control), ...valueOf(control) }));
  const clicks = [...input.clicks].map(([element, init]) => ({ steps: stepsTo(host, element), init }));

  const repeat = async () => {
    await settled(host);
    for (const { steps, write, focused } of edits) {
      const control = elementAt(host, steps, 'edit');
      if (control === null) continue;
      write(/** @type {FormControl} */ (control));
      control.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
      if (focused && control instanceof HTMLElement) control.focus({ preventScroll: true });
    }
    for (const { steps, init } of clicks) {
      // The edit or click before this one may have drawn the page again.
      await settled(host);
      const element = elementAt(host, steps, 'click');
      if (element === null || element.matches(':disabled')) continue;
      element.dispatchEvent(
        new MouseEvent('click', { ...init, bubbles: true, cancelable: true, composed: true, view: window }),
      );
    }
  };
  repeat().catch((/** @type {unknown} */ cause) => {
    console.error(`${name(host)} did not repeat the visitor's input`, cause);
  });
}

/**
 * What a control holds now, as a function that writes it to another one.
 *
 * @param {FormControl} control
 * @returns {{ write: (to: FormControl) => void, focused: boolean }}
 */
function valueOf(control) {
  const focused = document.activeElement === control;
  if (control instanceof HTMLSelectElement) {
    const chosen = Array.from(control.options, (option) => option.selected);
    return {
      focused,
      write: (to) => {
        if (!(to instanceof HTMLSelectElement)) return;
        for (const [at, option] of Array.from(to.options).entries()) option.selected = chosen[at] === true;
      },
    };
  }
  if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
    const { checked } = control;
    return {
      focused,
      write: (to) => {
        if (to instanceof HTMLInputElement) to.checked = checked;
      },
    };
  }
  const { value } = control;
  return {
    focused,
    write: (to) => {
      to.value = value;
    },
  };
}

/**
 * The way from `root` down to `element`.
 *
 * A position identifies a child only among unlike siblings. Data may have moved since the
 * document was rendered, so a child with a sibling of its own tag also has to say the same
 * thing, and so does the element at the end.
 *
 * @param {Element} root
 * @param {Element} element
 * @returns {Step[]}
 */
function stepsTo(root, element) {
  /** @type {Step[]} */
  const steps = [];
  for (let child = element; child !== root; ) {
    const parent = child.parentElement;
    if (parent === null) break;
    const siblings = Array.from(parent.children);
    const alike = siblings.filter((sibling) => sibling.localName === child.localName).length > 1;
    const label = child === element ? controlLabel(child) : alike ? child.textContent : null;
    steps.unshift({ index: siblings.indexOf(child), tag: child.localName, label });
    child = parent;
  }
  return steps;
}

/**
 * The element `steps` leads to in the new render, or null when that render differs.
 *
 * @param {Element} root
 * @param {readonly Step[]} steps
 * @param {'click' | 'edit'} what
 * @returns {Element | null}
 */
function elementAt(root, steps, what) {
  let element = root;
  for (const [at, { index, tag, label }] of steps.entries()) {
    const child = element.children[index];
    const same =
      child?.localName === tag &&
      (label === null || label === (at === steps.length - 1 ? controlLabel(child) : child.textContent));
    if (child === undefined || !same) {
      reportLoss(
        `The visitor's ${what} on <${steps.at(-1)?.tag ?? root.localName}> in ${name(root)} was not ` +
          `repeated, because the live page draws something else there.`,
      );
      return null;
    }
    element = child;
  }
  return element;
}

/** What tells one control from another beside it. */
const LABELS = ['name', 'type', 'value', 'aria-label', 'title', 'alt'];

/**
 * What a control says it does, by its attributes and its content. Lit's comment markers
 * are random, so they are left out.
 *
 * @param {Element} control
 * @returns {string}
 */
function controlLabel(control) {
  const content = control.innerHTML.replace(/<!--[\s\S]*?-->/gu, '').trim();
  return JSON.stringify([...LABELS.map((attribute) => control.getAttribute(attribute)), content]);
}

/* ── Losses ────────────────────────────────────────────────────────────── */

/** @param {string} message */
function reportLoss(message) {
  performance.mark(TAKEOVER_MARK, { detail: { message } });
}

/** @param {Element} element */
function name(element) {
  return `<${element.localName}>`;
}
