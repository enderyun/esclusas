import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://esclusas.org',
  output: 'static',
  trailingSlash: 'always',
  prerenderConflictBehavior: 'error',
  session: false,
  markdown: {
    syntaxHighlight: false,
  },
  // The CSP is an HTTP header (public/_headers) with style-src 'self' and no
  // data: sources, so every stylesheet and asset must be an external file.
  build: {
    inlineStylesheets: 'never',
  },
  vite: {
    build: {
      assetsInlineLimit: 0,
    },
  },
  integrations: [
    sitemap({
      filter: (page) => !['/404', '/404/', '/404.html'].includes(new URL(page).pathname),
    }),
  ],
  adapter: cloudflare({
    imageService: 'passthrough',
  }),
});
