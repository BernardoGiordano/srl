import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { admitsHost, resolveMount, sameOrigin, serveOrigin, toFile } from '../origin/index.mjs';

/**
 * The rules every server over `cli/origin/` shares, asserted once.
 *
 * Copied into four servers, the traversal guard would be asserted nowhere, and the
 * only suite exercising any of it would drive a real Chrome over a real production
 * build. ADR-0075.
 *
 * A directory tree and `fetch`, no browser and no build:
 *
 *   <root>/lib/core/reactive.js   a mounted library file
 *   <root>/app/index.html         the application document, and the history fallback
 *   <root>/app/main.js
 *   <root>/app/nested/index.html  a directory index
 *   <root>/secret.txt             outside every mount, and the traversal case
 */

/** @param {(fixture: { root: string, mounts: Array<[string, string]>, appDir: string }) => Promise<void>} run */
async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'srl-origin-'));
  try {
    const appDir = join(root, 'app');
    await mkdir(join(root, 'lib', 'core'), { recursive: true });
    await mkdir(join(appDir, 'nested'), { recursive: true });
    await writeFile(join(root, 'lib', 'core', 'reactive.js'), 'export const reactive = 1;\n');
    await writeFile(join(appDir, 'index.html'), '<!doctype html><body>application</body>\n');
    await writeFile(join(appDir, 'main.js'), 'export const main = 1;\n');
    await writeFile(join(appDir, 'nested', 'index.html'), '<!doctype html><body>nested</body>\n');
    await writeFile(join(root, 'secret.txt'), 'not yours\n');
    await run({
      root,
      appDir,
      mounts: [
        ['/lib/', join(root, 'lib')],
        ['/', appDir],
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * @param {import('../origin/types.js').OriginOptions} options
 * @param {(url: string) => Promise<void>} run
 */
async function withOrigin(options, run) {
  const origin = await serveOrigin(options);
  try {
    await run(origin.url);
  } finally {
    await origin.close();
  }
}

/**
 * A GET carrying the Host a rebinding page's browser would send. `fetch` derives Host
 * from the URL, so this goes through `node:http`.
 *
 * @param {string} url
 * @param {string} host
 * @returns {Promise<number>}
 */
function statusFor(url, host) {
  return new Promise((done, failed) => {
    request(url, { headers: { host } }, (response) => {
      response.resume();
      done(response.statusCode ?? 0);
    })
      .on('error', failed)
      .end();
  });
}

/** A navigation, which is the only request the history fallback may answer. */
const NAVIGATION = { headers: { Accept: 'text/html,application/xhtml+xml' } };

void test('resolveMount takes the first prefix that matches, on a segment boundary', () => {
  /** @type {Array<[string, string]>} */
  const mounts = [
    ['/lib/', '/packages/lib'],
    ['/app.manifest.json', '/example/app.manifest.json'],
    ['/', '/example'],
  ];

  assert.deepEqual(resolveMount('/lib/core/reactive.js', mounts), {
    prefix: '/lib/',
    target: '/packages/lib',
    rest: 'core/reactive.js',
  });

  // A prefix that is a whole path matches itself and nothing it is a substring of.
  assert.equal(resolveMount('/app.manifest.json', mounts)?.target, '/example/app.manifest.json');
  assert.equal(resolveMount('/app.manifest.jsonx', mounts)?.target, '/example');

  // /libraries is not /lib/, and `/` matches everything, which is why it is last.
  assert.deepEqual(resolveMount('/libraries/x.js', mounts), {
    prefix: '/',
    target: '/example',
    rest: 'libraries/x.js',
  });

  assert.equal(resolveMount('/anything', [['/lib/', '/packages/lib']]), null);
});

void test('toFile refuses a path that climbs out of its mount', async () => {
  await withFixture(({ root, mounts, appDir }) => {
    assert.equal(toFile('/lib/core/reactive.js', mounts), join(root, 'lib', 'core', 'reactive.js'));
    assert.equal(toFile('/main.js', mounts), join(appDir, 'main.js'));

    // The candidate is re-checked against the directory it resolved into, so a
    // decoded traversal leaves the mount and is refused rather than climbing out.
    assert.equal(toFile('/lib/..%2f..%2fsecret.txt', mounts), null);
    assert.equal(toFile('/lib/../../secret.txt', mounts), null);

    // Neither of these is a 500: both are requests a caller can send.
    assert.equal(toFile('/lib/%zz', mounts), null);
    assert.equal(toFile('/lib/core%00.js', mounts), null);
    return Promise.resolve();
  });
});

void test('a mount serves its file, typed by extension', async () => {
  await withFixture(async ({ mounts }) => {
    await withOrigin({ mounts }, async (url) => {
      const response = await fetch(`${url}/lib/core/reactive.js`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), 'export const reactive = 1;\n');
    });
  });
});

void test('a traversal is 403, and a name no file can have is 400 or the fallback', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    await withOrigin({ mounts, fallback: join(appDir, 'index.html') }, async (url) => {
      assert.equal((await fetch(`${url}/lib/..%2f..%2fsecret.txt`, NAVIGATION)).status, 403);
      for (const path of ['/lib/%zz', '/posts/%E0%A4%A', '/posts/a%00b']) {
        assert.equal((await fetch(`${url}${path}`)).status, 400, path);

        // A browser opens such a URL, so the application says what it is.
        const opened = await fetch(`${url}${path}`, NAVIGATION);
        assert.equal(opened.status, 200, path);
        assert.match(await opened.text(), /application/u, path);
      }
    });
  });
});

/**
 * What the origin answers to a request written byte by byte, for a target `fetch` would
 * change on the way.
 *
 * @param {string} url
 * @param {string} target
 * @param {string} [headers] more header lines, each ending in CRLF
 * @returns {Promise<{ status: number, body: string }>}
 */
function ask(url, target, headers = '') {
  return new Promise((done, failed) => {
    const { hostname, port } = new URL(url);
    const socket = connect(Number(port), hostname, () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${headers}\r\n`);
    });
    let answer = '';
    socket.on('data', (chunk) => { answer += String(chunk); });
    socket.on('error', failed);
    socket.on('close', () => {
      const [head = '', body = ''] = answer.split('\r\n\r\n');
      done({ status: Number(head.split(' ')[1]), body });
    });
  });
}

void test('a target is a path whatever it starts with, and a whole URL gives its path', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    /** @type {string[]} */
    const routed = [];
    const route = (/** @type {unknown} */ _request, /** @type {unknown} */ _response, /** @type {URL} */ url) => {
      routed.push(url.pathname);
      return false;
    };
    await withOrigin({ mounts, route, fallback: join(appDir, 'index.html') }, async (url) => {
      // A URL parser reads `host` as a host here, and would answer with /main.js.
      assert.equal((await ask(url, '//host/main.js')).status, 404);
      assert.equal((await ask(url, '//[')).body, '<!doctype html><body>application</body>\n');
      assert.deepEqual(routed, ['//host/main.js', '//[']);

      assert.deepEqual(await ask(url, 'http://other.example/main.js?v=1'), {
        status: 200,
        body: 'export const main = 1;\n',
      });
      for (const target of ['*', 'mailto:main.js', 'http://']) {
        assert.equal((await ask(url, target)).status, 400, target);
      }
    });
  });
});

void test('a browser that hangs up mid-file closes the file', async () => {
  const downloads = 20;
  const openFiles = async () => (await readdir('/dev/fd')).length;
  await withFixture(async ({ mounts, appDir }) => {
    await writeFile(join(appDir, 'large.bin'), Buffer.alloc(4_000_000));
    await withOrigin({ mounts }, async (url) => {
      const { hostname, port } = new URL(url);
      const before = await openFiles();
      for (let count = 0; count < downloads; count += 1) {
        await new Promise((done, failed) => {
          const socket = connect(Number(port), hostname, () => {
            socket.write('GET /large.bin HTTP/1.1\r\nHost: localhost\r\n\r\n');
          });
          socket.once('data', () => { socket.destroy(); });
          socket.on('error', failed).on('close', done);
        });
      }
      let open = await openFiles();
      for (let waited = 0; open >= before + downloads && waited < 2000; waited += 20) {
        await new Promise((done) => { setTimeout(done, 20); });
        open = await openFiles();
      }
      assert.ok(open < before + downloads, `${String(open - before)} files are still open`);
    });
  });
});

void test('a directory is answered with its index.html', async () => {
  await withFixture(async ({ mounts }) => {
    await withOrigin({ mounts }, async (url) => {
      const response = await fetch(`${url}/nested/`, NAVIGATION);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.match(await response.text(), /nested/u);
    });
  });
});

void test('the history fallback answers navigations and nothing else', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    await withOrigin({ mounts, fallback: join(appDir, 'index.html') }, async (url) => {
      const navigation = await fetch(`${url}/orders/42`, NAVIGATION);
      assert.equal(navigation.status, 200);
      assert.match(await navigation.text(), /application/u);

      // A missing .js must stay a 404, or a typo in an import silently returns HTML
      // and the error becomes "Unexpected token '<'" somewhere unrelated.
      assert.equal((await fetch(`${url}/src/gone.js`, NAVIGATION)).status, 404);

      // And a fetch of a missing endpoint must not be handed a page either.
      assert.equal((await fetch(`${url}/orders/42`)).status, 404);

      // A dot names no file type by itself, and a type is one this origin serves.
      assert.equal((await fetch(`${url}/releases/1.3`, NAVIGATION)).status, 200);
      assert.equal((await fetch(`${url}/gone.HTML`, NAVIGATION)).status, 404);

      // A link preview asks for anything and marks nothing. A program after a well-known
      // URI needs to hear that it isn't there.
      assert.match((await ask(url, '/orders/42')).body, /application/u);
      assert.match((await ask(url, '/orders/42', 'Accept: */*\r\n')).body, /application/u);
      assert.equal((await ask(url, '/orders/42', 'Accept: application/json\r\n')).status, 404);
      assert.equal((await ask(url, '/.well-known/change-password')).status, 404);
    });
  });
});

void test('a fallback can answer the navigation itself, and sees no other request', async () => {
  await withFixture(async ({ mounts }) => {
    /** @type {string[]} */
    const answered = [];
    /** @type {import('../origin/types.js').OriginOptions['fallback']} */
    const fallback = (_request, response, url) => {
      answered.push(`${url.pathname}${url.search}`);
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end('a page of its own');
    };
    await withOrigin({ mounts, fallback }, async (url) => {
      const page = await fetch(`${url}/orders/42?tab=2`, NAVIGATION);
      assert.deepEqual([page.status, await page.text()], [404, 'a page of its own']);
      assert.match(await (await fetch(`${url}/`, NAVIGATION)).text(), /application/u);
      assert.equal(await (await fetch(`${url}/src/gone.js`, NAVIGATION)).text(), 'Not found');
      assert.deepEqual(answered, ['/orders/42?tab=2']);
    });
  });
});

void test('a closing origin lets the answers under way end, for as long as it says', async () => {
  await withFixture(async ({ mounts }) => {
    /** @param {number} grace */
    const closeDuring = async (grace) => {
      const origin = await serveOrigin(
        {
          mounts,
          route: (_request, response, url) => {
            if (url.pathname !== '/slow') return false;
            response.writeHead(200, { 'Content-Type': 'text/plain' }).write('first ');
            setTimeout(() => response.end('last'), 150);
            return true;
          },
        },
        { grace },
      );
      const answer = await fetch(`${origin.url}/slow`);
      const body = answer.text().then((text) => text, () => 'cut');
      const started = Date.now();
      await origin.close();
      return { body: await body, took: Date.now() - started };
    };
    const patient = await closeDuring(5_000);
    assert.equal(patient.body, 'first last');
    assert.ok(patient.took < 2_000, 'it closes once the answer ends');
    assert.equal((await closeDuring(0)).body, 'cut');
  });
});

void test('with no fallback a navigation is a 404', async () => {
  await withFixture(async ({ mounts }) => {
    await withOrigin({ mounts }, async (url) => {
      assert.equal((await fetch(`${url}/orders/42`, NAVIGATION)).status, 404);
    });
  });
});

void test('anything but GET or HEAD is 405, and route sees it first', async () => {
  await withFixture(async ({ mounts }) => {
    await withOrigin({ mounts }, async (url) => {
      const refused = await fetch(`${url}/main.js`, { method: 'POST', body: 'x' });
      assert.equal(refused.status, 405);
      assert.equal(refused.headers.get('allow'), 'GET, HEAD');
    });

    // Why `route` is consulted before the method check. A POST to a proxied API must
    // reach the backend rather than the answer that is correct for a file.
    await withOrigin(
      {
        mounts,
        route: (request, response, requested) => {
          if (!requested.pathname.startsWith('/api/')) return false;
          response.writeHead(201, { 'Content-Type': 'text/plain' }).end(request.method ?? '');
          return true;
        },
      },
      async (url) => {
        const answered = await fetch(`${url}/api/session`, { method: 'POST', body: 'x' });
        assert.equal(answered.status, 201);
        assert.equal(await answered.text(), 'POST');
      },
    );
  });
});

void test('a transform replaces the body and describes it, and headers override the default', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    const entry = join(appDir, 'index.html');
    const injected = Buffer.from('<!doctype html><body>application<script></script></body>\n');

    await withOrigin(
      {
        mounts,
        fallback: entry,
        headers: (_pathname, file) => ({
          'Cache-Control': file === entry ? 'private, no-cache' : 'public, max-age=31536000, immutable',
          ...(file === entry ? { 'Content-Security-Policy': "default-src 'self'" } : {}),
        }),
        transform: (file) =>
          file === entry ? { body: injected, headers: { 'X-Injected': 'yes' } } : null,
      },
      async (url) => {
        const document = await fetch(`${url}/`, NAVIGATION);
        assert.equal(document.status, 200);
        assert.equal(document.headers.get('x-injected'), 'yes');
        assert.equal(document.headers.get('cache-control'), 'private, no-cache');
        assert.equal(document.headers.get('content-security-policy'), "default-src 'self'");
        // The length is the transformed body's, not the file's.
        assert.equal(document.headers.get('content-length'), String(injected.byteLength));
        assert.equal(await document.text(), injected.toString());

        const asset = await fetch(`${url}/main.js`);
        assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      },
    );
  });
});

void test('HEAD carries the length and no body, transformed or streamed', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    const entry = join(appDir, 'index.html');
    const injected = Buffer.from('<!doctype html><body>injected</body>\n');

    await withOrigin(
      {
        mounts,
        transform: (file) => (file === entry ? { body: injected } : null),
      },
      async (url) => {
        const streamed = await fetch(`${url}/main.js`, { method: 'HEAD' });
        assert.equal(streamed.status, 200);
        assert.equal(streamed.headers.get('content-length'), String('export const main = 1;\n'.length));
        assert.equal(await streamed.text(), '');

        const transformed = await fetch(`${url}/`, { method: 'HEAD' });
        assert.equal(transformed.headers.get('content-length'), String(injected.byteLength));
        assert.equal(await transformed.text(), '');
      },
    );
  });
});

void test('a streamed file carries a validator, and a conditional request is a 304', async () => {
  await withFixture(async ({ mounts }) => {
    await withOrigin({ mounts, headers: () => ({ 'Cache-Control': 'no-cache' }) }, async (url) => {
      const first = await fetch(`${url}/lib/core/reactive.js`);
      const etag = first.headers.get('etag') ?? '';
      assert.match(etag, /^W\/".+"$/u);
      assert.equal(await first.text(), 'export const reactive = 1;\n');

      const again = await fetch(`${url}/lib/core/reactive.js`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(again.status, 304);
      assert.equal(await again.text(), '');
      // What the 200 said about caching this URL is repeated; the type of a
      // representation that is not being sent is not.
      assert.equal(again.headers.get('etag'), etag);
      assert.equal(again.headers.get('cache-control'), 'no-cache');
      assert.equal(again.headers.get('content-type'), null);
      assert.equal(again.headers.get('content-length'), null);

      // The comparison is the weak one this header requires, and the list form and
      // `*` are both what a browser can legitimately send.
      const forms = [etag.replace('W/', ''), `"other", ${etag}`, '*'];
      for (const header of forms) {
        const conditional = await fetch(`${url}/lib/core/reactive.js`, {
          headers: { 'If-None-Match': header },
        });
        assert.equal(conditional.status, 304, header);
      }

      // A tag that is not ours is a whole body, which is the case an edit produces.
      const stale = await fetch(`${url}/lib/core/reactive.js`, {
        headers: { 'If-None-Match': '"stale"' },
      });
      assert.equal(stale.status, 200);
      assert.equal(await stale.text(), 'export const reactive = 1;\n');

      // HEAD revalidates the same way.
      const head = await fetch(`${url}/lib/core/reactive.js`, {
        method: 'HEAD',
        headers: { 'If-None-Match': etag },
      });
      assert.equal(head.status, 304);
    });
  });
});

void test('the validator changes with the file, so an edit is a whole body again', async () => {
  await withFixture(async ({ root, mounts }) => {
    const file = join(root, 'lib', 'core', 'reactive.js');
    await withOrigin({ mounts }, async (url) => {
      const etag = (await fetch(`${url}/lib/core/reactive.js`)).headers.get('etag') ?? '';

      await writeFile(file, 'export const reactive = 2;\n');
      // Size is unchanged here, so this is the mtime half of the validator doing the
      // work, and a filesystem with one-second timestamps needs to see a new
      // second.
      await utimes(file, new Date(), new Date(Date.now() + 2000));

      const edited = await fetch(`${url}/lib/core/reactive.js`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(edited.status, 200);
      assert.equal(await edited.text(), 'export const reactive = 2;\n');
      assert.notEqual(edited.headers.get('etag'), etag);
    });
  });
});

void test('a transform is not validated by the file, unless it says it is', async () => {
  await withFixture(async ({ mounts, appDir }) => {
    const entry = join(appDir, 'index.html');
    const generated = Buffer.from('<!doctype html><body>generated</body>\n');

    // No ETag of its own, because stat describes the file and a body built from more
    // than the file would be revalidated against something that does not change with
    // it.
    await withOrigin({ mounts, transform: (file) => (file === entry ? { body: generated } : null) },
      async (url) => {
        const response = await fetch(`${url}/index.html`);
        assert.equal(response.headers.get('etag'), null);
        const conditional = await fetch(`${url}/index.html`, { headers: { 'If-None-Match': '*' } });
        assert.equal(conditional.status, 200);
      },
    );

    // And one that knows its own bytes says so, and gets the 304.
    await withOrigin(
      {
        mounts,
        transform: (file) =>
          file === entry ? { body: generated, headers: { ETag: '"generated-1"' } } : null,
      },
      async (url) => {
        const response = await fetch(`${url}/index.html`);
        assert.equal(response.headers.get('etag'), '"generated-1"');
        const conditional = await fetch(`${url}/index.html`, {
          headers: { 'If-None-Match': '"generated-1"' },
        });
        assert.equal(conditional.status, 304);
        assert.equal(await conditional.text(), '');
      },
    );
  });
});

void test('a request addressed to another hostname is refused before any route sees it', async () => {
  await withFixture(async ({ mounts }) => {
    /** @type {string[]} */
    const routed = [];
    await withOrigin(
      {
        mounts,
        allowedHosts: ['dev.test'],
        route: (incoming) => {
          routed.push(incoming.headers.host ?? '');
          return false;
        },
      },
      async (url) => {
        const { port } = new URL(url);
        for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `app.localhost:${port}`, `192.168.1.20:${port}`, `dev.test:${port}`]) {
          assert.equal(await statusFor(`${url}/main.js`, host), 200, host);
        }

        // A rebound hostname reaches neither the route nor the mounts. Neither does a
        // Host that isn't a plain host and port.
        routed.length = 0;
        for (const host of [`rebound.example:${port}`, `127.0.0.1.rebound.example`, 'evil@127.0.0.1']) {
          assert.equal(await statusFor(`${url}/main.js`, host), 403, host);
        }
        assert.deepEqual(routed, []);
      },
    );
  });

  // Node's client fills in an empty Host, so a missing one is asserted here.
  assert.equal(admitsHost(undefined), false);
  assert.equal(admitsHost(''), false);
  assert.equal(admitsHost('DEV.test', ['dev.test']), true);
  assert.equal(admitsHost('localhost.rebound.example'), false);
});

void test('a symlink out of a mount is refused, and a dotfile is never served', async () => {
  await withFixture(async ({ root, appDir, mounts }) => {
    await writeFile(join(appDir, '.env'), 'TOKEN=secret\n');
    await mkdir(join(appDir, '.git'));
    await writeFile(join(appDir, '.git', 'config'), '[remote]\n');
    await mkdir(join(appDir, '.well-known'));
    await writeFile(join(appDir, '.well-known', 'security.txt'), 'Contact: x\n');
    await symlink(join(root, 'secret.txt'), join(appDir, 'leak.txt'));
    await symlink(root, join(appDir, 'up'));
    await symlink(join(appDir, 'main.js'), join(appDir, 'alias.js'));

    await withOrigin({ mounts, fallback: join(appDir, 'index.html') }, async (url) => {
      assert.equal((await fetch(`${url}/leak.txt`)).status, 403);
      assert.equal((await fetch(`${url}/up/secret.txt`)).status, 403);
      assert.equal((await fetch(`${url}/up/lib/core/reactive.js`)).status, 403);

      // A link that stays inside the mount is an ordinary file.
      const alias = await fetch(`${url}/alias.js`);
      assert.equal(alias.status, 200);
      assert.equal(await alias.text(), 'export const main = 1;\n');

      for (const path of ['/.env', '/%2eenv', '/.git/config', '/nested/../.env', '/.env', '/lib/.hidden']) {
        assert.equal((await fetch(`${url}${path}`, NAVIGATION)).status, 403, path);
      }
      assert.equal((await fetch(`${url}/.well-known/security.txt`)).status, 200);
    });
  });
});

void test('the history fallback meets the symlink rule the file a URL names meets', async () => {
  await withFixture(async ({ root, appDir, mounts }) => {
    const entry = join(appDir, 'index.html');
    await rm(entry);
    await symlink(join(root, 'secret.txt'), entry);

    // The direct request, the directory index and a navigation to a missing route
    // all select the same linked document, and none of them reads past the mount.
    await withOrigin({ mounts, fallback: entry }, async (url) => {
      for (const path of ['/index.html', '/', '/settings/profile']) {
        const response = await fetch(`${url}${path}`, NAVIGATION);
        assert.equal(response.status, 403, path);
        assert.doesNotMatch(await response.text(), /not yours/u, path);
      }
    });

    // A fallback linked inside its mount is an ordinary document.
    await rm(entry);
    await writeFile(join(appDir, 'shell.html'), '<!doctype html><body>shell</body>\n');
    await symlink(join(appDir, 'shell.html'), entry);
    await withOrigin({ mounts, fallback: entry }, async (url) => {
      const response = await fetch(`${url}/settings/profile`, NAVIGATION);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), '<!doctype html><body>shell</body>\n');
    });

    // A fallback no mount holds has no mount to stay inside.
    await withOrigin({ mounts, fallback: join(root, 'secret.txt') }, async (url) => {
      const response = await fetch(`${url}/settings/profile`, NAVIGATION);
      assert.equal(response.status, 403);
      assert.doesNotMatch(await response.text(), /not yours/u);
    });
  });
});

void test('sameOrigin trusts the browser\'s own marks, and a request with none', () => {
  /** @param {Record<string, string>} headers */
  const from = (headers) => sameOrigin(/** @type {import('node:http').IncomingMessage} */ (/** @type {unknown} */ ({ headers: { host: 'localhost:8000', ...headers } })));

  assert.equal(from({ 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(from({ 'sec-fetch-site': 'cross-site', origin: 'http://localhost:8000' }), false);
  assert.equal(from({ 'sec-fetch-site': 'same-site' }), false);
  assert.equal(from({ origin: 'http://localhost:8000' }), true);
  assert.equal(from({ origin: 'https://attacker.example' }), false);
  assert.equal(from({ origin: 'null' }), false);
  assert.equal(from({}), true);
});
