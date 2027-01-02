import { nodes, put } from './ask.js';

const SIZES = '<option value="s">Small</option><option value="m" selected>  Medium \n size </option><option>Large</option>';

export const controls = {
  'a select says what its markup selects': (stage) => {
    const select = put(stage, `<select>${SIZES}</select>`);
    return [select.value, select.selectedIndex, select.options.length, select.length, [...select.selectedOptions].map(({ text }) => text), select.type];
  },
  'a select without a selected option': (stage) => {
    const select = put(stage, '<select><option disabled>No</option><option>Yes</option></select>');
    return [select.value, select.selectedIndex];
  },
  'a select with two selected options': (stage) => {
    const select = put(stage, '<select><option selected>1</option><option selected>2</option><option>3</option></select>');
    return [select.value, [...select.options].map(({ selected }) => selected)];
  },
  'a select is given a value': (stage) => {
    const select = put(stage, `<select>${SIZES}</select>`);
    const said = [];
    for (const value of ['Large', 's', 'nonsense']) {
      select.value = value;
      said.push([select.value, select.selectedIndex]);
    }
    return [...said, stage.innerHTML];
  },
  'a select is given an index': (stage) => {
    const select = put(stage, `<select>${SIZES}</select>`);
    select.selectedIndex = 2;
    const said = [select.value];
    select.options[0].selected = true;
    return [...said, select.value, [...select.options].map(({ selected }) => selected), select.querySelector('option:checked')?.value];
  },
  'a select gains its options later': (stage) => {
    const select = put(stage, '<select></select>');
    const before = [select.value, select.selectedIndex];
    select.append(...nodes('<optgroup label="g"><option value="a">A</option></optgroup>'));
    select.append(Object.assign(document.createElement('option'), { value: 'b', text: 'B', selected: true }));
    return [before, select.value, stage.innerHTML];
  },
  'a select that takes several': (stage) => {
    const select = put(stage, `<select multiple>${SIZES}</select>`);
    select.options[2].selected = true;
    return [select.value, select.selectedIndex, [...select.selectedOptions].map(({ value }) => value), select.type, select.size];
  },
  'an option': (stage) => {
    put(stage, `<select>${SIZES}</select>`);
    return [...stage.querySelectorAll('option')].map(({ value, text, label, index, selected, defaultSelected }) => [value, text, label, index, selected, defaultSelected]);
  },
  'a field without a value': (stage) => {
    put(stage, '<input><input type="checkbox"><input type="radio"><input type="range"><input type="color"><input type="submit"><textarea></textarea><progress></progress><meter></meter>');
    return [...stage.children].map(({ value, type }) => [type, value]);
  },
  'a field is given a value': (stage) => {
    put(stage, '<input><input type="hidden"><input type="checkbox"><input type="button"><input type="number" value="7"><textarea>x</textarea>');
    for (const field of stage.children) field.value = 'a"b';
    return [[...stage.children].map(({ value, defaultValue }) => [value, defaultValue]), stage.innerHTML];
  },
  'a field is given what it refuses': (stage) => {
    put(stage, '<input><input type="number"><input type="date"><textarea></textarea>');
    for (const field of stage.children) field.value = 'a\r\nb';
    return [...stage.children].map(({ value }) => value);
  },
  'a field whose markup changes': (stage) => {
    const field = put(stage, '<input value="1">');
    field.setAttribute('value', '2');
    const followed = field.value;
    field.value = '3';
    field.setAttribute('value', '4');
    return [followed, field.value, field.defaultValue];
  },
  'a type': (stage) => {
    put(stage, '<input type="NUMBER"><input type="nonsense"><button type="reset"></button><button type="nonsense"></button>');
    return [...stage.children].map(({ type }) => type);
  },
  'boxes of one group': (stage) => {
    put(stage, '<input type="radio" name="a" checked><input type="radio" name="a"><input type="radio" name="b" checked>');
    const [, second] = stage.children;
    second.checked = true;
    return [[...stage.children].map(({ checked }) => checked), stage.querySelectorAll(':checked').length, stage.innerHTML];
  },
  'a form': (stage) => {
    const form = put(stage, '<form id="f"><input name="a" value="1"><fieldset disabled><input name="b" value="2"></fieldset><select name="c"><option>3</option></select></form><input form="f" name="d" value="4">');
    return [form.elements.length, form.elements.a?.value, form.length, stage.lastElementChild.form === form, form.method, form.noValidate, [...new FormData(form)]];
  },
  'a form that is reset': (stage) => {
    const form = put(stage, '<form><input value="1"><input type="checkbox" checked></form>');
    const [text, box] = form.children;
    text.value = '2';
    box.checked = false;
    form.reset();
    return [text.value, box.checked];
  },
  'validity': (stage) => {
    put(stage, '<input required><input type="email" value="x">');
    return [...stage.children].map((field) => [field.checkValidity(), field.validity.valueMissing, field.willValidate]);
  },
  'a control inside a disabled group': (stage) => {
    put(stage, '<fieldset disabled><legend><input></legend><input></fieldset>');
    return [stage.querySelectorAll('input:disabled').length, [...stage.querySelectorAll('input')].map(({ disabled }) => disabled)];
  },
  'a label': (stage) => {
    put(stage, '<label for="a">A</label><input id="a"><label>B<input></label>');
    return [...stage.querySelectorAll('label')].map(({ control, htmlFor }) => [control?.localName, htmlFor]);
  },
};
