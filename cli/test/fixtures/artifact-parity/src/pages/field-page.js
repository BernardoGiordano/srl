import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { field } from '@core/forms/field.js';
import { group } from '@core/forms/group.js';
import { email, ordered, required } from '@core/forms/validators.js';
import { UiCombobox } from '@components/inputs/ui-combobox.js';
import { UiField } from '@components/inputs/ui-field.js';
import { UiFormError } from '@components/inputs/ui-form-error.js';

export class FieldPage extends SignalElement {
  messages = { taken: 'That code is taken' };
  cities = [{ value: 'rm', label: 'Rome' }, { value: 'pa', label: 'Paris' }];
  form = group({
    name: field('Ada "the first"', [required()]),
    email: field('ada@', [required(), email()]),
    code: field('7 < 8\nand more'),
    size: field('l'),
    news: field('true'),
    city: field('pa', [required()]),
    period: group({ since: field('2026-02-01'), until: field('2026-01-01') }, [ordered('since', 'until')]),
  });

  constructor() {
    super();
    const { email: address, code, news, period } = this.form.fields;
    address.touch();
    code.setServerError('taken');
    news.setDisabled(true);
    period.markSubmitted();
  }
}

await defineComponent({
  tag: 'field-page',
  element: FieldPage,
  module: import.meta.url,
  uses: [UiCombobox, UiField, UiFormError],
});
