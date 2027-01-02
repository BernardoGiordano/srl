import {
  browserEnvironment,
  pageEnvironment,
  requestEnvironment,
  useEnvironment,
} from '@core/foundation/environment.js';
import { pinFor } from '@core/foundation/pins.js';
import { ApiClient } from '@core/http/client.js';
import {
  configurePreferences,
  createMemoryStorage,
  loadPreference,
  savePreference,
} from '@core/preferences/persistence.js';
import { effect } from '@core/foundation/reactive.js';
import { configureTheme, resolvedTheme, setTheme } from '@core/appearance/theme.js';
import { assert, freshScope, present } from '../harness.js';

/** @import { PageEnvironment } from '@core/foundation/types.js' */

/**
 * The page environment and its two adapters. ADR-0147.
 *
 * The request adapter runs here on a standalone `Headers`, because a `Request` built in
 * a browser drops the forbidden `Sec-` headers. The Node suite reads a real `Request`.
 */

/**
 * @param {string} path
 * @param {Record<string, string>} [headers]
 * @returns {{ url: string, headers: Headers }}
 */
function request(path, headers = {}) {
  return { url: new URL(path, location.origin).href, headers: new Headers(headers) };
}

describe('page environment', () => {
  afterEach(() => {
    useEnvironment();
  });

  describe('the browser adapter', () => {
    it('reads the live tab on every access', () => {
      const environment = browserEnvironment();
      assert.equal(environment.url.href, location.href);
      assert.equal(environment.base, document.baseURI);
      assert.sameArray([...environment.languages], [...navigator.languages]);
      assert.equal(environment.localStorage, globalThis.localStorage);
      assert.equal(environment.documentElement, document.documentElement);
      assert.equal(
        environment.importMap,
        document.querySelector('script[type="importmap"]')?.textContent ?? null,
      );
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      assert.equal(environment.colorScheme, dark ? 'dark' : 'light');
    });

    it('is installed until another is', () => {
      assert.equal(pageEnvironment(), browserEnvironment());
      const other = requestEnvironment(request('/'));
      useEnvironment(other);
      assert.equal(pageEnvironment(), other);
      useEnvironment();
      assert.equal(pageEnvironment(), browserEnvironment());
    });
  });

  describe('the request adapter', () => {
    it('reads the URL and defaults the base to it', () => {
      const environment = requestEnvironment(request('/orders/7?lang=it'));
      assert.equal(environment.url.pathname, '/orders/7');
      assert.equal(environment.url.searchParams.get('lang'), 'it');
      assert.equal(environment.base, new URL('/orders/7?lang=it', location.origin).href);

      environment.url.pathname = '/elsewhere';
      assert.equal(environment.url.pathname, '/orders/7', 'each read is a new URL');

      const based = requestEnvironment(request('/orders/7'), { base: '/app/' });
      assert.equal(based.base, new URL('/app/', location.origin).href);
    });

    it('ranks Accept-Language by weight and drops what names no language', () => {
      const languages = (/** @type {string} */ header) => [
        ...requestEnvironment(request('/', { 'Accept-Language': header })).languages,
      ];
      assert.sameArray(languages('it-CH, it;q=0.9, en;q=0.8, *;q=0.5, de;q=0'), [
        'it-CH',
        'it',
        'en',
      ]);
      assert.sameArray(languages('fr;q=0.5, es;Q=0.5, en'), ['en', 'fr', 'es']);
      assert.sameArray(languages('ja;q=abc, ko;q=2, , pt'), ['pt']);
      assert.sameArray([...requestEnvironment(request('/')).languages], []);
    });

    it('reads the colour scheme from its client hint', () => {
      const scheme = (/** @type {Record<string, string>} */ headers) =>
        requestEnvironment(request('/', headers)).colorScheme;
      assert.equal(scheme({ 'Sec-CH-Prefers-Color-Scheme': '"dark"' }), 'dark');
      assert.equal(scheme({ 'Sec-CH-Prefers-Color-Scheme': '"light"' }), 'light');
      assert.equal(scheme({}), 'light');
    });

    it('has no document and no store unless given one', () => {
      const bare = requestEnvironment(request('/'));
      assert.equal(bare.documentElement, null);
      assert.equal(bare.localStorage, undefined);
      assert.equal(bare.importMap, null);

      const store = createMemoryStorage();
      const given = requestEnvironment(request('/'), { localStorage: store, importMap: '{}' });
      assert.equal(given.localStorage, store);
      assert.equal(given.importMap, '{}');
    });
  });

  /**
   * Each module that reads the page at startup asks the installed environment, so an
   * environment set here reaches it without touching the tab.
   */
  describe('readers', () => {
    it('pins answer from the import map and base of the environment', () => {
      const map = JSON.stringify({
        imports: {},
        integrity: { 'x.js': 'sha384-relative', '/lib/y.js': 'sha384-absolute' },
      });
      useEnvironment(
        requestEnvironment(
          { url: 'https://shop.example/orders', headers: new Headers() },
          { base: 'https://shop.example/app/', importMap: map },
        ),
      );
      assert.equal(pinFor('https://shop.example/app/x.js'), 'sha384-relative');
      assert.equal(pinFor('x.js'), 'sha384-relative', 'a relative URL resolves against the base');
      assert.equal(pinFor('/lib/y.js'), 'sha384-absolute');
      assert.equal(pinFor(`${location.origin}/lib/y.js`), undefined, 'another origin has none');
    });

    it('preferences persist to the store of the environment when none is configured', () => {
      const store = createMemoryStorage();
      useEnvironment(requestEnvironment(request('/'), { localStorage: store }));
      assert.equal(savePreference('environment-test', 'id', 'kept'), true);
      assert.equal(loadPreference('environment-test', 'id'), 'kept');
      assert.ok(store.getItem('ui.component-state:environment-test:id') !== null);

      configurePreferences({ storage: createMemoryStorage() });
      try {
        assert.equal(loadPreference('environment-test', 'id'), undefined, 'a configured store wins');
      } finally {
        configurePreferences();
      }
    });

    it('preferences fail softly without a store', () => {
      useEnvironment(requestEnvironment(request('/')));
      assert.equal(savePreference('environment-test', 'id', 'lost'), false);
      assert.equal(loadPreference('environment-test', 'id'), undefined);
    });

    it('the API client resolves its base against the origin of the environment', async () => {
      useEnvironment(requestEnvironment({ url: 'https://shop.example/orders', headers: new Headers() }));
      /** @type {string[]} */
      const sent = [];
      const client = new ApiClient('/api', {
        fetch: (url) => {
          sent.push(url);
          return Promise.resolve(Response.json({}));
        },
      });
      await client.get('/orders');
      assert.sameArray(sent, ['https://shop.example/api/orders']);
    });

    describe('the theme', () => {
      /** @type {((scheme: 'light' | 'dark') => void) | undefined} */
      let changeScheme;
      let watching = 0;

      /**
       * @param {'light' | 'dark'} colorScheme
       * @param {HTMLElement | null} documentElement
       * @returns {PageEnvironment}
       */
      function themed(colorScheme, documentElement) {
        return {
          ...requestEnvironment(request('/'), { localStorage: createMemoryStorage() }),
          colorScheme,
          documentElement,
          watchColorScheme: (listener) => {
            changeScheme = listener;
            watching += 1;
            return () => {
              watching -= 1;
            };
          },
        };
      }

      afterEach(() => {
        useEnvironment();
        configureTheme({ defaultTheme: 'system' });
      });

      it('follows the colour scheme of the environment under system', () => {
        const element = document.createElement('div');
        useEnvironment(themed('dark', element));
        configureTheme({ defaultTheme: 'system' });
        assert.equal(resolvedTheme.value, 'dark');
        assert.equal(element.dataset.theme, 'dark');

        present(changeScheme)('light');
        assert.equal(resolvedTheme.value, 'light');
        assert.equal(element.dataset.theme, 'light');

        configureTheme({ defaultTheme: 'system' });
        assert.equal(watching, 1, 'configuring again replaces the watch');
      });

      it('writes nothing where the environment has no document', () => {
        // Moving off `<html>` clears what was applied there, so a write would show.
        useEnvironment(themed('dark', null));
        configureTheme({ defaultTheme: 'system' });
        assert.equal(resolvedTheme.value, 'dark');

        setTheme('light');
        assert.equal(resolvedTheme.value, 'light');
        assert.equal(document.documentElement.dataset.theme, undefined);
      });

      /** A fresh scope stands for a page where nothing has read the theme yet. */
      describe('before configureTheme', () => {
        beforeEach(() => {
          freshScope();
          watching = 0;
        });

        it('resolves system from an environment installed after the module loads', () => {
          const element = document.createElement('div');
          useEnvironment(themed('dark', element));
          assert.equal(resolvedTheme.value, 'dark');
          assert.equal(element.dataset.theme, undefined, 'a read writes no attribute');
        });

        it('follows the colour scheme and applies it', () => {
          const element = document.createElement('div');
          /** @type {string[]} */
          const events = [];
          element.addEventListener('themechange', (event) => {
            const { detail } = /** @type {CustomEvent<{ resolvedTheme: string }>} */ (event);
            events.push(detail.resolvedTheme);
          });
          useEnvironment(themed('dark', element));
          assert.equal(resolvedTheme.value, 'dark');

          present(changeScheme)('light');
          assert.equal(resolvedTheme.value, 'light');
          assert.equal(element.dataset.theme, 'light');
          assert.equal(element.dataset.themePreference, 'system');
          assert.equal(element.style.colorScheme, 'light');
          assert.sameArray(events, ['light']);
          assert.equal(watching, 1);
        });

        it('tells an early reader only about a theme that differs', () => {
          useEnvironment(themed('dark', document.createElement('div')));
          /** @type {string[]} */
          const seen = [];
          const stop = effect(() => void seen.push(resolvedTheme.value));

          configureTheme({ defaultTheme: 'system' });
          assert.sameArray(seen, ['dark'], 'the same theme wakes no reader');
          assert.equal(watching, 1, 'configuring replaces the watch the read started');

          useEnvironment(themed('light', document.createElement('div')));
          configureTheme({ defaultTheme: 'system' });
          assert.sameArray(seen, ['dark', 'light'], 'a later environment takes over');
          assert.equal(watching, 1);
          stop();
        });
      });
    });
  });
});
