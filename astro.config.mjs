import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import sitemap from '@astrojs/sitemap';
import { readSitemapLastmodMap } from './src/lib/sitemap-lastmod.ts';

const SITE_URL = 'https://esclusas.org';
const VIRTUAL_LOGOS_ID = 'virtual:esclusas-logos';
const RESOLVED_VIRTUAL_LOGOS_ID = `\0${VIRTUAL_LOGOS_ID}`;
const LOGO_PRIORITY = ['avif', 'webp', 'svg', 'png'];
const PLACEHOLDER_LOGOS = new Set(['entidad-publica.svg', 'entidad-privada.svg', 'entidad-multinacional.svg']);

let sitemapLastmod;

/**
 * Resolves first-party entity logos from public/logos/<id>.{avif,webp,svg,png}
 * on the Node build host and exposes them as a virtual module, so prerendering
 * inside workerd never relies on host filesystem access.
 */
function esclusasEntityLogosPlugin() {
  let publicDir = join(process.cwd(), 'public');

  const readLogoMap = () => {
    const logosDir = join(publicDir, 'logos');
    if (!existsSync(logosDir)) return {};
    const files = new Set(readdirSync(logosDir));
    const ids = new Set();
    for (const file of files) {
      if (PLACEHOLDER_LOGOS.has(file)) continue;
      const dot = file.lastIndexOf('.');
      if (dot <= 0) continue;
      const ext = file.slice(dot + 1).toLowerCase();
      if (LOGO_PRIORITY.includes(ext)) ids.add(file.slice(0, dot));
    }
    const entries = [...ids].sort().flatMap((id) => {
      const ext = LOGO_PRIORITY.find((candidate) => files.has(`${id}.${candidate}`));
      return ext ? [[id, `/logos/${id}.${ext}`]] : [];
    });
    return Object.fromEntries(entries);
  };

  return {
    name: 'esclusas-entity-logos',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    resolveId(id) {
      if (id === VIRTUAL_LOGOS_ID) return RESOLVED_VIRTUAL_LOGOS_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_LOGOS_ID) return null;
      return `export const ENTITY_LOGO_MAP = Object.freeze(${JSON.stringify(readLogoMap())});\n`;
    },
  };
}

const VIRTUAL_OG_ID = 'virtual:esclusas-og';

/** Lists the social preview images in public/og/, read on the build host for the same reason as the logos. */
function esclusasOgImagesPlugin() {
  let publicDir = join(process.cwd(), 'public');

  return {
    name: 'esclusas-og-images',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    resolveId(id) {
      return id === VIRTUAL_OG_ID ? `\0${VIRTUAL_OG_ID}` : null;
    },
    load(id) {
      if (id !== `\0${VIRTUAL_OG_ID}`) return null;
      const dir = join(publicDir, 'og');
      const files = existsSync(dir)
        ? readdirSync(dir)
            .filter((file) => file.endsWith('.png'))
            .sort()
        : [];
      return `export const OG_IMAGE_FILES = Object.freeze(${JSON.stringify(files)});\n`;
    },
  };
}

export default defineConfig({
  site: SITE_URL,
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
    plugins: [esclusasEntityLogosPlugin(), esclusasOgImagesPlugin()],
    build: {
      assetsInlineLimit: 0,
    },
  },
  integrations: [
    sitemap({
      filter: (page) => !['/404', '/404/', '/404.html'].includes(new URL(page).pathname),
      serialize: (item) => {
        sitemapLastmod ??= readSitemapLastmodMap(process.cwd(), SITE_URL);
        const lastmod = sitemapLastmod.get(item.url);
        return lastmod ? { ...item, lastmod } : item;
      },
    }),
  ],
  adapter: cloudflare({
    imageService: 'passthrough',
  }),
});
