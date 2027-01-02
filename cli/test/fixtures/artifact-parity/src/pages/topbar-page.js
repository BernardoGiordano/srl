import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiTopbar } from '@components/shell/ui-topbar.js';

export class TopbarPage extends SignalElement {
}

await defineComponent({
  tag: 'topbar-page',
  element: TopbarPage,
  module: import.meta.url,
  uses: [UiTopbar],
});
