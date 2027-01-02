import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { html } from 'lit';
import { UiCombobox } from '@components/inputs/ui-combobox.js';

export class ComboboxPage extends SignalElement {
  yes = true;
  no = false;
  /** @type {import('@components/inputs/ui-combobox.js').ComboboxOption[]} */
  cities = [
    { value: 'rm', label: 'Rome', group: 'Italy' },
    { value: 'mi', label: 'Milan & Monza', group: 'Italy', disabled: true },
    { value: 'pa', label: 'Paris', group: 'France' },
  ];
  one = this.cities.slice(0, 1);
  two = this.cities.filter(({ disabled }) => !disabled);
  chip = (option) => html`<b>${option.label}</b>`;
  option = (option) => html`<i title=${option.value}>${option.label}</i>`;
  group = (name) => html`<u>${name}</u>`;
  expansion = (option) => html`<p>${option.label} in detail</p>`;
  search = (term, option) => option.label.includes(term);
  same = (left, right) => left.value === right.value;
  add = (term) => ({ value: term, label: term });
  nothing = () => html`<em>Nothing</em>`;
}

await defineComponent({
  tag: 'combobox-page',
  element: ComboboxPage,
  module: import.meta.url,
  uses: [UiCombobox],
});
