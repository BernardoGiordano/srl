/** What a read answers. @param {Response} response */
const answer = async (response) => [
  response.status,
  response.ok,
  response.type,
  response.redirected,
  response.url.slice(response.url === '' ? 0 : location.origin.length),
  response.headers.get('content-type'),
  await response.text(),
];

const read = async (input, init) => answer(await fetch(input, init));

const refused = async (input, init) => {
  try {
    return (await read(input, init))[0];
  } catch (error) {
    return error.name;
  }
};

const wait = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

export const reads = {
  'a file of the build': () => read('/app.manifest.json'),
  'a file that is missing': () => read('/nowhere.json'),
  'a page of the application': async () => (await fetch('/topbar')).status,
  'a write to a file': () => read('/app.manifest.json', { method: 'POST', body: 'x' }),
  'an upstream': () => read('/api/echo?a=1'),
  'an upstream, by a relative URL and a Request': () => read(new Request('api/echo', { headers: { 'x-own': '1' } })),
  'the head of an answer': () => read('/api/echo', { method: 'HEAD' }),
  'a write to an upstream': () => read('/api/echo', { method: 'POST', body: 'x' }),
  'an upstream that is down': () => read('/down/x'),
  'an upstream that says no': () => read('/api/status/404'),
  'an answer without a body': () => read('/api/status/204'),
  'a redirect to another path': () => read('/api/to?/api/echo?b=2'),
  'a redirect beside itself': () => read('/api/to?echo'),
  'a redirect to a file of the build': () => read('/api/to?/app.manifest.json'),
  'redirects one after another': () => read('/api/to?/api/to?/api/to?/api/echo'),
  'redirects without end': () => refused('/api/loop'),
  'a redirect to another site': () => refused('/api/elsewhere'),
  'a redirect that is not followed': () => read('/api/to?/api/echo', { redirect: 'manual' }),
  'a redirect that is an error': () => refused('/api/to?/api/echo', { redirect: 'error' }),
  'another site': async () => [await refused('https://evil.example/'), await refused('//evil.example/x')],
  'a read that is given up': async () => {
    const controller = new AbortController();
    const waiting = refused('/api/slow', { signal: controller.signal });

    // Chrome may not send a read that is aborted at once, and then its record has none.
    setTimeout(() => controller.abort(), 100);
    return waiting;
  },
  'an answer without an end': () => Promise.race([fetch('/api/endless', { headers: { accept: 'text/event-stream' } }).then(() => 'answered'), wait(1_000, 'still waiting')]),
};

/** The names and values a server saw. */
const sent = async (path, init) => (await fetch(path, init)).text();

export const cookies = {
  'a visitor without cookies': () => sent('/api/cookies'),
  'an answer sets one': async () => {
    const response = await fetch('/api/set?session=1;%20Path=/');
    return [response.headers.get('set-cookie'), await sent('/api/cookies'), document.cookie];
  },
  'an answer renews it': async () => {
    await fetch('/api/set?session=2;%20Path=/;%20HttpOnly');
    return [await sent('/api/cookies'), document.cookie];
  },
  'a script leaves it alone': async () => {
    document.cookie = 'session=mine; Path=/';
    return [await sent('/api/cookies'), document.cookie];
  },
  'one belongs to the directory that set it': async () => {
    await fetch('/api/deep/set?inner=1');
    return [await sent('/api/cookies'), await sent('/api/deep/cookies'), document.cookie];
  },
  'the longest path goes first': async () => {
    await fetch('/api/set?session=3;%20Path=/api/deep');
    return sent('/api/deep/cookies');
  },
  'a script writes one': async () => {
    document.cookie = 'theme=dark; Path=/; Max-Age=60';
    return [document.cookie, await sent('/api/cookies')];
  },
  'a read without credentials': async () => {
    const before = await sent('/api/cookies', { credentials: 'omit' });
    await fetch('/api/set?ignored=1;%20Path=/', { credentials: 'omit' });
    return [before, document.cookie];
  },
  'a page names no cookie of its own': () => sent('/api/cookies', { headers: { cookie: 'session=forged' } }),
  'they expire': async () => {
    await fetch('/api/set?session=;%20Path=/;%20Max-Age=0');
    document.cookie = 'theme=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
    return [await sent('/api/cookies'), document.cookie];
  },
};
