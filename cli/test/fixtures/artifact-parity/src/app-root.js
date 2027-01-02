import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { attachRouter } from '@core/navigation/router.js';

import { AvatarPage } from './pages/avatar-page.js';
import { BreadcrumbPage } from './pages/breadcrumb-page.js';
import { MenuPage } from './pages/menu-page.js';
import { AppShellPage } from './pages/app-shell-page.js';
import { SidebarPage } from './pages/sidebar-page.js';
import { ProbesPage } from './pages/probes-page.js';
import { TopbarPage } from './pages/topbar-page.js';
import { address, hash } from './probes/address.js';
import { ask } from './probes/ask.js';
import { controls } from './probes/controls.js';
import { dom } from './probes/dom.js';
import { globals } from './probes/globals.js';
import { cookies, reads } from './probes/reads.js';
import { DialogPage } from './pages/dialog-page.js';
import { ComboboxPage } from './pages/combobox-page.js';
import { DateRangePage } from './pages/date-range-page.js';
import { FieldPage } from './pages/field-page.js';
import { FilterPage } from './pages/filter-page.js';
import { TablePage } from './pages/table-page.js';

/** What a page leaves for, and how. It never settles, because its page is gone. @param {() => void} go */
const leaves = (go) => () => {
  go();
  return new Promise(() => {});
};

/** One page for each element of the collection, or for a few that belong together. */
const routes = [
  { path: 'avatar', component: AvatarPage, head: { title: 'The avatar' } },
  { path: 'breadcrumb', component: BreadcrumbPage, head: { title: 'The breadcrumb' } },
  { path: 'menu', component: MenuPage, head: { title: 'The menu' } },
  { path: 'app-shell', component: AppShellPage, head: { title: 'The app shell' } },
  { path: 'sidebar', component: SidebarPage, head: { title: 'The sidebar' } },
  { path: 'topbar', component: TopbarPage, head: { title: 'The topbar' } },
  { path: 'dialog', component: DialogPage, head: { title: 'The dialog' } },
  { path: 'combobox', component: ComboboxPage, head: { title: 'The combobox' } },
  { path: 'date-range', component: DateRangePage, head: { title: 'The date range' } },
  { path: 'field', component: FieldPage, head: { title: 'The field' } },
  { path: 'filter', component: FilterPage, head: { title: 'The filter' } },
  { path: 'table', component: TablePage, head: { title: 'The table' } },
  ...Object.entries({ address, controls, cookies, dom, globals, hash, reads }).map(([path, probes]) => ({
    path,
    component: ProbesPage,
    resolve: { answers: ask(probes) },
  })),
  ...Object.entries({
    'leave-by-assign': () => location.assign('https://idp.example/authorize?state=1#x'),
    'leave-by-replace': () => location.replace('/auth/login?next=%2F'),
    'leave-by-href': () => { location.href = '//idp.example'; },
    'leave-by-part': () => { location.search = '?a'; },
    'leave-by-reload': () => location.reload(),
  }).map(([path, go]) => ({ path, component: TopbarPage, resolve: { nothing: leaves(go) } })),
  {
    path: 'moved',
    component: TopbarPage,
    canActivate: async () => {
      await fetch('/api/set?session=moved;%20Path=/');
      return '/topbar';
    },
  },
  {
    path: 'broken',
    component: TopbarPage,
    resolve: {
      nothing: async () => {
        await fetch('/api/set?session=broken;%20Path=/');
        throw new Error('the order is gone');
      },
    },
  },
];

/** Every state an element renders in, for a comparison of the two renderers. */
export class AppRoot extends SignalElement {
  onMount() {
    void attachRouter(this, routes).catch((cause) => {
      console.error(cause);
    });
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
