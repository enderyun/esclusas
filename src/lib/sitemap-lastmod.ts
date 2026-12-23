/**
 * Node-only catalog reader used by `astro.config.mjs` to feed `@astrojs/sitemap`
 * with catalog `fecha_revision` dates during static builds.
 *
 * Kept separate from `src/lib/seo.ts` so Astro pages prerendered inside workerd
 * never pull in `node:fs`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ENTITY_TYPES,
  EXPOSED_DATA_CATEGORIES,
  RISK_LEVELS,
  type Entidad,
  type Incidente,
} from './schemas.ts';
import { buildSitemapLastmodMap, type SitemapEntity, type SitemapIncident } from './seo.ts';
import { parseRecord } from './yaml-loader.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENTITY_TYPE_SET = new Set<string>(ENTITY_TYPES);
const RISK_LEVEL_SET = new Set<string>(RISK_LEVELS);
const EXPOSED_DATA_SET = new Set<string>(EXPOSED_DATA_CATEGORIES);

function readYamlRecords(dir: string): Record<string, unknown>[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
    .map((entry) => entry.name)
    .sort();

  const records: Record<string, unknown>[] = [];
  for (const file of entries) {
    const { data, errors } = parseRecord(readFileSync(join(dir, file), 'utf-8'));
    if (errors.length === 0 && data) records.push(data);
  }
  return records;
}

function asSitemapEntity(data: Record<string, unknown>): SitemapEntity | undefined {
  if (typeof data.id !== 'string' || typeof data.tipo !== 'string') return undefined;
  if (!ENTITY_TYPE_SET.has(data.tipo)) return undefined;
  return { id: data.id, tipo: data.tipo as Entidad['tipo'] };
}

function asSitemapIncident(data: Record<string, unknown>): SitemapIncident | undefined {
  if (
    typeof data.id !== 'string' ||
    typeof data.entidad_id !== 'string' ||
    typeof data.fecha_publicacion !== 'string' ||
    typeof data.fecha_revision !== 'string' ||
    typeof data.riesgo !== 'string' ||
    !Array.isArray(data.datos_expuestos)
  ) {
    return undefined;
  }
  if (!ISO_DATE.test(data.fecha_publicacion) || !ISO_DATE.test(data.fecha_revision)) return undefined;
  if (!RISK_LEVEL_SET.has(data.riesgo)) return undefined;
  const datos = data.datos_expuestos.filter(
    (item): item is Incidente['datos_expuestos'][number] => typeof item === 'string' && EXPOSED_DATA_SET.has(item),
  );
  if (datos.length === 0) return undefined;

  return {
    id: data.id,
    entidad_id: data.entidad_id,
    fecha_publicacion: data.fecha_publicacion,
    fecha_revision: data.fecha_revision,
    riesgo: data.riesgo as Incidente['riesgo'],
    datos_expuestos: datos,
  };
}

/**
 * Reads `src/content/{entidades,incidentes}/*.yaml` under `rootDir` and builds
 * the canonical URL -> `YYYY-MM-DD` `<lastmod>` map for `@astrojs/sitemap`.
 * Malformed records are skipped so Astro's catalog validator reports the real
 * schema error cleanly instead of failing inside config setup.
 */
export function readSitemapLastmodMap(rootDir: string, site: string | URL): Map<string, string> {
  const entidades = readYamlRecords(join(rootDir, 'src/content/entidades'))
    .map(asSitemapEntity)
    .filter((item): item is SitemapEntity => item !== undefined);
  const incidentes = readYamlRecords(join(rootDir, 'src/content/incidentes'))
    .map(asSitemapIncident)
    .filter((item): item is SitemapIncident => item !== undefined);

  return buildSitemapLastmodMap(entidades, incidentes, site);
}
