import { html } from 'lit';
import { SignalElement } from '@core/elements/signal-element.js';
import { ApiError } from '@core/http/client.js';
import {
  NAVIGATION_MEASURE,
  ROUTER_MARK,
  attachRouter,
  currentPath,
  isNavigating,
  navigate,
  navigationError,
  navigationSettled,
  routeParams,
} from '@core/navigation/router.js';
import { assert, mount, present, settled, unmountAll } from '../harness.js';

/** @import { RouterAttachment } from '@core/navigation/router.js' */
/** @import { NavigationOutcome, RouteDef, RouteResolver } from '@core/navigation/types.js' */

/**
 * How a navigation says it ended, with the screen's URL, its status and a reason.
 * ADR-0163.
 */

class OutcomeHome extends SignalElement {
  render() {
    return html`<span class="view">home</span>`;
  }
}
customElements.define('outcome-home', OutcomeHome);

/** A page that shows its record, and says so itself when there is none. */
class OutcomeRecord extends SignalElement {
  static properties = { record: {} };

  /** @type {string | null | undefined} */
  record = undefined;

  render() {
    return html`<span class="view">${this.record ?? 'no record'}</span>`;
  }
}
customElements.define('outcome-record', OutcomeRecord);

class OutcomeLayout extends OutcomeRecord {
  render() {
    return html`<span class="layout">${this.record ?? 'no record'}</span><x-route-outlet></x-route-outlet>`;
  }
}
customElements.define('outcome-layout', OutcomeLayout);

class OutcomeMissing extends SignalElement {
  render() {
    return html`<span class="view">nothing at ${currentPath.value}</span>`;
  }
}
customElements.define('outcome-missing', OutcomeMissing);

class OutcomeSectionMissing extends SignalElement {
  render() {
    return html`<span class="view">no such page in this section</span>`;
  }
}
customElements.define('outcome-section-missing', OutcomeSectionMissing);

/** What the API client throws when the API answers `status`. @param {number} status */
const answered = (status) => new ApiError(status, 'no_such_post', '/posts/nope');

/** Resolves `hello` and `world`, and rejects any other id as an API that answers 404. @type {RouteResolver} */
const post = ({ params }) =>
  params.id === 'hello' || params.id === 'world'
    ? Promise.resolve(`post ${params.id}`)
    : Promise.reject(answered(404));

const missing = { path: '*', component: 'outcome-missing', status: 404 };

/** @type {RouteDef[]} */
const blog = [
  { path: '/', component: 'outcome-home' },
  { path: '/posts/:id', component: 'outcome-record', resolve: { record: post } },
  missing,
];

/**
 * @param {unknown} actual
 * @param {unknown} expected
 * @param {string} [message]
 */
const same = (actual, expected, message) => {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);
};

describe('the outcome of a navigation', () => {
  /** @type {RouterAttachment | null} */
  let app = null;
  let restoreUrl = '';

  /**
   * @param {readonly RouteDef[]} routes
   * @param {string} at
   */
  async function startAt(routes, at) {
    const host = mount('<div><main></main></div>');
    history.replaceState(null, '', at);
    app = await attachRouter(host, routes);
    const outlet = present(app.outlet);
    await settled(outlet);
    return outlet;
  }

  /** @param {string} href */
  async function go(href) {
    await navigate(href);
    await settled(present(present(app).outlet));
  }

  /** What each navigation said, oldest first, with the path and query of its URL. */
  const outcomes = () =>
    performance
      .getEntriesByName(NAVIGATION_MEASURE, 'measure')
      .map((entry) => /** @type {{ detail: NavigationOutcome }} */ (/** @type {unknown} */ (entry)).detail)
      .map(({ url, ...rest }) => ({ at: new URL(url).pathname + new URL(url).search, ...rest }));

  /** @param {HTMLElement} outlet */
  const shown = (outlet) => outlet.querySelector('.view')?.textContent ?? '';

  beforeEach(() => {
    restoreUrl = location.pathname + location.search;
    navigationError.value = null;
    performance.clearMeasures(NAVIGATION_MEASURE);
    performance.clearMarks(ROUTER_MARK);
  });

  afterEach(() => {
    app?.stop();
    app = null;
    history.replaceState(null, '', restoreUrl);
    unmountAll();
  });

  it('is the page and its status when nothing went wrong', async () => {
    await startAt(blog, '/posts/hello?tab=2');

    same(outcomes(), [{ at: '/posts/hello?tab=2', failed: false, status: 200, reason: null }]);
  });

  it('marks the page once a router attaches, so a page without one can be told apart', async () => {
    assert.equal(performance.getEntriesByName(ROUTER_MARK, 'mark').length, 0);
    await startAt(blog, '/');
    assert.equal(performance.getEntriesByName(ROUTER_MARK, 'mark').length, 1);
  });

  describe('of a navigation that failed', () => {
    const broken = {
      path: '/broken',
      component: 'outcome-record',
      resolve: { record: () => Promise.reject(answered(500)) },
    };

    it('names the cause, and the screen that stayed', async () => {
      await startAt([...blog.slice(0, 2), broken, missing], '/gone');

      await go('/broken');

      same(outcomes(), [
        { at: '/gone', failed: false, status: 404, reason: null },
        { at: '/gone', failed: true, status: 404, reason: '500 no_such_post for /posts/nope' },
      ]);
    });

    it('is a 500 on entry, because no screen stands behind it', async () => {
      await assert.rejects(() => startAt([broken], '/broken'), '500 no_such_post');

      same(outcomes(), [
        { at: '/broken', failed: true, status: 500, reason: '500 no_such_post for /posts/nope' },
      ]);
    });

    it('is a 500 once the old screen is gone', async () => {
      await startAt(
        [
          {
            path: '/',
            component: 'outcome-home',
            unmount: () => {
              throw new Error('teardown exploded');
            },
          },
          { path: '/next', component: 'outcome-home' },
        ],
        '/',
      );

      await go('/next');

      same(outcomes().slice(1), [
        { at: '/next', failed: true, status: 500, reason: 'teardown exploded' },
      ]);
    });

    it('covers every other status a resolver may meet', async () => {
      for (const status of [400, 401, 403, 500, 503]) {
        const outlet = await startAt(
          [
            { path: '/', component: 'outcome-home' },
            { path: '/posts/:id', component: 'outcome-record', resolve: { record: () => Promise.reject(answered(status)) } },
            missing,
          ],
          '/',
        );
        await go('/posts/nope');

        assert.includes(present(navigationError.value).message, String(status));
        assert.equal(shown(outlet), 'home', `${String(status)} leaves the screen`);
        assert.equal(location.pathname, '/');
        unmountAll();
      }
    });
  });

  describe('of a record that does not exist', () => {
    it('is the not-found page at the URL that was asked, for a link', async () => {
      const outlet = await startAt(blog, '/posts/hello');

      await go('/posts/nope?from=list');

      assert.equal(shown(outlet), 'nothing at /posts/nope');
      assert.equal(location.pathname + location.search, '/posts/nope?from=list');
      assert.equal(navigationError.value, null, 'the visitor has a page, so nothing failed');
      assert.equal(isNavigating.value, false);
      same(routeParams.value, { rest: 'posts/nope' });
      same(outcomes().at(-1), {
        at: '/posts/nope?from=list',
        failed: false,
        status: 404,
        reason: '404 no_such_post for /posts/nope',
      });

      await go('/posts/world');
      assert.equal(shown(outlet), 'post world');
      same(outcomes().at(-1), { at: '/posts/world', failed: false, status: 200, reason: null });
    });

    it('is the not-found page for a first visit, so the application starts', async () => {
      const outlet = await startAt(blog, '/posts/nope');

      assert.equal(shown(outlet), 'nothing at /posts/nope');
      same(outcomes(), [
        { at: '/posts/nope', failed: false, status: 404, reason: '404 no_such_post for /posts/nope' },
      ]);
    });

    it('leads back to the page before it', async () => {
      const outlet = await startAt(blog, '/posts/hello');
      await go('/posts/nope');

      history.back();
      await new Promise((resolve) => {
        addEventListener('popstate', resolve, { once: true });
      });
      await navigationSettled();
      await settled(outlet);

      assert.equal(shown(outlet), 'post hello');
    });

    it('keeps the status the record said, whatever the not-found page names', async () => {
      const gone = { path: '/posts/:id', component: 'outcome-record', resolve: { record: () => Promise.reject(answered(410)) } };
      await startAt([gone, missing], '/posts/old');
      await go('/nowhere');

      assert.sameArray(outcomes().map(({ status }) => status), [410, 404]);
    });

    it('reads the status of any error, not only the API client’s', async () => {
      await startAt(
        [
          {
            path: '/posts/:id',
            component: 'outcome-record',
            resolve: {
              record: () => {
                throw Object.assign(new Error('the post is gone'), { status: 404 });
              },
            },
          },
          { path: '*', component: 'outcome-missing' },
        ],
        '/posts/nope',
      );

      same(outcomes(), [{ at: '/posts/nope', failed: false, status: 404, reason: 'the post is gone' }]);
    });

    it('fails when a module, and not a record, answers 404', async () => {
      const outlet = await startAt(
        [
          { path: '/', component: 'outcome-home' },
          { path: '/lazy', component: 'outcome-never', load: () => Promise.reject(answered(404)) },
          missing,
        ],
        '/',
      );

      await go('/lazy');

      assert.equal(shown(outlet), 'home');
      assert.includes(present(navigationError.value).message, '404');
    });

    it('takes the nearest not-found page that the missing level does not hold', async () => {
      /** @type {RouteDef[]} */
      const sections = [
        {
          path: '/shop/:id',
          component: 'outcome-layout',
          resolve: { record: post },
          children: [
            { path: 'reviews/:review', component: 'outcome-record', resolve: { record: () => Promise.reject(answered(404)) } },
            { path: '*', component: 'outcome-section-missing', status: 404 },
          ],
        },
        // It matches every URL below, and it is no not-found page.
        { path: '/shop/*', component: 'outcome-home' },
        missing,
      ];
      const outlet = await startAt(sections, '/shop/hello/reviews/9');
      assert.equal(outlet.querySelector('.layout')?.textContent, 'post hello', 'the shop exists and its review does not');
      assert.equal(shown(outlet), 'no such page in this section');

      await go('/shop/nope/reviews/9');
      assert.equal(outlet.querySelector('.layout'), null);
      assert.equal(shown(outlet), 'nothing at /shop/nope/reviews/9');
      assert.sameArray(outcomes().map(({ status }) => status), [404, 404]);
    });

    it('asks the next not-found page when the first one finds nothing either', async () => {
      const outlet = await startAt(
        [
          { path: '/posts/:id', component: 'outcome-record', resolve: { record: post } },
          // A site whose other pages are records too, looked up by their path.
          { path: '*', component: 'outcome-record', resolve: { record: () => Promise.reject(answered(410)) } },
          missing,
        ],
        '/posts/nope',
      );

      assert.equal(shown(outlet), 'nothing at /posts/nope');
      same(
        outcomes(),
        [{ at: '/posts/nope', failed: false, status: 404, reason: '404 no_such_post for /posts/nope' }],
        'the record that was asked for gives the answer',
      );
    });

    it('leaves the outlet empty when the application has no not-found page', async () => {
      const outlet = await startAt(blog.slice(0, 2), '/posts/hello');

      await go('/posts/nope');
      assert.equal(outlet.childElementCount, 0);
      assert.equal(navigationError.value, null);

      await go('/nowhere');
      same(outcomes().slice(1), [
        { at: '/posts/nope', failed: false, status: 404, reason: '404 no_such_post for /posts/nope' },
        { at: '/nowhere', failed: false, status: 404, reason: 'no route matches /nowhere' },
      ]);
    });

    it('asks a view once whether it may be left, and stays when it refuses', async () => {
      let asked = 0;
      let allowed = false;
      const outlet = await startAt(
        [
          {
            path: '/posts/:id',
            component: 'outcome-record',
            resolve: { record: post },
            canDeactivate: () => {
              asked += 1;
              return allowed;
            },
          },
          missing,
        ],
        '/posts/hello',
      );

      await go('/posts/nope');
      assert.equal(shown(outlet), 'post hello');
      assert.equal(location.pathname, '/posts/hello');
      assert.equal(routeParams.value.id, 'hello');
      assert.equal(asked, 1);

      allowed = true;
      await go('/posts/nope');
      assert.equal(shown(outlet), 'nothing at /posts/nope');
      assert.equal(asked, 2);
    });

    it('follows a not-found page that redirects, to a record of the same route', async () => {
      const outlet = await startAt(
        [
          { path: '/posts/:id', component: 'outcome-record', resolve: { record: post } },
          { path: '*', redirect: '/posts/hello' },
        ],
        '/posts/nope',
      );

      assert.equal(shown(outlet), 'post hello');
      assert.equal(location.pathname, '/posts/hello');
      same(outcomes(), [{ at: '/posts/hello', failed: false, status: 200, reason: null }]);
    });

    it('reports a redirect that leads back to the missing record as a loop', async () => {
      await assert.rejects(
        () =>
          startAt(
            [
              { path: '/posts/:id', component: 'outcome-record', resolve: { record: post } },
              { path: '*', redirect: '/posts/nope' },
            ],
            '/posts/nope',
          ),
        'Redirect loop',
      );
    });

    it('aborts the not-found page’s own reads when the visitor moves on', async () => {
      /** @type {AbortSignal[]} */
      const signals = [];
      /** @type {() => void} */
      let started = () => undefined;
      const reading = new Promise((resolve) => {
        started = () => resolve(undefined);
      });
      const outlet = await startAt(
        [
          ...blog.slice(0, 2),
          {
            path: '*',
            component: 'outcome-record',
            resolve: {
              record: ({ signal }) => {
                signals.push(signal);
                started();
                return new Promise((_resolve, reject) => {
                  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                });
              },
            },
          },
        ],
        '/',
      );

      const lost = navigate('/posts/nope');
      await reading;
      assert.equal(signals[0]?.aborted, false, 'the missing record aborted only its own reads');

      await go('/posts/hello');
      await lost;
      assert.equal(signals[0]?.aborted, true);
      assert.equal(shown(outlet), 'post hello');
    });
  });

  describe('of a URL that cannot be decoded', () => {
    it('is a 404, on entry and from a link, and the router goes on', async () => {
      let asked = 0;
      /** @type {RouteDef[]} */
      const routes = [
        { path: '/', component: 'outcome-home' },
        {
          path: '/posts/:id',
          component: 'outcome-record',
          canActivate: () => {
            asked += 1;
            return true;
          },
          resolve: { record: post },
        },
        missing,
      ];
      const outlet = await startAt(routes, '/posts/%E0%A4%A');
      assert.equal(shown(outlet), 'nothing at /posts/%E0%A4%A');
      assert.equal(asked, 0, 'no route is asked about an id nobody can read');
      same(routeParams.value, { rest: 'posts/%E0%A4%A' }, 'the rest stays as the URL has it');

      await go('/posts/hello');
      assert.equal(shown(outlet), 'post hello');

      const link = document.createElement('a');
      link.href = '/posts/%E0%A4%A';
      outlet.append(link);
      link.click();
      await navigationSettled();
      await settled(outlet);
      assert.equal(shown(outlet), 'nothing at /posts/%E0%A4%A');
      assert.equal(location.pathname, '/posts/%E0%A4%A');
      assert.equal(navigationError.value, null);

      await go('/');
      assert.equal(shown(outlet), 'home');
      const unreadable = {
        at: '/posts/%E0%A4%A',
        failed: false,
        status: 404,
        reason: '/posts/%E0%A4%A holds an escape that is not UTF-8',
      };
      same([outcomes()[0], outcomes()[2]], [unreadable, unreadable]);
    });

    it('still reaches a route that owns everything below its prefix', async () => {
      await startAt([{ path: '/apps/*', component: 'outcome-home' }, missing], '/apps/%E0%A4%A');

      same(outcomes(), [{ at: '/apps/%E0%A4%A', failed: false, status: 200, reason: null }]);
    });
  });

  describe('of a route that names its status', () => {
    it('follows the data of a page that shows its own not-found view', async () => {
      const outlet = await startAt(
        [
          {
            path: '/notes/:id',
            component: 'outcome-record',
            resolve: { record: ({ params }) => (params.id === 'known' ? 'a note' : null) },
            status: ({ data, params, pathname, query, route }) => {
              assert.equal(route.path, '/notes/:id');
              assert.equal(pathname, `/notes/${String(params.id)}`);
              assert.equal(query.get('q'), '1');
              return data.record === null ? 404 : 200;
            },
          },
        ],
        '/notes/known?q=1',
      );
      await go('/notes/nope?q=1');

      assert.equal(shown(outlet), 'no record');
      same(outcomes(), [
        { at: '/notes/known?q=1', failed: false, status: 200, reason: null },
        { at: '/notes/nope?q=1', failed: false, status: 404, reason: null },
      ]);
    });

    it('takes the deepest level that names one, and a level that kept its data still counts', async () => {
      await startAt(
        [
          {
            path: '/shops/:id',
            component: 'outcome-layout',
            resolve: { record: ({ params }) => (params.id === 'closed' ? 'closed' : 'open') },
            status: ({ data }) => (data.record === 'closed' ? 410 : 200),
            children: [
              { path: '', component: 'outcome-home' },
              { path: 'map', component: 'outcome-home', status: () => undefined },
              { path: 'lost', component: 'outcome-home', status: 404 },
            ],
          },
        ],
        '/shops/closed',
      );
      await go('/shops/closed/map');
      await go('/shops/closed/lost');
      await go('/shops/corner/map');

      assert.sameArray(outcomes().map(({ status }) => status), [410, 410, 404, 200]);
    });

    it('fails the navigation, before anything changes, when it names no whole number', async () => {
      for (const named of ['404', Number.NaN, Promise.resolve(404), null]) {
        const outlet = await startAt(
          [
            { path: '/', component: 'outcome-home' },
            { path: '/odd', component: 'outcome-record', status: () => /** @type {number} */ (/** @type {unknown} */ (named)) },
          ],
          '/',
        );
        await go('/odd');

        assert.includes(present(navigationError.value).message, 'Route "/odd" has a status that is not a whole number');
        assert.equal(shown(outlet), 'home');
        assert.equal(location.pathname, '/');
        unmountAll();
      }
    });
  });
});
