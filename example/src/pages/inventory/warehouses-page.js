import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { num, t } from '@core/localization/i18n.js';

import { AppCard } from '../../ui/app-card.js';
import { AppBadge } from '../../ui/app-badge.js';

/** @import { Warehouse } from '../../services/inventory-service.js' */

/**
 * Show the six warehouses as cards. A native `<meter>` reports each warehouse's
 * utilisation to visual and assistive readers.
 *
 * The route resolves `rows` before the page mounts, so the page has no loading or
 * failed state. A failed fetch fails the navigation, and the shell reports it.
 */
export class WarehousesPage extends SignalElement {
  static properties = {
    rows: { attribute: false },
  };

  /** @type {readonly Warehouse[]} */
  #rows = [];

  set rows(value) {
    this.#rows = value;
    this.requestUpdate();
  }

  get rows() {
    return this.#rows;
  }

  /** @param {Warehouse} warehouse */
  utilisation(warehouse) {
    return warehouse.capacity === 0 ? 0 : Math.min(1, warehouse.units / warehouse.capacity);
  }

  /** @param {Warehouse} warehouse */
  capacityLabel(warehouse) {
    return t('warehouses.capacityLabel', {
      units: num(warehouse.units),
      capacity: num(warehouse.capacity),
    });
  }

  /** @param {Warehouse} warehouse */
  skusLabel(warehouse) {
    return t('warehouses.skus', { count: warehouse.skus });
  }

  /** @param {Warehouse} warehouse */
  alertsLabel(warehouse) {
    return t('warehouses.alerts', { count: warehouse.alerts });
  }

  /** @param {Warehouse} warehouse */
  alertTone(warehouse) {
    return warehouse.alerts === 0 ? 'good' : warehouse.alerts > 8 ? 'bad' : 'warn';
  }
}

await defineComponent({
  tag: 'warehouses-page',
  element: WarehousesPage,
  module: import.meta.url,
  uses: [AppCard, AppBadge],
});
