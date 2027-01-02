import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { html } from 'lit';
import { UiTable } from '@components/data/ui-table.js';
import { UiTableColumn } from '@components/data/ui-table-column.js';

export class TablePage extends SignalElement {
  two = 2;
  rows = ['Ada', 'Bea', 'Cleo & co', 'Dora'].map((name, at) => ({ id: at + 1, name, value: (at + 1) * 1000, team: { id: at % 2, name: at % 2 ? 'South' : 'North' } }));
  many = Array.from({ length: 200 }, (_, at) => ({ id: at, name: `Row ${at}`, value: at, team: { name: 'North' } }));
  /** @type {import('@components/data/filter-descriptor.js').FilterDescriptor[]} */
  filters = [{ ref: 'team', key: 'team.name', match: 'equals', value: 'North' }];
  long = (row) => row.name.length > 3;
  key = (row) => `person-${row.id}`;
  chosen = ['person-1', 'person-3'];
  old = (row) => row.id < 4;
  worth = (row) => row.value;
  money = (row) => html`<data value=${row.value}>${row.value.toFixed(2)} €</data>`;
}

await defineComponent({
  tag: 'table-page',
  element: TablePage,
  module: import.meta.url,
  uses: [UiTable, UiTableColumn],
});
