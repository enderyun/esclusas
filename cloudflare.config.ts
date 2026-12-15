import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'esclusas',
    compatibilityDate: '2026-12-15',
    assets: {
      htmlHandling: 'auto-trailing-slash',
      notFoundHandling: '404-page',
      runWorkerFirst: false,
    },
  },
});
