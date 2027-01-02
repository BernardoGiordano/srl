import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiMenu } from '@components/shell/ui-menu.js';

export class MenuPage extends SignalElement {
  open = true;
  names = ['Ada', 'Bea'];
}

await defineComponent({
  tag: 'menu-page',
  element: MenuPage,
  module: import.meta.url,
  uses: [UiMenu],
});
