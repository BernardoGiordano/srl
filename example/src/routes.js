import { inject } from '@core/foundation/inject.js';
import { t } from '@core/localization/i18n.js';
import { remoteRoutes } from '@core/remotes/mfe.js';
import { requireScope, requireSession } from '@auth/guard.js';

import { INVENTORY_SERVICE } from './services/inventory-service.js';

import { LoginPage } from './pages/login-page.js';
import { NotFoundPage } from './pages/not-found-page.js';

/** @import { RouteDef, RouteResolver } from '@core/navigation/types.js' */

/**
 * The rows the warehouses page renders. The resolver reads nothing but its context,
 * so a test, a prerenderer or a server can run it without mounting the page.
 * ADR-0145.
 *
 * @type {RouteResolver}
 */
export const warehouseRows = ({ signal }) =>
  inject(INVENTORY_SERVICE)
    .warehouses(signal)
    .then((result) => result.rows);

/**
 * The route table, like Angular's `Routes`, with every kind of entry appearing once.
 *
 *   eager          `component` on a class this module imported, for the login screen
 *                  and the not-found page.
 *   lazy           `load` resolving the class, like Angular's `loadComponent`. No entry
 *                  names a tag, because the class carries it.
 *   layout         a parent with a component, such as `shell-layout` and the two
 *                  detail screens. It stays mounted while its children come and go.
 *   componentless  a parent with children and no component, such as `sales`. It
 *                  contributes a path prefix.
 *   guarded        `canActivate`, once per section.
 *   headed         `head`, the document's title and `<meta>` tags for the route. ADR-0157.
 *   resolved       `resolve`, like Angular's resolver. The warehouses route fetches its
 *                  rows before the page mounts. ADR-0145.
 *   redirect       a child with `path: ''`, because a section URL has to land
 *                  somewhere.
 *   remote         contributed by the manifest, mounted at a path prefix, and loaded
 *                  on first navigation into it.
 *   catch-all      last, because first match wins.
 *
 * Nearly everything is a child of the shell, one route whose path is `''` and whose
 * `canActivate` is the only place `requireSession` appears. Scope guards on the leaves are an
 * affordance, because the server enforces the same scope on every request.
 *
 * @returns {RouteDef[]}
 */
export function createRoutes() {
  return [
    // Outside the shell, and the one route a signed-out visitor is allowed to
    // render.
    { path: '/login', component: LoginPage, head: () => ({ title: `${t('login.title')} — Meridian` }) },

    {
      path: '',
      load: () => import('./pages/shell-layout.js').then((m) => m.ShellLayout),
      canActivate: requireSession,
      children: [
        { path: '', load: () => import('./pages/dashboard-page.js').then((m) => m.DashboardPage) },

        /* ── Sales ────────────────────────────────────────────────────────── */
        {
          path: 'sales',
          children: [
            { path: '', redirect: '/sales/orders' },
            {
              path: 'orders',
              load: () => import('./pages/sales/orders-page.js').then((m) => m.OrdersPage),
              canActivate: requireScope('sales:read'),
            },
            {
              // A layout of its own, so the order's header stays mounted while the
              // three tabs replace each other and switching tabs neither refetches
              // the order nor loses the scroll position.
              path: 'orders/:id',
              load: () => import('./pages/sales/order-detail-page.js').then((m) => m.OrderDetailPage),
              canActivate: requireScope('sales:read'),
              children: [
                { path: '', load: () => import('./pages/sales/order-summary-tab.js').then((m) => m.OrderSummaryTab) },
                { path: 'lines', load: () => import('./pages/sales/order-lines-tab.js').then((m) => m.OrderLinesTab) },
                { path: 'history', load: () => import('./pages/sales/order-history-tab.js').then((m) => m.OrderHistoryTab) },
              ],
            },
            {
              path: 'customers',
              load: () => import('./pages/sales/customers-page.js').then((m) => m.CustomersPage),
              canActivate: requireScope('sales:read'),
            },
            /*
             * One customer, three modes, two routes. Creating is its own URL because there is no record
             * to name. `?edit=true` separates reading from editing, because a query change on a matched
             * route re-renders and doesn't fetch again.
             *
             * A query parameter cannot be a route guard, so the screen checks `sales:write` for an edit.
             * `example/server/api.mjs` refuses the write either way.
             *
             * `customers/new` precedes `customers/:id`, because first match wins and `new` would
             * otherwise bind as an id.
             */
            {
              path: 'customers/new',
              load: () => import('./pages/sales/customer-detail-page.js').then((m) => m.CustomerDetailPage),
              canActivate: requireScope('sales:write'),
              canDeactivate: confirmUnsavedCustomer,
            },
            {
              path: 'customers/:id',
              load: () => import('./pages/sales/customer-detail-page.js').then((m) => m.CustomerDetailPage),
              canActivate: requireScope('sales:read'),
              canDeactivate: confirmUnsavedCustomer,
            },
          ],
        },

        /* ── Inventory ────────────────────────────────────────────────────── */
        {
          path: 'inventory',
          canActivate: requireScope('inventory:read'),
          children: [
            { path: '', redirect: '/inventory/products' },
            { path: 'products', load: () => import('./pages/inventory/products-page.js').then((m) => m.ProductsPage) },
            { path: 'movements', load: () => import('./pages/inventory/movements-page.js').then((m) => m.MovementsPage) },
            {
              path: 'warehouses',
              load: () => import('./pages/inventory/warehouses-page.js').then((m) => m.WarehousesPage),
              resolve: { rows: warehouseRows },
            },
          ],
        },

        /* ── People ───────────────────────────────────────────────────────── */
        {
          path: 'people',
          canActivate: requireScope('people:read'),
          children: [
            { path: '', redirect: '/people/employees' },
            { path: 'employees', load: () => import('./pages/people/employees-page.js').then((m) => m.EmployeesPage) },
            {
              path: 'employees/:id',
              load: () => import('./pages/people/employee-detail-page.js').then((m) => m.EmployeeDetailPage),
              children: [
                { path: '', load: () => import('./pages/people/employee-profile-tab.js').then((m) => m.EmployeeProfileTab) },
                { path: 'contracts', load: () => import('./pages/people/employee-contracts-tab.js').then((m) => m.EmployeeContractsTab) },
                { path: 'documents', load: () => import('./pages/people/employee-documents-tab.js').then((m) => m.EmployeeDocumentsTab) },
              ],
            },
            { path: 'teams', load: () => import('./pages/people/teams-page.js').then((m) => m.TeamsPage) },
          ],
        },

        /* ── Settings ─────────────────────────────────────────────────────── */
        {
          path: 'settings',
          load: () => import('./pages/settings/settings-layout.js').then((m) => m.SettingsLayout),
          children: [
            { path: '', redirect: '/settings/profile' },
            { path: 'profile', load: () => import('./pages/settings/settings-profile.js').then((m) => m.SettingsProfile) },
            { path: 'appearance', load: () => import('./pages/settings/settings-appearance.js').then((m) => m.SettingsAppearance) },
            {
              path: 'users',
              load: () => import('./pages/settings/settings-users.js').then((m) => m.SettingsUsers),
              canActivate: requireScope('users:read'),
            },
            {
              path: 'audit',
              load: () => import('./pages/settings/settings-audit.js').then((m) => m.SettingsAudit),
              canActivate: requireScope('audit:read'),
            },
          ],
        },

        /*
         * The micro-frontends, inside the shell so they get the sidebar and the
         * header like every other screen. Their paths, their guards and their
         * grants all come from app.manifest.json; this line is the whole of the
         * shell's knowledge of them.
         */
        ...remoteRoutes(),

        /*
         * Where every permission denial lands, from `requireScope` above and from
         * the mount guards the manifest's `requires` blocks become. Not guarded
         * itself beyond the session, and it says nothing about what was missing,
         * because a page that enumerated the entitlement someone lacks is a page that
         * tells them what to ask for.
         */
        { path: 'forbidden', load: () => import('./pages/forbidden-page.js').then((m) => m.ForbiddenPage) },

        { path: '*', component: NotFoundPage },
      ],
    },
  ];
}

/**
 * Let the customer form decide whether it may be left.
 *
 * The screen answers `true` when there is nothing unsaved, and otherwise a promise it
 * resolves when the user has answered the prompt.
 *
 * The `import` is inside the guard, because naming the class at the top of this module would
 * fetch the form's code during startup. By the time a level can be deactivated its module is
 * loaded. The real `instanceof` stops a renamed method from turning the guard into a yes.
 *
 * @type {import('@core/navigation/types.js').DeactivateGuard}
 */
async function confirmUnsavedCustomer({ element }) {
  if (element === null) return true;
  const { CustomerDetailPage } = await import('./pages/sales/customer-detail-page.js');
  return element instanceof CustomerDetailPage ? element.canLeave() : true;
}
