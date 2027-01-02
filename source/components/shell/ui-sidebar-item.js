import { nothing } from 'lit';
import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { currentPath } from '@core/navigation/router.js';

/**
 * One navigable row in a sidebar.
 *
 *     <ui-sidebar-item href="/settings/users" link-class="…" active-class="…">
 *       <svg …></svg>
 *       <span class="group-data-collapsed/sidebar:hidden">Users</span>
 *     </ui-sidebar-item>
 *
 * Everything inside the row is the consumer's. This element decides whether the row is the
 * current one. `/` matches only itself. Every other path matches itself and its subtree, and
 * `exact` turns that off.
 *
 * The result is published as `data-active` on the host, for styling descendants, and as
 * `active-class` on the anchor, for styling the row.
 */
export class UiSidebarItem extends SignalElement {
  static properties = {
    href: { type: String },
    exact: { type: Boolean },
    linkClass: { type: String, attribute: 'link-class' },
    activeClass: { type: String, attribute: 'active-class' },
  };

  href = '';
  exact = false;
  linkClass = '';
  activeClass = '';

  /**
   * Reads the router's path signal, so the row re-renders on navigation with no
   * subscription written anywhere.
   *
   * @returns {boolean}
   */
  get isActive() {
    const path = currentPath.value;
    if (this.href === '') return false;
    if (this.exact || this.href === '/') return path === this.href;
    return path === this.href || path.startsWith(`${this.href}/`);
  }

  get linkClasses() {
    return this.isActive ? `${this.linkClass} ${this.activeClass}` : this.linkClass;
  }

  /** `aria-current` is absent, not `false`, when the row is not the current page. */
  get currentAttr() {
    return this.isActive ? 'page' : nothing;
  }

  /** @param {Map<PropertyKey, unknown>} changed */
  updated(changed) {
    super.updated(changed);
    // Not a reactive property. It is derived from a signal the render already
    // read, so setting it here cannot loop and needs no declaration.
    this.toggleAttribute('data-active', this.isActive);
  }
}

await defineComponent({ tag: 'ui-sidebar-item', element: UiSidebarItem, module: import.meta.url });
