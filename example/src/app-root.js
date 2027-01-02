import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { attachRouter } from '@core/navigation/router.js';

import { createRoutes } from './routes.js';

/**
 * The root element, which holds only the route outlet.
 *
 * `/login` and the standalone error pages render without the sidebar and header, so the
 * chrome is a route. `shell-layout.js` is a layout route whose children are every screen
 * inside the application, and it carries `requireSession` for all of them. Its sidebar,
 * topbar and their state survive every navigation inside the application.
 */
export class AppRoot extends SignalElement {
  onMount() {
    void attachRouter(this, createRoutes());
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
