/**
 * The API behind the parity fixture. It says what it was asked, sets the cookies and sends
 * the redirects a URL names, and has one answer that never ends.
 */

import { createServer } from 'node:http';

const PIXEL = Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64');

/** Every request it got, in order. @type {{ method: string, url: string }[]} */
export const asked = [];

export const api = createServer((request, response) => {
  const url = String(request.url);
  asked.push({ method: String(request.method), url });
  const [path = '', ...rest] = url.split('?');
  const query = rest.join('?');
  /** @param {number} status @param {string} [body] @param {import('node:http').OutgoingHttpHeaders} [headers] */
  const say = (status, body = '', headers = {}) => response.writeHead(status, { 'Content-Type': 'text/plain', ...headers }).end(body);

  if (path === '/api/ada.gif') response.writeHead(200, { 'Content-Type': 'image/gif' }).end(PIXEL);
  else if (path === '/api/echo') say(200, `${url} ${request.headers.accept ?? ''} ${String(request.headers['x-own'] ?? '')}`);
  else if (path.endsWith('/cookies')) say(200, request.headers.cookie ?? 'none');
  else if (path.endsWith('/set')) say(200, 'set', { 'Set-Cookie': decodeURIComponent(query) });
  else if (path.startsWith('/api/status/')) say(Number(path.slice(12)), path === '/api/status/204' ? '' : 'no');
  else if (path === '/api/to') say(302, 'moved', { Location: query });
  else if (path === '/api/loop') say(302, 'moved', { Location: '/api/loop' });
  else if (path === '/api/elsewhere') say(302, 'moved', { Location: `http://localhost:${String(request.socket.localPort)}/api/secret` });
  else if (path === '/api/endless') response.writeHead(200, { 'Content-Type': 'text/plain' }).write('first');
  else if (path === '/api/slow') setTimeout(say, 300, 200, 'slow');
  else say(404, 'no such path');
});
