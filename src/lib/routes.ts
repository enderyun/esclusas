/**
 * Addresses of every route of the site, as pure functions: pages and
 * components build their links here, so one address has one definition.
 *
 * HTML routes always end with a slash (`trailingSlash: 'always'` in
 * astro.config.mjs). That is also the address that the static assets are
 * served at without a redirect.
 *
 * This module must not import `astro:content`.
 */
import type { Entidad, Incidente } from './schemas.ts';

type EntityType = Entidad['tipo'];
type RiskLevel = Incidente['riesgo'];
type ExposedDataCategory = Incidente['datos_expuestos'][number];

/** Public source repository URL. */
export const REPO_URL = 'https://github.com/enderyun/esclusas';

/** Routes without parameters. */
export const ROUTES = {
  home: '/',
  incidents: '/incidentes/',
  entities: '/entidades/',
  declaration: '/declaracion/',
  criteria: '/criterios/',
  openData: '/datos/',
  jsonExport: '/datos/incidentes.json',
  csvExport: '/datos/incidentes.csv',
  rss: '/rss.xml',
} as const;

/** URL segments use hyphens: `privada_panama` becomes `privada-panama`. */
export const filterSlug = (value: string): string => value.replaceAll('_', '-');

export const incidentUrl = (id: string): string => `/incidente/${id}/`;
export const entityUrl = (id: string): string => `/entidad/${id}/`;

export const yearFilterUrl = (year: string): string => `/incidentes/anio/${year}/`;
export const riskFilterUrl = (risk: RiskLevel): string => `/incidentes/riesgo/${filterSlug(risk)}/`;
export const entityTypeFilterUrl = (type: EntityType): string => `/incidentes/tipo-entidad/${filterSlug(type)}/`;
export const exposedDataFilterUrl = (category: ExposedDataCategory): string =>
  `/incidentes/dato/${filterSlug(category)}/`;

/** The fields of an incident that decide which filter pages list it. */
export interface FilterableIncident {
  fecha_publicacion: string;
  riesgo: RiskLevel;
  datos_expuestos: readonly ExposedDataCategory[];
  entidad: { tipo: EntityType };
}

/** Year of publication, the value of the `anio` filter. */
export const publicationYear = (incident: Pick<FilterableIncident, 'fecha_publicacion'>): string =>
  incident.fecha_publicacion.slice(0, 4);

/**
 * Every filter page that lists `incident`. The filter pages and the counts of
 * the filter navigation both read this, so they cannot disagree.
 */
export function filterUrlsOf(incident: FilterableIncident): string[] {
  return [
    yearFilterUrl(publicationYear(incident)),
    riskFilterUrl(incident.riesgo),
    entityTypeFilterUrl(incident.entidad.tipo),
    ...incident.datos_expuestos.map(exposedDataFilterUrl),
  ];
}
