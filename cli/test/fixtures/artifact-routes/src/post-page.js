import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { routeParams } from '@core/navigation/router.js';
import { signal } from '@core/foundation/reactive.js';

/** One record, with an action that destroys it and fields that hold a visitor's words. */
export class PostPage extends SignalElement {
  static properties = { name: { attribute: false } };

  name = '';

  #note = signal('');

  #tone = signal('');

  #searched = signal('');

  get next() {
    return routeParams.value.id === 'hello' ? 'world' : 'hello';
  }

  get note() {
    return this.#note.value;
  }

  /** What the page heard, which its fields alone wouldn't show. */
  get summary() {
    return `note ${this.#note.value}, tone ${this.#tone.value}, searched ${this.#searched.value}`;
  }

  remove() {
    void fetch(`/api/posts/${String(routeParams.peek().id)}`, { method: 'DELETE' });
  }

  /** @param {Event} event */
  onNote(event) {
    this.#note.value = /** @type {HTMLInputElement} */ (event.target).value;
  }

  /** @param {Event} event */
  onTone(event) {
    this.#tone.value = /** @type {HTMLSelectElement} */ (event.target).value;
  }

  /** @param {SubmitEvent} event */
  search(event) {
    event.preventDefault();
    this.#searched.value = this.#note.value;
  }
}

await defineComponent({ tag: 'post-page', element: PostPage, module: import.meta.url });
