import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiSidebar } from '@components/shell/ui-sidebar.js';
import { UiSidebarGroup } from '@components/shell/ui-sidebar-group.js';
import { UiSidebarItem } from '@components/shell/ui-sidebar-item.js';
import { UiSidebarToggle } from '@components/shell/ui-sidebar-toggle.js';

export class SidebarPage extends SignalElement {
  open = true;
}

await defineComponent({
  tag: 'sidebar-page',
  element: SidebarPage,
  module: import.meta.url,
  uses: [UiSidebar, UiSidebarGroup, UiSidebarItem, UiSidebarToggle],
});
