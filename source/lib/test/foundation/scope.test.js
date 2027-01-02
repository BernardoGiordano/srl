import { html } from 'lit';
import { resolvedTheme, setTheme, theme } from '@core/appearance/theme.js';
import { SignalElement } from '@core/elements/signal-element.js';
import { requestEnvironment, useEnvironment } from '@core/foundation/environment.js';
import { inject, provide, token } from '@core/foundation/inject.js';
import { Signal, computed, effect, scopedSignal, signal } from '@core/foundation/reactive.js';
import { runInScope, scoped, useScopeCarrier } from '@core/foundation/scope.js';
import { locale, registerMessages, t } from '@core/localization/i18n.js';
import { attachRouter, currentPath, navigate, queryParams } from '@core/navigation/router.js';
import { configurePreferences, createMemoryStorage, loadPreference, savePreference } from '@core/preferences/persistence.js';
import { manifest, useManifest } from '@core/remotes/mfe.js';
import { compileExpression } from '@core/template/expression.js';
import { assert, freshScope, mount, settled, unmountAll } from '../harness.js';

/** @import { ApplicationScope } from '@core/foundation/types.js' */
/** @import { AppManifest } from '@core/remotes/types.js' */

/**
 * The application scope, one per tab or per request. ADR-0152.
 *
 * A browser has nothing that carries a scope across an await, so these tests switch
 * scopes synchronously. The Node suite runs overlapping requests.
 */

/** A carrier that restores the outer scope when `body` returns. */
function nested() {
  /** @type {ApplicationScope | undefined} */
  let current;
  return {
    getStore: () => current,
    /**
     * @template T
     * @param {ApplicationScope} scope
     * @param {() => T} body
     * @returns {T}
     */
    run(scope, body) {
      const outer = current;
      current = scope;
      try {
        return body();
      } finally {
        current = outer;
      }
    },
  };
}

describe('application scope', () => {
  afterEach(() => {
    useScopeCarrier();
    unmountAll();
  });

  it('builds a slot once per scope', () => {
    let built = 0;
    const state = scoped(() => ({ id: (built += 1) }));
    assert.equal(state().id, 1);
    assert.equal(state().id, 1);

    useScopeCarrier(nested());
    runInScope(() => {
      assert.equal(state().id, 2);
      runInScope(() => assert.equal(state().id, 3));
      assert.equal(state().id, 2, 'the outer scope keeps its state');
    });
    assert.equal(state().id, 1, "outside every scope the tab's state answers");
  });

  it('refuses to run in a scope nothing carries', () => {
    assert.throws(() => runInScope(() => undefined), 'No scope carrier is installed');
  });

  it('keeps library state apart', () => {
    /** @type {import('@core/foundation/types.js').InjectionToken<string>} */
    const NAME = token('Name');
    const installed = /** @type {AppManifest} */ (/** @type {unknown} */ ({ remotes: [] }));
    useScopeCarrier(nested());

    runInScope(() => {
      provide(NAME, () => 'first');
      useManifest(installed);
      setTheme('dark', { persist: false });
      locale.value = 'it';
      currentPath.value = '/first';
      configurePreferences({ storage: createMemoryStorage() });
      savePreference('scope', 'test', 'first', { schemaVersion: 1 });

      runInScope(() => {
        assert.throws(() => inject(NAME), 'No provider for Name');
        assert.throws(() => manifest(), 'No manifest is installed');
        assert.equal(theme.value, 'system');
        assert.equal(locale.value, 'en');
        assert.equal(currentPath.value, location.pathname);
        assert.equal(loadPreference('scope', 'test', { schemaVersion: 1 }), undefined);
      });

      assert.equal(inject(NAME), 'first');
      assert.equal(manifest(), installed);
      assert.equal(theme.value, 'dark');
      assert.equal(locale.value, 'it');
      assert.equal(currentPath.value, '/first');
      assert.equal(loadPreference('scope', 'test', { schemaVersion: 1 }), 'first');
    });
  });

  it('starts the path, the query and the theme from the environment of each scope', () => {
    useScopeCarrier(nested());
    /**
     * @param {string} path
     * @param {string} scheme
     */
    const visit = (path, scheme) => {
      const headers = new Headers({ 'Sec-CH-Prefers-Color-Scheme': `"${scheme}"` });
      useEnvironment(requestEnvironment({ url: `https://shop.example${path}`, headers }));
    };
    const seen = () => `${currentPath.value}?${queryParams.value.toString()} ${resolvedTheme.value}`;

    runInScope(() => {
      visit('/ada?tab=1', 'dark');
      runInScope(() => {
        visit('/noor?tab=2', 'light');
        assert.equal(seen(), '/noor?tab=2 light');
      });
      assert.equal(seen(), '/ada?tab=1 dark');
    });
  });

  it('attaches one router per scope', async () => {
    history.replaceState(null, '', '/');
    const host = mount('<div><main></main></div>');
    const attachment = await attachRouter(host, [
      { path: '*', mount: () => document.createElement('p') },
    ]);
    useScopeCarrier(nested());
    runInScope(() => {
      assert.throws(() => void navigate('/elsewhere'), 'No router is attached');
    });
    useScopeCarrier();
    await navigate('/here');
    assert.equal(currentPath.value, '/here');
    attachment.stop();
    history.replaceState(null, '', '/');
  });

  describe('a scoped signal', () => {
    it('is one signal object with a value per scope', () => {
      const count = scopedSignal(() => signal(1));
      const doubled = scopedSignal(() => computed(() => count.value * 2));
      assert.ok(count instanceof Signal, 'a template unwraps it');

      useScopeCarrier(nested());
      runInScope(() => {
        count.value = 5;
        assert.equal(doubled.value, 10);
        assert.equal(count.peek(), 5);
        assert.equal(JSON.stringify({ count }), '{"count":5}');
      });
      assert.equal(doubled.value, 2);
    });

    it('wakes an effect and a subscriber like the signal it stands for', () => {
      const count = scopedSignal(() => signal(0));
      /** @type {number[]} */
      const effects = [];
      /** @type {unknown[]} */
      const subscribed = [];
      const stopEffect = effect(() => {
        effects.push(count.value);
      });
      const unsubscribe = count.subscribe((value) => subscribed.push(value));
      count.value = 1;
      stopEffect();
      unsubscribe();
      count.value = 2;
      assert.sameArray(effects, [0, 1]);
      assert.sameArray(subscribed, [0, 1]);
    });

    it('reads through a template expression', () => {
      const evaluate = compileExpression('locale', 'scope.test');
      const scope = /** @type {import('@core/template/types.js').Scope} */ (
        /** @type {unknown} */ ({ host: {}, locals: {}, version: 0 })
      );
      assert.equal(evaluate(scope), locale.value);
    });
  });

  it('gives each test a fresh scope through the harness', async () => {
    class ScopedGreeting extends SignalElement {
      render() {
        return html`<p>${t('scope.hello')}</p>`;
      }
    }
    customElements.define('test-scoped-greeting', ScopedGreeting);

    freshScope();
    const pattern = `data:application/json,${encodeURIComponent('{"scope":{"hello":"hello"}}')}#{locale}`;
    await registerMessages(pattern);
    const greeting = mount('<test-scoped-greeting></test-scoped-greeting>');
    await settled(greeting);
    assert.equal(greeting.textContent, 'hello', 'the scope holds across an await');

    freshScope();
    assert.equal(t('scope.hello'), 'scope.hello', 'and the next one starts empty');
  });
});
