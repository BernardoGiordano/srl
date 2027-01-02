import { SignalElement } from '@core/elements/signal-element.js';
import { defineComponent } from '@core/elements/component.js';
import { UiBreadcrumb } from '@components/shell/ui-breadcrumb.js';

export class BreadcrumbPage extends SignalElement {
  trail = [
    { label: 'Home', href: '/' },
    { label: 'Orders & returns' },
    { label: 'Orders', href: '/orders?state=open&page=2' },
    { label: 'N° 7', href: '/orders/7' },
  ];

  home = [{ label: 'Home', href: '/' }];
}

await defineComponent({
  tag: 'breadcrumb-page',
  element: BreadcrumbPage,
  module: import.meta.url,
  uses: [UiBreadcrumb],
});
