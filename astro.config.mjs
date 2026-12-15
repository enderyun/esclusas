import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: 'https://esclusas.org',
  output: 'static',
  session: false,
  markdown: {
    syntaxHighlight: false,
  },
  adapter: cloudflare({
    imageService: 'passthrough',
  }),
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        "img-src 'self'",
        "connect-src 'self'",
      ],
    },
  },
});
