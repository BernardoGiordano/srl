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
 * - What a visitor did while the page was carried is held, and repeated once its part of
 *   the page is live and still shows the record they did it on. ADR-0161.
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
const MOUNT = `[${MOUNT_ATTR}]`;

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

  // Read before the earlier render goes, because the input names places in it.
  if (rendered) repeatInput(host);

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
      if (view === undefined) continue;
      reportLoss(
        `The first render of ${name(host)} drew no <${tag}> where the document held ${name(view)}, ` +
          `so that view left the page. A mount point behind an *if, or inside a component that ` +
          `renders later, isn't there yet when its host takes over.`,
      );
      loseInput(view);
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
    for (const child of container.children) if (child !== view) loseInput(child);
    container.replaceChildren(view);
  }
  released.add(view);
  const resume = resumes.get(view);
  resumes.delete(view);
  resume?.();
}

/* ── The routed chain ──────────────────────────────────────────────────── */

/**
 * The routed views a snapshot carried, root first, and what the visitor did in them. The
 * first navigation that places a chain keeps the views it names, and the rest leave with
 * the old screen. ADR-0150.
 *
 * The chain answers for one page, the URL the document was loaded for. What was done in
 * its views is repeated only there, because the router keeps a view whose element another
 * URL also names. ADR-0161.
 *
 * Each view is the only child of a mount point and still waits to connect. The next
 * mount point is the view's own nested outlet.
 *
 * @internal
 */
export class CarriedChain {
  /** @type {HTMLElement[]} */
  #views = [];

  /**
   * What is held in each view. It outlives `#views`, because a repeat may still run when
   * the visitor leaves.
   *
   * @type {HeldInput[]}
   */
  #inputs;

  #page;

  /** Whether the visitor asked for another page, so losing this one is expected. */
  #left = false;

  /**
   * @param {Element} outlet the router's outlet
   * @param {string} nested the selector of the outlet inside a view
   * @param {string} href what the document answers, absolute
   */
  constructor(outlet, nested, href) {
    this.#page = pageOf(href);

    /** @type {Element | null} */
    let container = outlet;
    while (container?.hasAttribute(MOUNT_ATTR) === true && container.childElementCount === 1) {
      /** @type {Element | null} */
      const view = container.firstElementChild;
      if (!(view instanceof HTMLElement) || !isCarried(view)) break;
      this.#views.push(view);
      container = view.querySelector(nested);
    }
    this.#inputs = this.#views.flatMap((view) => held.get(view) ?? []);
  }

  /**
   * The visitor asked for `href`. Unless it is the page the document shows, nothing they
   * did in the carried views is repeated, even if they come back.
   *
   * @param {string} href
   */
  leave(href) {
    if (pageOf(href) === this.#page) return;
    this.#left = true;
    this.#refuse();
  }

  /**
   * Which entering level of the chain at `href` keeps which view, by index into `tags`.
   * The entry may end on another page than it began, through a redirect, and then
   * nothing done in the views is repeated.
   *
   * `tags` names each level's element, root first. It is undefined for a level that
   * renders nothing, which is skipped, and null for one that builds its own element.
   * Pairing stops at the first level whose element differs, because the views below it
   * sit in an outlet that element will not have.
   *
   * @param {readonly (string | null | undefined)[]} tags
   * @param {string} href
   * @returns {(HTMLElement | undefined)[]}
   */
  claim(tags, href) {
    if (pageOf(href) !== this.#page) this.#refuse();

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

  /**
   * Remove the views `placed` doesn't keep, and stop offering any.
   *
   * @param {readonly (Element | null)[]} placed the chain's elements, root first
   */
  drop(placed) {
    const views = this.#views;
    this.#views = [];
    const gone = views.filter((view) => !placed.includes(view));
    const [first] = gone;
    if (first === undefined) return;

    loseInput(first);
    for (const view of gone.reverse()) view.remove();
    if (this.#left) return;

    const drawn = placed.find((element) => element !== null && !views.includes(/** @type {HTMLElement} */ (element)));
    reportLoss(
      `The document showed ${name(first)}, and the entry navigation drew ` +
        `${drawn === undefined || drawn === null ? 'nothing' : name(drawn)} in its place. The routes ` +
        `answered this visit differently than the render the document holds.`,
    );
  }

  #refuse() {
    for (const input of this.#inputs) input.refused = true;
  }
}

/**
 * What tells one page from another. The path and the query both name what a view shows,
 * and the fragment names a place in it. A trailing slash matches the same route.
 *
 * @param {string} href
 * @returns {string}
 */
function pageOf(href) {
  const { pathname, search } = new URL(href);
  return pathname.replace(/\/$/u, '') + search;
}

/* ── The visitor's input ───────────────────────────────────────────────── */

/**
 * What the visitor did in one part of the page while it was carried.
 *
 * `events` holds the last click on each element and the last submit of each form, in the
 * order they came. A control needs no event, because it holds what the visitor made of
 * it. `refused` says that this part of the page now shows something else, and `language`
 * is the document's own.
 *
 * @typedef {{ events: Map<Element, HeldEvent>, refused: boolean, language: string }} HeldInput
 */

/**
 * A click or a submit, with what each control held when it came.
 *
 * @typedef {{ event: Event, values: ControlValues }} HeldEvent
 */

/** @typedef {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} FormControl */

/** @typedef {ReadonlyMap<FormControl, string>} ControlValues */

/**
 * One thing to repeat on the live element `steps` leads to. It dispatches `event` again,
 * or gives the control `value`.
 *
 * @typedef {{ steps: Step[], event?: Event, value?: string }} Action
 */

/**
 * One step down from an element to one of its children. `label` is there where the
 * position alone doesn't identify the child.
 *
 * @typedef {{ index: number, tag: string, label: string | null }} Step
 */

/**
 * The input held for each carried host. Only a host that takes over as itself fills its
 * own.
 *
 * @type {WeakMap<Element, HeldInput>}
 */
const held = new WeakMap();

/** The browser lets no script choose a file, so a file input can't be given its value. */
const CONTROLS = 'input:not([type="file"]), textarea, select';

/**
 * Elements whose click the browser answers itself. A link loads its page or reaches the
 * router, and a label or a field changes a control, which holds the change.
 */
const ANSWERED =
  'a[href], area[href], label, select, textarea, summary, [popovertarget], [commandfor], ' +
  'input:not([type="button"], [type="submit"], [type="reset"], [type="image"])';

let listening = false;

/**
 * Hold what the visitor does in the parts of the page that aren't live yet. Call it
 * before anything else runs. It costs a page without carried hosts nothing.
 *
 * @internal
 */
export function holdInput() {
  for (const host of document.querySelectorAll(HOST)) {
    if (!isCarried(host) || held.has(host)) continue;
    held.set(host, { events: new Map(), refused: false, language: document.documentElement.lang });
    if (listening) continue;
    listening = true;
    document.addEventListener('click', holdClick, { capture: true });
    document.addEventListener('submit', holdSubmit, { capture: true });
  }
}

/** @param {MouseEvent} event */
function holdClick(event) {
  const { target } = event;
  if (!(target instanceof Element) || target.closest(ANSWERED) !== null) return;

  // An icon inside a button is redrawn with it, so the button stands for the click.
  const clicked = target.closest('button, input') ?? target;
  if (clicked instanceof HTMLButtonElement || clicked instanceof HTMLInputElement) {
    const submits = clicked.type === 'submit' || clicked.type === 'image';
    if (submits && submitsNatively(clicked.form, clicked)) return;
  }
  hold(clicked, event);
}

/**
 * Enter submits a form that has no submit button without clicking anything.
 *
 * @param {SubmitEvent} event
 */
function holdSubmit(event) {
  const { target, submitter } = event;
  if (target instanceof HTMLFormElement && !submitsNatively(target, submitter)) hold(target, event);
}

/**
 * A form that names an `action` works without scripts, so its submission goes ahead. One
 * that names none would load this page again with its fields in the URL.
 *
 * @param {HTMLFormElement | null} form
 * @param {HTMLElement | null} submitter
 */
function submitsNatively(form, submitter) {
  return submitter?.hasAttribute('formaction') === true || form?.hasAttribute('action') === true;
}

/**
 * Keep an event on a carried element for later. Nobody else sees it now, because the
 * live elements around the carried ones would otherwise see it twice.
 *
 * @param {Element} element
 * @param {Event} event
 */
function hold(element, event) {
  const owner = ownerOf(element);
  const events = held.get(owner)?.events;
  if (events === undefined) return;

  event.preventDefault();
  event.stopImmediatePropagation();

  // Deleted first, so an element pressed again moves to the end.
  events.delete(element);
  events.set(element, { event, values: valuesIn(owner) });
}

/**
 * The nearest host around `element` that takes over as itself. A carried view does,
 * because its mount places it again. A host inside a render doesn't, because the render
 * draws a new one.
 *
 * @param {Element} element
 * @returns {Element}
 */
function ownerOf(element) {
  let owner = element;
  for (let host = element.closest(HOST); host !== null && isCarried(host); ) {
    owner = host;
    const parent = host.parentElement;
    if (parent?.hasAttribute(MOUNT_ATTR) === true) break;
    host = parent?.closest(HOST) ?? null;
  }
  return owner;
}

/**
 * Repeat what the visitor did in `host`'s earlier render, once its new render is done.
 * Call it while the earlier render is still there.
 *
 * @param {Element} host
 */
function repeatInput(host) {
  const input = held.get(host);
  if (input === undefined) return;

  const actions = takeActions(host, input);
  const active = host.contains(document.activeElement) ? document.activeElement : null;
  if (actions.length === 0 && active === null) return;

  const record = recordIn(host);
  const focused = active === null ? [] : stepsTo(host, active);

  const repeat = async () => {
    await settled(host);
    const now = recordIn(host);
    // A translated title names no other record.
    const translated = input.language !== document.documentElement.lang;
    const changedTitle = record?.title !== now?.title && !translated;
    const changedText = record?.text !== now?.text;

    // A view its host moved is still the same element, and moving it took the focus.
    if (active !== null && document.activeElement === document.body) {
      const target = active.isConnected ? active : elementAt(host, focused);
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }

    for (const action of actions) {
      const { steps, event, value } = action;
      // The action before this one may have drawn the page again.
      await settled(host);
      const element = elementAt(host, steps);

      if (input.refused || !host.isConnected) reportInput(host, action, GONE);
      else if (event === undefined ? changedTitle : changedText) reportInput(host, action, CHANGED);
      else if (element === null || element.matches(':disabled')) reportInput(host, action, REDRAWN);
      else if (event === undefined) write(/** @type {FormControl} */ (element), value ?? '');
      else dispatchAgain(element, event);
    }
  };
  repeat().catch((/** @type {unknown} */ cause) => {
    console.error(`${name(host)} did not repeat the visitor's input`, cause);
  });
}

/**
 * Report what the visitor did in a carried view that leaves the page, and in the views
 * inside it.
 *
 * @param {Element} view
 */
function loseInput(view) {
  for (const host of [view, ...view.querySelectorAll(`${MOUNT} > ${HOST}`)]) {
    const input = held.get(host);
    if (input === undefined) continue;
    for (const action of takeActions(host, input)) reportInput(host, action, GONE);
  }
}

/**
 * What the visitor did in `host`, oldest first. Each control gets the value it held when
 * an event came, just before that event, and the value it holds now after the last one.
 *
 * A control that holds what it held before gets nothing. The first value compared is the
 * document's own, so a change made before any script ran counts too.
 *
 * @param {Element} host
 * @param {HeldInput} input
 * @returns {Action[]}
 */
function takeActions(host, input) {
  held.delete(host);

  /** @type {Action[]} */
  const actions = [];
  const last = valuesIn(host);
  /** @type {ControlValues} */
  let before = new Map([...last.keys()].map((control) => [control, documentValue(control)]));

  /** @param {ControlValues} values */
  const change = (values) => {
    for (const [control, value] of values) {
      // Choosing another radio button clears this one, which the browser tells nobody.
      if (value === before.get(control) || (control.type === 'radio' && value === '')) continue;
      actions.push({ steps: stepsTo(host, control), value });
    }
    before = values;
  };

  for (const [element, { event, values }] of input.events) {
    change(values);
    actions.push({ steps: stepsTo(host, element), event });
  }
  change(last);
  return actions;
}

/**
 * What each control of `host` holds, without those of the views it mounts.
 *
 * @param {Element} host
 * @returns {ControlValues}
 */
function valuesIn(host) {
  return new Map(
    /** @type {FormControl[]} */ (ownOf(host, CONTROLS)).map((control) => [control, valueOf(control)]),
  );
}

/**
 * @param {Element} host
 * @param {string} selector
 * @returns {Element[]} the matches in `host` that no mounted view holds
 */
function ownOf(host, selector) {
  return [...host.querySelectorAll(selector)].filter((element) => !host.contains(element.closest(MOUNT)));
}

/**
 * @param {FormControl} control
 * @returns {control is HTMLInputElement}
 */
function isCheckable(control) {
  return control.type === 'checkbox' || control.type === 'radio';
}

/**
 * What a control holds, as text that `write` can give to another one.
 *
 * @param {FormControl} control
 * @returns {string}
 */
function valueOf(control) {
  if (control instanceof HTMLSelectElement) {
    return Array.from(control.options, (option) => (option.selected ? '1' : '0')).join('');
  }
  if (isCheckable(control)) return control.checked ? 'on' : '';
  return control.value;
}

/**
 * What the document gave a control, whatever it holds now. Resetting a form answers it
 * for every type, with the value a range or a colour gets when the markup names none.
 *
 * @param {FormControl} control
 * @returns {string}
 */
function documentValue(control) {
  const form = document.createElement('form');
  const copy = /** @type {FormControl} */ (control.cloneNode(true));
  copy.removeAttribute('form');
  form.append(copy);
  form.reset();
  return valueOf(copy);
}

/**
 * Give a control a value as the visitor would. A checkbox is clicked, because a handler
 * may listen for that, and one that already holds its value is left alone.
 *
 * @param {FormControl} control
 * @param {string} value
 */
function write(control, value) {
  if (isCheckable(control)) {
    if (valueOf(control) !== value) control.click();
    return;
  }
  if (control instanceof HTMLSelectElement) {
    for (const [at, option] of Array.from(control.options).entries()) option.selected = value[at] === '1';
  } else {
    control.value = value;
  }
  control.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Dispatch a held event on its live element. A click by a pointer comes with the press
 * before it, which some components answer instead.
 *
 * @param {Element} element
 * @param {Event} event
 */
function dispatchAgain(element, event) {
  if (element instanceof HTMLFormElement && event.type === 'submit') {
    element.requestSubmit();
    return;
  }

  // An event holds every member its constructor reads.
  const click = /** @type {MouseEvent} */ (event);
  if (click.detail > 0) {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      element.dispatchEvent(new PointerEvent(type, click));
    }
  }
  element.dispatchEvent(new PointerEvent('click', click));
}

/**
 * What tells the record `host` shows from another one, or null for a shell.
 *
 * - `title` is what its `<h1>` says. Another title means another record.
 * - `text` is all its text and where its links and images point. A difference may mean
 *   another record, which is too much doubt for a click.
 *
 * A shell draws the frame around the routed views. It shows no record, and it greets a
 * visitor the document didn't know.
 *
 * @param {Element} host
 * @returns {{ title: string, text: string } | null}
 */
function recordIn(host) {
  if (host.parentElement?.hasAttribute(MOUNT_ATTR) !== true && host.querySelector(MOUNT) !== null) return null;
  return {
    title: ownOf(host, 'h1').map(textOf).join(''),
    text: textOf(host),
  };
}

/**
 * @param {Node} node
 * @returns {string} its text and its addresses, without the views it mounts
 */
function textOf(node) {
  if (node instanceof Text) return node.data.replace(/\s+/gu, '');
  if (!(node instanceof Element)) return '';
  const address = node.getAttribute('href') ?? node.getAttribute('src') ?? '';
  return node.hasAttribute(MOUNT_ATTR) ? '' : address + Array.from(node.childNodes, textOf).join('');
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
    const siblings = childrenOf(parent);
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
 * @returns {Element | null}
 */
function elementAt(root, steps) {
  let element = root;
  for (const [at, { index, tag, label }] of steps.entries()) {
    const child = childrenOf(element)[index];
    if (child?.localName !== tag) return null;
    if (label !== null && label !== (at === steps.length - 1 ? controlLabel(child) : child.textContent)) return null;
    element = child;
  }
  return element;
}

/**
 * A form answers `children` with its field of that name, so the elements are asked for.
 *
 * @param {Element} element
 * @returns {Element[]}
 */
function childrenOf(element) {
  return [...element.querySelectorAll(':scope > *')];
}

/** What tells one control from another beside it. */
const LABELS = ['name', 'type', 'value', 'aria-label', 'title', 'alt'];

/**
 * What a control says it does, by its attributes, its text and its markup.
 *
 * Lit's comment markers are random and a generated id counts up, so the markup is
 * compared without comments and digits. A form's markup follows its state, so its text
 * stands for it.
 *
 * @param {Element} control
 * @returns {string}
 */
function controlLabel(control) {
  const markup = control instanceof HTMLFormElement ? '' : control.innerHTML.replace(/<!--[\s\S]*?-->|\d+/gu, '').trim();
  return JSON.stringify([...LABELS.map((attribute) => control.getAttribute(attribute)), control.textContent, markup]);
}

/* ── Losses ────────────────────────────────────────────────────────────── */

const GONE = 'the page now shows something else';
const CHANGED = "the live page doesn't say what the document said";
const REDRAWN = 'the live page draws something else there';

/**
 * Report an action nobody will repeat. The message names elements and never what the
 * visitor typed.
 *
 * @param {Element} host
 * @param {Action} action
 * @param {string} why
 */
function reportInput(host, { steps, event }, why) {
  reportLoss(
    `The visitor's ${event?.type ?? 'edit'} on <${steps.at(-1)?.tag ?? host.localName}> in ${name(host)} ` +
      `was not repeated, because ${why}.`,
  );
}

/** @param {string} message */
function reportLoss(message) {
  performance.mark(TAKEOVER_MARK, { detail: { message } });
}

/** @param {Element} element */
function name(element) {
  return `<${element.localName}>`;
}
