import assert from 'node:assert/strict';
import test from 'node:test';

import { CookieJar } from '../server/cookies.mjs';

/**
 * The cookies of one page rendered in Node, on their own. `renderer-parity.test.mjs` runs
 * them beside Chrome's. ADR-0166.
 */

const NOW = Date.UTC(2027, 0, 2);
const READ = new URL('https://shop.example/api/session/renew');

void test('a page sends what its visitor sent until an answer replaces it', () => {
  const jar = new CookieJar('session=old; theme=dark; odd; empty=');
  assert.equal(jar.header('/api/me'), 'session=old; theme=dark; odd; empty=');
  jar.receive('session=new; Path=/; Secure; HttpOnly; SameSite=Lax', READ, NOW);
  assert.equal(jar.header('/api/me'), 'theme=dark; odd; empty=; session=new');
  assert.equal(jar.readable('/'), 'theme=dark; odd; empty=', 'a script reads no HttpOnly cookie');
  assert.deepEqual(jar.received, ['session=new; Path=/; Secure; HttpOnly; SameSite=Lax'], 'the visitor gets the line as it came');
});

void test('a cookie without a path belongs to the directory that set it, and the visitor is told so', () => {
  const jar = new CookieJar();
  for (const line of ['a=1', 'b=2; Path=', 'c=3; path=relative']) jar.receive(line, READ, NOW);
  assert.deepEqual(jar.received, ['a=1; Path=/api/session', 'b=2; Path=; Path=/api/session', 'c=3; path=relative; Path=/api/session']);
  assert.equal(jar.header('/api/session/x'), 'a=1; b=2; c=3');
  assert.equal(jar.header('/api/session'), 'a=1; b=2; c=3');
  assert.equal(jar.header('/api/sessions'), '');
  jar.receive('top=1', new URL('https://shop.example/api'), NOW);
  assert.equal(jar.received.at(-1), 'top=1; Path=/');
});

void test('a cookie that expires leaves', () => {
  const jar = new CookieJar('a=1; b=2; c=3; d=4');
  jar.receive('a=; Path=/; Max-Age=0', READ, NOW);
  jar.receive('b=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT', READ, NOW);
  jar.receive('c=5; Path=/; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT', READ, NOW);
  jar.receive('d=6; Path=/; Expires=nonsense', READ, NOW);
  assert.equal(jar.header('/'), 'c=5; d=6');
  assert.equal(jar.received.length, 4, 'the visitor has to forget them too');
});

void test('what a script writes stays in the page', () => {
  const jar = new CookieJar();
  jar.receive('session=1; Path=/; HttpOnly', READ, NOW);
  jar.write('session=forged; Path=/', READ, NOW);
  jar.write('hidden=1; Path=/; HttpOnly', READ, NOW);
  jar.write('theme=dark; Path=/', READ, NOW);
  assert.equal(jar.header('/'), 'session=1; theme=dark');
  assert.deepEqual(jar.received, ['session=1; Path=/; HttpOnly']);
});
