import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiAvatar } from '@components/shell/ui-avatar.js';

export class AvatarPage extends SignalElement {
}

await defineComponent({
  tag: 'avatar-page',
  element: AvatarPage,
  module: import.meta.url,
  uses: [UiAvatar],
});
