/**
 * The cookies one page reads and sends, as its visitor's browser would keep them. ADR-0166.
 *
 * It starts with what the visitor sent, which is names and values alone. An upstream's
 * answer can replace one while the page renders, such as a session it renews. The page's
 * next read then sends the new value, and the visitor's browser has to store it too.
 *
 * `Domain` and `Secure` are left to that browser. Every cookie here goes to an upstream of
 * the page's own origin.
 */

/**
 * `path` is null for a cookie the visitor sent, because a request doesn't say which paths
 * it belongs to.
 *
 * @typedef {{ name: string, value: string, path: string | null, httpOnly: boolean }} Cookie
 */

export class CookieJar {
  /** @type {Cookie[]} */
  #cookies;

  /** The `Set-Cookie` lines the visitor's browser has to store. @type {string[]} */
  received = [];

  /** @param {string} [header] The `Cookie` header the visitor sent */
  constructor(header = '') {
    this.#cookies = header
      .split(';')
      .map((pair) => ({ ...nameAndValue(pair), path: null, httpOnly: false }))
      .filter(({ name, value }) => name !== '' || value !== '');
  }

  /** What a request for `pathname` carries. @param {string} pathname */
  header(pathname) {
    return written(this.#cookies.filter(({ path }) => path === null || covers(path, pathname)));
  }

  /** What `document.cookie` reads on a page at `pathname`. @param {string} pathname */
  readable(pathname) {
    return written(this.#cookies.filter(({ path, httpOnly }) => !httpOnly && (path === null || covers(path, pathname))));
  }

  /**
   * Keep a cookie that an answer to `url` sets, here and for the visitor.
   *
   * A cookie without a `Path` belongs to the directory of the URL that set it. The line
   * travels on the page's own response, so it names that directory.
   *
   * @param {string} line A `Set-Cookie` header
   * @param {URL} url
   * @param {number} now
   */
  receive(line, url, now) {
    const { cookie, expired, named } = cookieOf(line, url, now);
    this.#store(cookie, expired);
    this.received.push(named ? line : `${line}; Path=${String(cookie.path)}`);
  }

  /**
   * Keep what the page assigns to `document.cookie`. The page does it again in the browser,
   * so nothing is sent to the visitor. A script can't touch an `HttpOnly` cookie.
   *
   * @param {string} line
   * @param {URL} url
   * @param {number} now
   */
  write(line, url, now) {
    const { cookie, expired } = cookieOf(line, url, now);
    if (cookie.httpOnly || this.#cookies.some((one) => one.httpOnly && isSame(one, cookie))) return;
    this.#store(cookie, expired);
  }

  /** @param {Cookie} cookie @param {boolean} expired */
  #store(cookie, expired) {
    this.#cookies = this.#cookies.filter((one) => !isSame(one, cookie));
    if (!expired && (cookie.name !== '' || cookie.value !== '')) this.#cookies.push(cookie);
  }
}

/** The visitor's own cookie of a name is the one a new cookie replaces. @param {Cookie} kept @param {Cookie} next */
function isSame(kept, next) {
  return kept.name === next.name && (kept.path === null || kept.path === next.path);
}

/**
 * @param {string} line
 * @param {URL} url
 * @param {number} now
 * @returns {{ cookie: Cookie, expired: boolean, named: boolean }} `named` says whether the line has a path of its own
 */
function cookieOf(line, url, now) {
  const [pair = '', ...rest] = line.split(';');
  const attributes = new Map(
    rest.map((text) => {
      const { name, value } = nameAndValue(text.includes('=') ? text : `${text}=`);
      return [name.toLowerCase(), value];
    }),
  );
  const path = attributes.get('path') ?? '';
  const named = path.startsWith('/');
  return {
    cookie: {
      ...nameAndValue(pair),
      path: named ? path : directoryOf(url.pathname),
      httpOnly: attributes.has('httponly'),
    },
    expired: hasExpired(attributes, now),
    named,
  };
}

/** @param {string} pair */
function nameAndValue(pair) {
  const at = pair.indexOf('=');
  return { name: pair.slice(0, Math.max(at, 0)).trim(), value: pair.slice(at + 1).trim() };
}

/** A longer path goes first, as a browser sends them. @param {readonly Cookie[]} cookies */
function written(cookies) {
  return [...cookies]
    .sort((left, right) => (right.path ?? '/').length - (left.path ?? '/').length)
    .map(({ name, value }) => (name === '' ? value : `${name}=${value}`))
    .join('; ');
}

/** @param {string} path @param {string} pathname */
function covers(path, pathname) {
  return pathname === path || (pathname.startsWith(path) && (path.endsWith('/') || pathname[path.length] === '/'));
}

/** @param {string} pathname */
function directoryOf(pathname) {
  return pathname.slice(0, pathname.lastIndexOf('/')) || '/';
}

/** @param {ReadonlyMap<string, string>} attributes @param {number} now */
function hasExpired(attributes, now) {
  const age = attributes.get('max-age') ?? '';
  if (/^-?\d+$/u.test(age)) return Number(age) <= 0;
  const expires = Date.parse(attributes.get('expires') ?? '');
  return !Number.isNaN(expires) && expires <= now;
}
