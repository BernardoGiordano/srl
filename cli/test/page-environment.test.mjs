import assert from 'node:assert/strict';
import test from 'node:test';

import {
  pageEnvironment,
  requestEnvironment,
  useEnvironment,
} from '@srljs/core/lib/core/foundation/environment.js';
import { pinFor } from '@srljs/core/lib/core/foundation/pins.js';

/**
 * The request adapter of the page environment, run in Node on a real `Request`. The
 * browser suite covers the browser adapter and every reader. ADR-0147.
 */

const request = new Request('https://shop.example/orders/7?lang=it', {
  headers: {
    'Accept-Language': 'it-CH, it;q=0.9, en;q=0.5',
    'Sec-CH-Prefers-Color-Scheme': '"dark"',
  },
});

void test('Node reads an incoming request as a page environment', () => {
  const environment = requestEnvironment(request);
  assert.equal(environment.url.href, 'https://shop.example/orders/7?lang=it');
  assert.equal(environment.base, 'https://shop.example/orders/7?lang=it');
  assert.deepEqual([...environment.languages], ['it-CH', 'it', 'en']);
  assert.equal(environment.colorScheme, 'dark');
  assert.equal(environment.localStorage, undefined);
  assert.equal(environment.documentElement, null);
});

void test('pins answer from the import map the server sends', () => {
  const importMap = JSON.stringify({ imports: {}, integrity: { 'main.js': 'sha384-main' } });
  useEnvironment(requestEnvironment(request, { base: '/app/', importMap }));
  try {
    assert.equal(pageEnvironment().base, 'https://shop.example/app/');
    assert.equal(pinFor('/app/main.js'), 'sha384-main');
    assert.equal(pinFor('https://elsewhere.example/app/main.js'), undefined);
  } finally {
    useEnvironment();
  }
});
