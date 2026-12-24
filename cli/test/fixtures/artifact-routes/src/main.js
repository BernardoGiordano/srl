import { startApplication } from '@core/application/runtime.js';
import { configureTheme } from '@core/appearance/theme.js';
import { configurePreferences, createCookieStorage } from '@core/preferences/persistence.js';

await startApplication({
  configure: () => {
    configurePreferences({ storage: createCookieStorage() });
    configureTheme({ defaultTheme: 'system' });
  },
  root: { load: () => import('./app-root.js').then((m) => m.AppRoot) },
});
