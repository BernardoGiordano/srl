import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiDialog } from '@components/overlays/ui-dialog.js';

export class DialogPage extends SignalElement {
  asking = true;
}

await defineComponent({
  tag: 'dialog-page',
  element: DialogPage,
  module: import.meta.url,
  uses: [UiDialog],
});
