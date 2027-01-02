import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';

/**
 * The page header strip. Projects its children unchanged and adds two things.
 *
 *  - `role="banner"`, unless the consumer set a role.
 *  - `data-stuck` once the page has scrolled past `stuck-offset`, so a header can grow a
 *    shadow without a scroll handler in the application.
 *
 *        <ui-topbar class="sticky top-0 data-stuck:shadow-md">
 *
 * The scroll listener is passive and ends with the element's lifetime.
 */
export class UiTopbar extends SignalElement {
  static properties = {
    stuckOffset: { type: Number, attribute: 'stuck-offset' },
  };

  /** Scroll position, in pixels, past which `data-stuck` appears. */
  stuckOffset = 0;

  connectedCallback() {
    super.connectedCallback();
    if (!this.hasAttribute('role')) this.setAttribute('role', 'banner');
    window.addEventListener('scroll', this.#onScroll, { passive: true, signal: this.lifetime });
    this.#onScroll();
  }

  #onScroll = () => {
    this.toggleAttribute('data-stuck', window.scrollY > this.stuckOffset);
  };
}

await defineComponent({ tag: 'ui-topbar', element: UiTopbar, module: import.meta.url });
