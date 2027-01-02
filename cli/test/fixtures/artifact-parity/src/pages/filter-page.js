import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { ANY_COLUMN } from '@components/data/filter-descriptor.js';
import { UiDynamicFilter } from '@components/data/ui-dynamic-filter.js';

export class FilterPage extends SignalElement {
  no = false;
  /** @type {import('@components/data/ui-dynamic-filter.js').FilterRule[]} */
  rules = [
    { ref: ANY_COLUMN, type: 'free' },
    { ref: 'paid', type: 'boolean', value: true, label: 'Paid', group: 'State' },
    { ref: 'state', type: 'option', value: 'open', label: 'Open', group: 'State' },
    { ref: 'day', type: 'date', value: '2026-03-01', label: 'March 1st' },
    { ref: 'team', type: 'children', group: 'Team', children: [{ value: 1, label: 'North' }, { value: 2, label: 'South' }] },
    { ref: 'owner', type: 'observer', group: 'Owner', children: () => Promise.resolve([{ value: 'ada', label: 'Ada' }]) },
    { ref: 'city', type: 'lazy', group: 'City', label: 'Load the cities', children: () => Promise.resolve([]) },
    { ref: 'town', type: 'typeahead', group: 'Town', label: 'Search the towns', children: () => Promise.resolve([]) },
    { ref: 'when', type: 'daterange', group: 'When', label: 'Between two days', presets: [{ label: 'March', value: '2026-03-01 to 2026-04-01' }] },
  ];
  /** @type {import('@components/data/ui-dynamic-filter.js').FilterRule[]} */
  preset = [{ ref: 'when', type: 'daterange', label: 'Between two days', presets: [{ label: 'March', value: '2026-03-01 to 2026-04-01', default: true }] }];

  /** The filter has no input that opens it. A visitor does, so this page does it for them. */
  updated(changed) {
    super.updated(changed);
    const filter = this.querySelector('#open ui-dynamic-filter');
    void filter.updateComplete.then(() => {
      filter.rangeEditor = 'when';
      filter.querySelector('ui-combobox').open = true;
    });
  }
}

await defineComponent({
  tag: 'filter-page',
  element: FilterPage,
  module: import.meta.url,
  uses: [UiDynamicFilter],
});
