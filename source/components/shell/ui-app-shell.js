import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { effect } from '@core/foundation/reactive.js';
import { currentPath } from '@core/navigation/router.js';

/**
 * The outermost region of an enterprise layout, with a sidebar beside everything
 * else and an off-canvas drawer on small screens.
 *
 *     <ui-app-shell class="flex min-h-screen" backdrop-class="fixed inset-0 z-20 bg-black/40">
 *       <ui-sidebar slot="sidebar" class="...">…</ui-sidebar>
 *       <div class="flex min-w-0 flex-1 flex-col">…</div>
 *     </ui-app-shell>
 *
 * It renders no wrapper. The host is the flex or grid container, and the two `<x-content>`
 * markers are `display: contents`, so the projected sidebar and main column are the direct
 * flex items.
 *
 *  - `data-drawer-open` on the host lets CSS place the sidebar, as in
 *    `group-data-drawer-open:translate-x-0`.
 *  - Escape and a navigation close the drawer.
 *  - A backdrop element is rendered only while the drawer is open, and the application
 *    supplies its classes.
 */
export class UiAppShell extends SignalElement {
  static properties = {
    // Reflected as `data-*` rather than as a bare `drawer-open` attribute so it
    // is addressable with Tailwind's `data-drawer-open:` variant, on this
    // element and on descendants through `group-data-drawer-open:`. A bare
    // attribute needs an arbitrary variant, which nobody writes twice.
    drawerOpen: { type: Boolean, reflect: true, attribute: 'data-drawer-open' },
    backdropClass: { type: String, attribute: 'backdrop-class' },
  };

  drawerOpen = false;

  /** Classes for the backdrop. Empty means an invisible, still-clickable one. */
  backdropClass = '';

  /** @type {(() => void) | undefined} */
  #stopWatchingRoute;

  connectedCallback() {
    super.connectedCallback();

    // Subscriptions are set up here and torn down in onDestroy, rather than in
    // onMount, because onMount fires once for the life of the instance while
    // onDestroy fires on every disconnect. Pairing them the other way leaves a
    // reattached element permanently unsubscribed.
    let previous = currentPath.value;
    this.#stopWatchingRoute = effect(() => {
      const next = currentPath.value;
      if (next === previous) return;
      previous = next;
      this.drawerOpen = false;
    });

    window.addEventListener('keydown', this.#onKeydown, { signal: this.lifetime });
  }

  onDestroy() {
    this.#stopWatchingRoute?.();
    this.#stopWatchingRoute = undefined;
  }

  /** @param {KeyboardEvent} event */
  #onKeydown = (event) => {
    if (event.key === 'Escape') this.closeDrawer();
  };

  toggleDrawer() {
    this.drawerOpen = !this.drawerOpen;
  }

  closeDrawer() {
    this.drawerOpen = false;
  }
}

await defineComponent({ tag: 'ui-app-shell', element: UiAppShell, module: import.meta.url });
