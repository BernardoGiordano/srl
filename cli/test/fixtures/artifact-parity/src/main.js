import { configureTheme } from '@core/appearance/theme.js';
import { startApplication } from '@core/application/runtime.js';

await startApplication({
  configure: () => configureTheme({ defaultTheme: 'system' }),
  root: { load: () => import('./app-root.js').then((m) => m.AppRoot) },
});
