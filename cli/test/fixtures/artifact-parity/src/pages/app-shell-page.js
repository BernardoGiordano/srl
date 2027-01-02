import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiAppShell } from '@components/shell/ui-app-shell.js';
import { UiSidebar } from '@components/shell/ui-sidebar.js';
import { UiSidebarToggle } from '@components/shell/ui-sidebar-toggle.js';

export class AppShellPage extends SignalElement {
  open = true;
}

await defineComponent({
  tag: 'app-shell-page',
  element: AppShellPage,
  module: import.meta.url,
  uses: [UiAppShell, UiSidebar, UiSidebarToggle],
});
