import { outcome } from './ask.js';

/** The address without the origin, which each renderer has its own of. */
const here = () => location.href.slice(location.origin.length);

/** @param {string} href */
const pushed = (href) => outcome(() => {
  history.pushState(null, '', href);
  return here();
});

export const address = {
  'an entry on this origin': () => ['/a?b#c', 'd', '?e', '#f', `${location.origin}/g`, '/.//h', '/%2Fi'].map(pushed),
  'an entry on another origin': () => ['https://evil.example/', '//evil.example/x', '/\\evil.example', 'http://a@127.0.0.1/', 'http://127.0.0.1:1/', 'https://127.0.0.1/', 'javascript:1', 'data:,x', 'http://['].map(pushed),
  'an entry that replaces': () => [outcome(() => history.replaceState(null, '', '//evil.example')), outcome(() => history.replaceState(null, '', '/j') ?? here())],
  'the state of an entry': () => {
    const state = { at: 1, list: [1] };
    history.pushState(state, '', '/k');
    state.at = 2;
    const said = [history.state];
    history.replaceState(undefined, '');
    return [...said, history.state, outcome(() => history.pushState(() => {}, ''))];
  },
  'an address of its parts': () => {
    history.replaceState(null, '', '/p?q=1#r');
    return [location.pathname, location.search, location.hash, String(location) === location.href, location.protocol, location.hostname, document.location === location];
  },
  'back where it began': () => {
    history.replaceState(null, '', '/address');
    return here();
  },
};

/** How often this page was asked for. */
let visits = 0;

export const hash = {
  'a hash set while the page loads': () => {
    visits += 1;
    const before = location.hash;
    location.hash = 'there';
    return [visits, before, here()];
  },
};
