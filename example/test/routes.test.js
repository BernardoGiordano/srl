import { provide, resetInjector } from '@core/foundation/inject.js';
import { assert } from '@srljs/core/testing/harness.js';

import { warehouseRows } from '../src/routes.js';
import { INVENTORY_SERVICE } from '../src/services/inventory-service.js';

/** @import { RouteDef } from '@core/navigation/types.js' */
/** @import { InventoryService, Warehouse } from '../src/services/inventory-service.js' */

/**
 * Route data is a function of the URL. These tests run a route's resolver the way the
 * router does, with no router attached and no page mounted. ADR-0145.
 */
describe('route data', () => {
  afterEach(() => {
    resetInjector();
  });

  it('resolves the warehouse rows without mounting the page', async () => {
    /** @type {Warehouse[]} */
    const rows = [
      { id: 'WH-1', name: 'North', city: 'Turin', country: 'IT', capacity: 100, skus: 3, units: 40, alerts: 0 },
    ];
    /** @type {Array<AbortSignal | undefined>} */
    const signals = [];
    provide(INVENTORY_SERVICE, () =>
      /** @type {InventoryService} */ (
        /** @type {unknown} */ ({
          /** @param {AbortSignal} [signal] */
          warehouses: (signal) => {
            signals.push(signal);
            return Promise.resolve({ rows });
          },
        })
      ),
    );
    const controller = new AbortController();
    /** @type {RouteDef} */
    const route = { path: 'warehouses' };

    const resolved = await warehouseRows({ route, params: {}, signal: controller.signal });

    assert.equal(resolved, rows);
    assert.equal(signals[0], controller.signal, 'the navigation\'s abort reaches the request');
  });
});
