/**
 * Open data exports: the JSON catalog, the CSV table, and the RSS feed data.
 *
 * Every builder is pure and deterministic. The same records always produce the
 * same bytes: nothing here reads the clock or depends on the input order.
 *
 * This module must not import `astro:content`: the Astro endpoints and the
 * Node tests both load it.
 */
import type { Entidad, Incidente } from './schemas.ts';

export interface ExportOptions {
  /** Origin of the published site: `site` in astro.config.mjs. */
  site: string | URL | undefined;
}

/** Collection entries as `loadValidatedCatalog()` returns them: `entidad_id` is a reference, not a slug. */
interface CatalogEntries {
  entidades: readonly { data: Entidad }[];
  incidentes: readonly { data: Omit<Incidente, 'entidad_id'> & { entidad_id: { id: string } } }[];
}

/** Flattens validated collection entries into the plain records that the builders take. */
export function plainRecords(catalog: CatalogEntries): { entidades: Entidad[]; incidentes: Incidente[] } {
  return {
    entidades: catalog.entidades.map((entry) => entry.data),
    incidentes: catalog.incidentes.map((entry) => ({ ...entry.data, entidad_id: entry.data.entidad_id.id })),
  };
}

interface ResolvedIncident {
  incidente: Incidente;
  entidad: Entidad;
  /** Canonical page of the incident. */
  url: string;
}

function siteOrigin(site: ExportOptions['site']): string {
  if (!site) throw new Error('The open data exports need absolute URLs: set "site" in astro.config.mjs');
  return String(site).replace(/\/+$/, '');
}

/** Newest publication first. ISO dates compare as strings; the id breaks ties so the order never depends on the input. */
function byNewest(a: Incidente, b: Incidente): number {
  if (a.fecha_publicacion !== b.fecha_publicacion) return a.fecha_publicacion < b.fecha_publicacion ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Sorts a copy of the incidents and attaches the entity and the canonical URL of each one. */
function resolveIncidents(
  entidades: readonly Entidad[],
  incidentes: readonly Incidente[],
  options: ExportOptions,
): ResolvedIncident[] {
  const origin = siteOrigin(options.site);
  const entidadesById = new Map(entidades.map((entidad) => [entidad.id, entidad]));
  return incidentes.toSorted(byNewest).map((incidente) => {
    const entidad = entidadesById.get(incidente.entidad_id);
    if (!entidad) {
      throw new Error(`Incident "${incidente.id}" references the unknown entity "${incidente.entidad_id}"`);
    }
    return { incidente, entidad, url: `${origin}/incidente/${incidente.id}/` };
  });
}

/** The latest editorial review in the catalog, or null when it has no incidents. Never the build time. */
export function latestRevision(incidentes: readonly Incidente[]): string | null {
  return incidentes.reduce<string | null>(
    (latest, { fecha_revision }) => (latest === null || fecha_revision > latest ? fecha_revision : latest),
    null,
  );
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

export type ExportedIncident = Omit<Incidente, 'entidad_id'> & { url: string; entidad: Entidad };

export interface JsonExport {
  esquema: 'esclusas/incidentes@1';
  licencia: 'CC-BY-4.0';
  atribucion: string;
  /** Latest `fecha_revision` in the catalog, or null when it has no incidents. */
  actualizado: string | null;
  total: number;
  incidentes: ExportedIncident[];
}

/** The complete catalog: every field of every incident, with `entidad_id` replaced by the entity record. */
export function buildJsonExport(
  entidades: readonly Entidad[],
  incidentes: readonly Incidente[],
  options: ExportOptions,
): JsonExport {
  return {
    esquema: 'esclusas/incidentes@1',
    licencia: 'CC-BY-4.0',
    atribucion: 'Esclusas (https://esclusas.org)',
    actualizado: latestRevision(incidentes),
    total: incidentes.length,
    incidentes: resolveIncidents(entidades, incidentes, options).map(({ incidente, entidad, url }) => {
      const { id, entidad_id: _entidadId, ...fields } = incidente;
      return { id, url, entidad, ...fields };
    }),
  };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

type CsvValue = string | number | undefined;

// Each getter sits next to its column name, so the header and the cells cannot
// drift apart. Long prose (hechos, respuesta_entidad, recomendaciones,
// datos_expuestos_detalle) stays in the JSON export.
const CSV_COLUMNS: readonly (readonly [name: string, value: (row: ResolvedIncident) => CsvValue])[] = [
  ['id', ({ incidente }) => incidente.id],
  ['url', ({ url }) => url],
  ['entidad_id', ({ entidad }) => entidad.id],
  ['entidad_nombre', ({ entidad }) => entidad.nombre],
  ['entidad_siglas', ({ entidad }) => entidad.siglas],
  ['entidad_tipo', ({ entidad }) => entidad.tipo],
  ['entidad_sector', ({ entidad }) => entidad.sector],
  ['estado', ({ incidente }) => incidente.estado],
  ['tipo_incidente', ({ incidente }) => incidente.tipo_incidente],
  ['fecha_publicacion', ({ incidente }) => incidente.fecha_publicacion],
  ['fecha_incidente', ({ incidente }) => incidente.fecha_incidente],
  ['riesgo', ({ incidente }) => incidente.riesgo],
  ['personas_afectadas', ({ incidente }) => incidente.personas_afectadas],
  ['titulo', ({ incidente }) => incidente.titulo],
  ['resumen', ({ incidente }) => incidente.resumen],
  ['datos_expuestos', ({ incidente }) => incidente.datos_expuestos.join('|')],
  ['alcance_panama', ({ incidente }) => incidente.alcance_panama],
  ['fuentes_total', ({ incidente }) => incidente.fuentes.length],
  ['fuente_principal_url', ({ incidente }) => incidente.fuentes[0]?.url],
  ['fecha_revision', ({ incidente }) => incidente.fecha_revision],
  ['correcciones_total', ({ incidente }) => incidente.correcciones?.length ?? 0],
  // Added after the first release: new columns go last, so that readers by position keep working.
  ['entidad_grupo_sector', ({ entidad }) => entidad.grupo_sector],
  ['eventos_total', ({ incidente }) => incidente.eventos?.length ?? 0],
  ['seguimiento_investigacion', ({ incidente }) => incidente.seguimiento?.investigacion],
  ['seguimiento_sancion', ({ incidente }) => incidente.seguimiento?.sancion],
  ['seguimiento_aviso_afectados', ({ incidente }) => incidente.seguimiento?.aviso_afectados],
  ['seguimiento_ultima_novedad', ({ incidente }) => incidente.seguimiento?.ultima_novedad],
];

// Spreadsheets need the byte order mark to read the file as UTF-8.
const UTF8_BOM = '\uFEFF';
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/**
 * One RFC 4180 cell. Text is always quoted, with inner quotes doubled, and gets
 * a leading apostrophe when it would start a spreadsheet formula (OWASP CSV
 * injection). Numbers are written bare, so spreadsheets read them as numbers.
 */
function csvCell(value: CsvValue): string {
  if (value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = FORMULA_TRIGGER.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

/** One row per incident for spreadsheets: UTF-8 with a byte order mark and CRLF line ends. */
export function buildCsvExport(
  entidades: readonly Entidad[],
  incidentes: readonly Incidente[],
  options: ExportOptions,
): string {
  const header = CSV_COLUMNS.map(([name]) => name).join(',');
  const rows = resolveIncidents(entidades, incidentes, options).map((row) =>
    CSV_COLUMNS.map(([, value]) => csvCell(value(row))).join(','),
  );
  return UTF8_BOM + [header, ...rows].map((line) => `${line}\r\n`).join('');
}

// ---------------------------------------------------------------------------
// RSS
// ---------------------------------------------------------------------------

/** The feed keeps this many incidents, newest first. */
export const RSS_ITEM_LIMIT = 30;

const ESTADO_LABELS: Record<Incidente['estado'], string> = {
  confirmado: 'confirmado',
  reportado_sin_confirmar: 'reportado sin confirmar',
  desmentido: 'desmentido',
};

const RIESGO_LABELS: Record<Incidente['riesgo'], string> = {
  critico: 'crítico',
  alto: 'alto',
  medio: 'medio',
  bajo: 'bajo',
};

/** Noon in Panama (UTC-5 all year), so the UTC date falls on the same calendar day. */
const panamaNoon = (isoDate: string) => new Date(`${isoDate}T12:00:00-05:00`);

/** Feed readers render <description> as HTML, so plain text is escaped before the XML layer escapes it again. */
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Options for `rss()` from `@astrojs/rss`, which escapes every text value as XML. */
export interface RssData {
  title: string;
  description: string;
  site: string;
  items: { title: string; link: string; pubDate: Date; description: string }[];
  /** Raw XML appended to the channel. */
  customData: string;
}

/** The newest incidents as feed items. `@astrojs/rss` adds a permalink `<guid>` for each `link`. */
export function buildRssData(
  entidades: readonly Entidad[],
  incidentes: readonly Incidente[],
  options: ExportOptions,
): RssData {
  const latest = latestRevision(incidentes);
  // toUTCString() gives "Wed, 20 May 2026 17:00:00 GMT": its date part is also the date in Panama.
  const lastBuildDate =
    latest === null
      ? ''
      : `<lastBuildDate>${panamaNoon(latest).toUTCString().slice(0, 16)} 12:00:00 -0500</lastBuildDate>`;

  return {
    title: 'Esclusas: filtraciones de datos en Panamá',
    description:
      'Incidentes de seguridad y filtraciones de datos documentados por Esclusas, registro cívico independiente de Panamá.',
    site: siteOrigin(options.site),
    items: resolveIncidents(entidades, incidentes, options)
      .slice(0, RSS_ITEM_LIMIT)
      .map(({ incidente, entidad, url }) => ({
        title: `${entidad.siglas || entidad.nombre}: ${incidente.titulo}`,
        link: url,
        pubDate: panamaNoon(incidente.fecha_publicacion),
        description: escapeHtml(
          `Estado: ${ESTADO_LABELS[incidente.estado]}. Riesgo: ${RIESGO_LABELS[incidente.riesgo]}. ${incidente.resumen}`,
        ),
      })),
    customData: `<language>es-PA</language>${lastBuildDate}`,
  };
}

/** The updates feed keeps this many entries, newest first. */
export const UPDATES_RSS_ITEM_LIMIT = 50;

/**
 * Fragment identifiers for dated entries of a record: "evento-2026-04-18", then
 * "evento-2026-04-18-2" for a second one on the same day. They depend on the date
 * and not on the position, so adding an entry on another day never changes a published link.
 */
export function datedAnchors(prefix: 'evento' | 'correccion', entries: readonly { fecha: string }[]): string[] {
  const seen = new Map<string, number>();
  return entries.map(({ fecha }) => {
    const count = (seen.get(fecha) ?? 0) + 1;
    seen.set(fecha, count);
    return count === 1 ? `${prefix}-${fecha}` : `${prefix}-${fecha}-${count}`;
  });
}

/** Developments and corrections of the records already published: what `buildRssData` does not announce. */
export function buildUpdatesRssData(
  entidades: readonly Entidad[],
  incidentes: readonly Incidente[],
  options: ExportOptions,
): RssData {
  const { site, customData } = buildRssData(entidades, incidentes, options);
  const updates = resolveIncidents(entidades, incidentes, options).flatMap(({ incidente, entidad, url }) => {
    const name = entidad.siglas || entidad.nombre;
    const entriesOf = (
      kind: 'evento' | 'correccion',
      label: string,
      entries: readonly { fecha: string; descripcion: string }[],
    ) => {
      const anchors = datedAnchors(kind, entries);
      return entries.map(({ fecha, descripcion }, index) => ({
        fecha,
        item: {
          title: `${label} en ${name}: ${incidente.titulo}`,
          link: `${url}#${anchors[index]}`,
          pubDate: panamaNoon(fecha),
          description: escapeHtml(descripcion),
        },
      }));
    };
    return [
      ...entriesOf('evento', 'Novedad', incidente.eventos ?? []),
      ...entriesOf('correccion', 'Corrección', incidente.correcciones ?? []),
    ];
  });

  return {
    title: 'Esclusas: novedades y correcciones',
    description: 'Novedades de los casos y correcciones de las fichas publicadas por Esclusas.',
    site,
    items: updates
      .toSorted((a, b) => (a.fecha !== b.fecha ? (a.fecha < b.fecha ? 1 : -1) : a.item.link < b.item.link ? -1 : 1))
      .slice(0, UPDATES_RSS_ITEM_LIMIT)
      .map(({ item }) => item),
    customData,
  };
}
