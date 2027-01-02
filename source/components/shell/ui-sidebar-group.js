import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { currentPath } from '@core/navigation/router.js';
import { nextElementId, optionalAttr } from '../internal/dom.js';

/**
 * A collapsible section of sidebar rows.
 *
 *     <ui-sidebar-group match="/settings" trigger-class="…" panel-class="…">
 *       <span slot="trigger" class="…">icon, label, chevron</span>
 *       <div class="…">
 *         <ui-sidebar-item …></ui-sidebar-item>
 *       </div>
 *     </ui-sidebar-group>
 *
 * It opens itself when the current route is inside it. A click still wins, so closing the
 * section you are inside stays closed.
 *
 * A click raises `open-change`, whose `detail` is the new `open`. A caller that keeps
 * the open state itself leaves `match` empty, binds `[.open]` and writes back what the event
 * says. The event does not bubble, because a group may sit inside another.
 *
 *     <ui-sidebar-group [.open]="isOpen(key)" (open-change)="setOpen(key, $event)">
 *
 * `slot="trigger"` has to sit on an element that exists when this component captures its
 * content, so a `*if` or `*for` has to go inside it. The default slot has no such rule. See
 * projection.js.
 */
export class UiSidebarGroup extends SignalElement {
  static properties = {
    open: { type: Boolean },
    match: { type: String },
    triggerClass: { type: String, attribute: 'trigger-class' },
    panelClass: { type: String, attribute: 'panel-class' },
    label: { type: String },
  };

  /** Authored or imperative state. `expanded` is what actually renders. */
  open = false;

  /** Path prefix that auto-opens this group. Empty means never. */
  match = '';

  triggerClass = '';
  panelClass = '';
  label = '';

  /** Has a human decided? Until then the route decides. */
  #chosen = false;

  #panelId = nextElementId('ui-sidebar-group');

  get panelId() {
    return this.#panelId;
  }

  /**
   * Reads the router's signal, which is what re-runs this on navigation.
   *
   * @returns {boolean}
   */
  get matchesPath() {
    const path = currentPath.value;
    if (this.match === '') return false;
    return path === this.match || path.startsWith(`${this.match}/`);
  }

  get expanded() {
    return this.#chosen ? this.open : this.open || this.matchesPath;
  }

  get expandedAttr() {
    return String(this.expanded);
  }

  get labelAttr() {
    return optionalAttr(this.label);
  }

  toggle() {
    this.open = !this.expanded;
    this.#chosen = true;
    // `open` may not have changed value, since closing a group that was open only
    // because the route matched sets false to false, and Lit schedules on change.
    // Ask explicitly rather than relying on the two agreeing.
    this.requestUpdate();
    this.dispatchEvent(new CustomEvent('open-change', { detail: this.open }));
  }

  /** @param {Map<PropertyKey, unknown>} changed */
  updated(changed) {
    super.updated(changed);
    this.toggleAttribute('data-open', this.expanded);
  }
}

await defineComponent({ tag: 'ui-sidebar-group', element: UiSidebarGroup, module: import.meta.url });
