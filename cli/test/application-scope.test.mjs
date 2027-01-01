import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { register } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * The request adapter of the application scope, run in Node on a real
 * `AsyncLocalStorage`. Two requests overlap at every await, and each reads its own
 * state. The browser suite covers the tab's scope and the modules Node can't load.
 * ADR-0152.
 */

register('./support/core-modules.mjs', import.meta.url);

const { outsideScope, runInScope, scoped, useScopeCarrier } = await import('@core/foundation/scope.js');
const { computed, effect, scopedSignal, signal } = await import('@core/foundation/reactive.js');
const { pageEnvironment, requestEnvironment, useEnvironment } = await import('@core/foundation/environment.js');
const { inject, provide, token } = await import('@core/foundation/inject.js');
const { pinFor } = await import('@core/foundation/pins.js');
const { configureI18n, direction, locale, t } = await import('@core/localization/i18n.js');
const { configureTheme, resolvedTheme, setTheme, theme } = await import('@core/appearance/theme.js');
const { createMemoryStorage, loadPreference, savePreference } = await import(
  '@core/preferences/persistence.js'
);

/** @type {Record<string, { delay: number, messages: Record<string, string> }>} */
const BUNDLES = {
  '/it.json': { delay: 60, messages: { greeting: 'Ciao {name}' } },
  '/ar.json': { delay: 20, messages: { greeting: 'مرحبا {name}' } },
  '/en.json': { delay: 0, messages: { greeting: 'Hello {name}' } },
};

/** Message bundles that answer at different speeds, so two requests finish out of order. */
async function bundleServer() {
  const server = createServer((request, response) => {
    const bundle = BUNDLES[request.url ?? ''];
    if (bundle === undefined) {
      response.writeHead(404).end();
      return;
    }
    setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(bundle.messages));
    }, bundle.delay);
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(undefined); });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    pattern: `http://127.0.0.1:${String(port)}/{locale}.json`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** @type {import('@core/foundation/types.js').InjectionToken<{ visitor: string }>} */
const VISITOR = token('Visitor');

/**
 * What one request's startup does, with a wait before every read.
 *
 * @param {{ visitor: string, language: string, scheme: 'light' | 'dark', pin: string, bundles: string }} request
 */
async function render({ visitor, language, scheme, pin, bundles }) {
  useEnvironment(
    requestEnvironment(
      new Request(`https://shop.example/${visitor}`, {
        headers: { 'Accept-Language': language, 'Sec-CH-Prefers-Color-Scheme': `"${scheme}"` },
      }),
      {
        base: '/',
        importMap: JSON.stringify({ imports: {}, integrity: { '/main.js': pin } }),
        localStorage: createMemoryStorage(),
      },
    ),
  );
  configureTheme();
  provide(VISITOR, () => ({ visitor }));
  savePreference('cart', 'last', visitor, { schemaVersion: 1 });
  await configureI18n({ defaultLocale: 'en', supportedLocales: ['en', 'it', 'ar'], bundles: [bundles] });
  await delay(language === 'it' ? 5 : 40);
  return {
    path: pageEnvironment().url.pathname,
    greeting: t('greeting', { name: inject(VISITOR).visitor }),
    locale: locale.value,
    direction: direction.value,
    theme: resolvedTheme.value,
    pin: pinFor('/main.js'),
    saved: loadPreference('cart', 'last', { schemaVersion: 1 }),
  };
}

void test('two overlapping requests never read each other’s state', async () => {
  const server = await bundleServer();
  useScopeCarrier(new AsyncLocalStorage());
  try {
    const [first, second] = await Promise.all([
      runInScope(() =>
        render({ visitor: 'ada', language: 'it', scheme: 'dark', pin: 'sha384-a', bundles: server.pattern }),
      ),
      runInScope(() =>
        render({ visitor: 'noor', language: 'ar', scheme: 'light', pin: 'sha384-b', bundles: server.pattern }),
      ),
    ]);

    assert.deepEqual(first, {
      path: '/ada',
      greeting: 'Ciao ada',
      locale: 'it',
      direction: 'ltr',
      theme: 'dark',
      pin: 'sha384-a',
      saved: 'ada',
    });
    assert.deepEqual(second, {
      path: '/noor',
      greeting: 'مرحبا noor',
      locale: 'ar',
      direction: 'rtl',
      theme: 'light',
      pin: 'sha384-b',
      saved: 'noor',
    });

    // Neither request reached the state code outside a request reads.
    assert.equal(locale.value, 'en');
    assert.equal(t('greeting'), 'greeting');
    assert.throws(() => inject(VISITOR), /No provider for Visitor/u);
  } finally {
    useScopeCarrier();
    server.close();
  }
});

void test('each request resolves the system theme without configuring one', async () => {
  useScopeCarrier(new AsyncLocalStorage());
  try {
    const themes = await Promise.all(
      ['dark', 'light'].map((scheme) =>
        runInScope(async () => {
          const headers = { 'Sec-CH-Prefers-Color-Scheme': `"${scheme}"` };
          useEnvironment(requestEnvironment(new Request('https://shop.example/', { headers })));
          await delay(1);
          return resolvedTheme.value;
        }),
      ),
    );
    assert.deepEqual(themes, ['dark', 'light']);
  } finally {
    useScopeCarrier();
  }
});

void test('work that every request shares runs in none of them, however long it takes', async () => {
  const state = scoped(() => ({ of: 'the process' }));
  const shared = async () => {
    await delay(1);
    return state().of;
  };
  assert.equal(await outsideScope(shared), 'the process', 'a tab has one scope');

  /** @type {AsyncLocalStorage<import('@core/foundation/types.js').ApplicationScope>} */
  const storage = new AsyncLocalStorage();
  try {
    useScopeCarrier(storage);
    await runInScope(async () => {
      state().of = 'a request';
      assert.equal(await outsideScope(shared), 'the process');
      assert.equal(await shared(), 'a request');
    });

    // A carrier without `exit` keeps the request that asked.
    useScopeCarrier({ getStore: () => storage.getStore(), run: (scope, body) => storage.run(scope, body) });
    await runInScope(async () => {
      state().of = 'a request';
      assert.equal(await outsideScope(shared), 'a request');
    });
  } finally {
    useScopeCarrier();
  }
});

void test('a theme read before its environment is installed answers once there is one', () => {
  useScopeCarrier(new AsyncLocalStorage());
  try {
    runInScope(() => {
      // Node has no `window`, so the browser's environment can't answer.
      assert.throws(() => resolvedTheme.value, ReferenceError);
      const headers = { 'Sec-CH-Prefers-Color-Scheme': '"dark"' };
      useEnvironment(requestEnvironment(new Request('https://shop.example/', { headers })));
      assert.equal(resolvedTheme.value, 'dark');
    });
  } finally {
    useScopeCarrier();
  }
});

void test('a request starts from defaults, whatever ran before it', async () => {
  useScopeCarrier(new AsyncLocalStorage());
  try {
    provide(VISITOR, () => ({ visitor: 'the process' }));
    runInScope(() => {
      useEnvironment(requestEnvironment(new Request('https://shop.example/')));
      setTheme('dark', { persist: false });
      assert.equal(theme.value, 'dark');
    });
    await runInScope(async () => {
      await delay(1);
      assert.equal(theme.value, 'system');
      assert.throws(() => inject(VISITOR), /No provider for Visitor/u, 'a scope inherits no provider');
    });
  } finally {
    useScopeCarrier();
  }
});

void test('a scoped signal notifies only the request that wrote it', async () => {
  const count = scopedSignal(() => signal(0));
  const doubled = scopedSignal(() => computed(() => count.value * 2));
  useScopeCarrier(new AsyncLocalStorage());
  try {
    const seen = await Promise.all(
      [1, 10].map((step) =>
        runInScope(async () => {
          /** @type {number[]} */
          const values = [];
          const stop = effect(() => {
            values.push(doubled.value);
          });
          await delay(step);
          count.value += step;
          await delay(15);
          count.value += step;
          stop();
          return values;
        }),
      ),
    );
    assert.deepEqual(seen, [
      [0, 2, 4],
      [0, 20, 40],
    ]);
  } finally {
    useScopeCarrier();
  }
});

void test('running in a scope needs a carrier', () => {
  assert.throws(() => runInScope(() => undefined), /No scope carrier is installed/u);
  const state = scoped(() => ({ reads: 0 }));
  state().reads += 1;
  assert.equal(state().reads, 1, 'without a carrier every read answers from the one scope');
});
