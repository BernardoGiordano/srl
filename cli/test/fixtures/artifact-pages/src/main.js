import { startApplication } from '@core/application/runtime.js';
import { provide } from '@core/foundation/inject.js';

import { API, Api } from './api.js';

await startApplication({
  providers: () => {
    provide(API, () => new Api());
  },
  root: { load: () => import('./app-root.js').then((m) => m.AppRoot) },
});
