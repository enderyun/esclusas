/**
 * SEO metadata constants, Schema.org JSON-LD builders, safe HTML-script
 * serialization, and pure sitemap `<lastmod>` computation from catalog review
 * dates.
 *
 * This module stays runtime-agnostic (no `node:fs`, no `astro:content`) so
 * both workerd prerendering and direct Node tests can load it.
 */
import type { ExportedIncident } from './export.ts';
import { entityUrl, filterUrlsOf, incidentUrl, ROUTES } from './routes.ts';
import type { Entidad, Incidente } from './schemas.ts';

export const SITE_NAME = 'Esclusas';
export const SITE_LANGUAGE = 'es-PA';
export const SITE_DESCRIPTION =
  'Registro cívico independiente de incidentes de seguridad y filtraciones de datos con fuentes públicas que afectan a personas en Panamá.';
export const DATASET_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';

export const DEFAULT_OG_IMAGE_PATH = '/og-image.png';
export const DEFAULT_OG_IMAGE_TYPE = 'image/png';
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_ALT = 'Esclusas: registro cívico independiente de filtraciones de datos en Panamá';

export interface BreadcrumbEntry {
  label: string;
  href?: string;
}

export type JsonLdObject = Record<string, unknown> & {
  '@context': 'https://schema.org';
  '@type': string;
};

const JSON_LD_ESCAPE: Record<string, string> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

function siteOrigin(site: string | URL | undefined): string {
  if (!site) throw new Error('SEO builders require an absolute site URL: set "site" in astro.config.mjs');
  return String(site).replace(/\/+$/, '');
}

function absoluteUrl(path: string, site: string | URL | undefined): string {
  return new URL(path, `${siteOrigin(site)}/`).href;
}

function normalizeSummary(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Serializes a JSON-LD object for safe embedding inside
 * `<script type="application/ld+json">`. Escapes `<`, `>`, `&`, and Unicode
 * line separators so untrusted or quoted text can never close the script tag
 * or trigger HTML parser edge cases, while remaining valid JSON.
 */
export function serializeJsonLd(data: JsonLdObject): string {
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (char) => JSON_LD_ESCAPE[char] ?? char);
}

function organizationId(site: string | URL | undefined): string {
  return `${siteOrigin(site)}/#organization`;
}

function publisherReference(site: string | URL | undefined): Record<string, unknown> {
  const origin = siteOrigin(site);
  return {
    '@type': 'Organization',
    '@id': `${origin}/#organization`,
    name: SITE_NAME,
    url: `${origin}/`,
    logo: {
      '@type': 'ImageObject',
      url: absoluteUrl(DEFAULT_OG_IMAGE_PATH, site),
      width: DEFAULT_OG_IMAGE_WIDTH,
      height: DEFAULT_OG_IMAGE_HEIGHT,
    },
  };
}

/** `Organization` and `WebSite` structured data for the home page. */
export function buildHomeJsonLd(site: string | URL | undefined): [JsonLdObject, JsonLdObject] {
  const origin = siteOrigin(site);
  const organization: JsonLdObject = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': organizationId(site),
    name: SITE_NAME,
    url: `${origin}/`,
    description: SITE_DESCRIPTION,
    logo: {
      '@type': 'ImageObject',
      url: absoluteUrl(DEFAULT_OG_IMAGE_PATH, site),
      width: DEFAULT_OG_IMAGE_WIDTH,
      height: DEFAULT_OG_IMAGE_HEIGHT,
    },
  };

  const website: JsonLdObject = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${origin}/#website`,
    name: SITE_NAME,
    url: `${origin}/`,
    description: SITE_DESCRIPTION,
    inLanguage: SITE_LANGUAGE,
    publisher: {
      '@id': organizationId(site),
    },
  };

  return [organization, website];
}

export interface DatasetJsonLdInput {
  site: string | URL | undefined;
  actualizado: string | null;
}

/** `Dataset` structured data for `/datos/`. */
export function buildDatasetJsonLd({ site, actualizado }: DatasetJsonLdInput): JsonLdObject {
  const dataset: JsonLdObject = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'Registro de filtraciones de datos en Panamá (Esclusas)',
    description:
      'Registro cívico independiente de incidentes de seguridad y filtraciones de datos con fuentes públicas que afectan a personas en Panamá, disponible en JSON, CSV y RSS.',
    url: absoluteUrl(ROUTES.openData, site),
    inLanguage: SITE_LANGUAGE,
    license: DATASET_LICENSE_URL,
    isAccessibleForFree: true,
    creator: publisherReference(site),
    publisher: publisherReference(site),
    spatialCoverage: {
      '@type': 'Country',
      name: 'Panamá',
    },
    ...(actualizado ? { dateModified: actualizado } : {}),
    distribution: [
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: absoluteUrl(ROUTES.jsonExport, site),
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'text/csv',
        contentUrl: absoluteUrl(ROUTES.csvExport, site),
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/rss+xml',
        contentUrl: absoluteUrl(ROUTES.rss, site),
      },
    ],
  };
  return dataset;
}

/** `Report` structured data for `/incidente/[id]/`. */
export function buildIncidentJsonLd(incidente: ExportedIncident, site: string | URL | undefined): JsonLdObject {
  const canonical = absoluteUrl(incidentUrl(incidente.id), site);
  const about: Record<string, unknown> = {
    '@type': 'Organization',
    name: incidente.entidad.nombre,
    ...(incidente.entidad.siglas ? { alternateName: incidente.entidad.siglas } : {}),
    url: absoluteUrl(entityUrl(incidente.entidad.id), site),
  };

  return {
    '@context': 'https://schema.org',
    '@type': 'Report',
    headline: incidente.titulo,
    description: normalizeSummary(incidente.resumen),
    url: canonical,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonical,
    },
    inLanguage: SITE_LANGUAGE,
    datePublished: incidente.fecha_publicacion,
    dateModified: incidente.fecha_revision,
    author: publisherReference(site),
    publisher: publisherReference(site),
    image: absoluteUrl(DEFAULT_OG_IMAGE_PATH, site),
    about,
    citation: incidente.fuentes.map((fuente) => fuente.url),
    isAccessibleForFree: true,
    license: DATASET_LICENSE_URL,
  };
}

/** `BreadcrumbList` structured data for pages that render `<Breadcrumb />`. */
export function buildBreadcrumbJsonLd(
  items: readonly BreadcrumbEntry[],
  site: string | URL | undefined,
  currentPathname: string,
): JsonLdObject {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.label,
      item: absoluteUrl(item.href ?? currentPathname, site),
    })),
  };
}

export type SitemapEntity = Pick<Entidad, 'id' | 'tipo'>;
export type SitemapIncident = Pick<
  Incidente,
  'id' | 'entidad_id' | 'fecha_publicacion' | 'riesgo' | 'datos_expuestos' | 'fecha_revision'
>;

const CATALOG_INDEX_ROUTES: readonly string[] = [
  ROUTES.home,
  ROUTES.incidents,
  ROUTES.entities,
  ROUTES.openData,
];

function recordLaterDate(map: Map<string, string>, url: string, date: string): void {
  const existing = map.get(url);
  if (existing === undefined || date > existing) {
    map.set(url, date);
  }
}

/**
 * Computes deterministic `YYYY-MM-DD` sitemap `<lastmod>` dates per canonical
 * URL from catalog `fecha_revision` values.
 *
 * - Incident pages use their own `fecha_revision`.
 * - Entity and filter pages use the latest `fecha_revision` among matching incidents.
 * - Catalog listing pages (`/`, `/incidentes/`, `/entidades/`, `/datos/`) use
 *   the latest `fecha_revision` across the catalog.
 * - Static editorial pages (`/criterios/`, `/declaracion/`) and entities with
 *   no incidents are omitted so no artificial build timestamp is fabricated.
 */
export function buildSitemapLastmodMap(
  entidades: readonly SitemapEntity[],
  incidentes: readonly SitemapIncident[],
  site: string | URL | undefined,
): Map<string, string> {
  const lastmodByUrl = new Map<string, string>();
  if (incidentes.length === 0) return lastmodByUrl;

  const entidadesById = new Map(entidades.map((entidad) => [entidad.id, entidad]));
  let latestCatalogRevision: string | undefined;

  for (const incidente of incidentes) {
    const rev = incidente.fecha_revision;
    if (latestCatalogRevision === undefined || rev > latestCatalogRevision) {
      latestCatalogRevision = rev;
    }

    recordLaterDate(lastmodByUrl, absoluteUrl(incidentUrl(incidente.id), site), rev);
    recordLaterDate(lastmodByUrl, absoluteUrl(entityUrl(incidente.entidad_id), site), rev);

    const entidad = entidadesById.get(incidente.entidad_id);
    if (!entidad) continue;
    const filterUrls = filterUrlsOf({
      fecha_publicacion: incidente.fecha_publicacion,
      riesgo: incidente.riesgo,
      datos_expuestos: incidente.datos_expuestos,
      entidad: { tipo: entidad.tipo },
    });
    for (const filterPath of filterUrls) {
      recordLaterDate(lastmodByUrl, absoluteUrl(filterPath, site), rev);
    }
  }

  if (latestCatalogRevision) {
    for (const route of CATALOG_INDEX_ROUTES) {
      recordLaterDate(lastmodByUrl, absoluteUrl(route, site), latestCatalogRevision);
    }
  }

  return lastmodByUrl;
}
