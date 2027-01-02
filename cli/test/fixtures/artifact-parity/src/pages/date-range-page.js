import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiDateRange } from '@components/inputs/ui-date-range.js';

export class DateRangePage extends SignalElement {
}

await defineComponent({
  tag: 'date-range-page',
  element: DateRangePage,
  module: import.meta.url,
  uses: [UiDateRange],
});
