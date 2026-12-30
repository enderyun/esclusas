/**
 * Per-record data contract for the `entidades` and `incidentes` collections.
 *
 * This module must not import `astro:content`: both the Astro build
 * (`src/content.config.ts`) and the standalone validator
 * (`scripts/validate.ts`, run directly by Node) load it.
 */
import { z } from 'astro/zod';
import { findBlockedDomain } from './blocked-domains.ts';

export const ENTITY_TYPES = ['publica', 'privada_panama', 'multinacional'] as const;
export const INCIDENT_STATUSES = ['confirmado', 'reportado_sin_confirmar', 'desmentido'] as const;
export const INCIDENT_TYPES = [
  'filtracion',
  'ransomware',
  'acceso_no_autorizado',
  'exposicion_configuracion',
  'otro',
] as const;
export const RISK_LEVELS = ['critico', 'alto', 'medio', 'bajo'] as const;
export const EXPOSED_DATA_CATEGORIES = [
  'cedula',
  'salud',
  'financieros',
  'credenciales',
  'biometricos',
  'contacto',
  'otros',
  // The sources do not say whether personal data was affected, or which: always alone.
  'por_confirmar',
] as const;
/** Broad sectors that group the free-text `sector` of the entities for the pages under /sectores/. */
export const SECTOR_GROUPS = [
  'gobierno',
  'salud',
  'educacion',
  'comercio',
  'servicios_juridicos',
  'tecnologia',
  'turismo',
  'transporte',
  'otros',
] as const;
/** Investigation of the incident by a public authority, as of the latest known development. */
export const INVESTIGATION_STATUSES = ['abierta', 'con_decision', 'sin_constancia'] as const;
export const SANCTION_STATUSES = ['impuesta', 'acuerdo', 'sin_constancia'] as const;
/** Whether the entity warned the people affected. */
export const NOTICE_STATUSES = ['realizado', 'sin_constancia'] as const;
export const SOURCE_TYPES = ['oficial', 'prensa', 'resolucion', 'investigacion'] as const;

/** Hosts accepted in `url_archivo`. Subdomains are not accepted. */
export const ARCHIVE_HOSTS: readonly string[] = [
  'web.archive.org',
  'archive.ph',
  'archive.today',
  'archive.is',
  'perma.cc',
  'ghostarchive.org',
];

// Control characters except "\n", plus zero-width, grapheme joiner, and bidirectional format characters.
const FORBIDDEN_TEXT_CHARS =
  // eslint-disable-next-line no-misleading-character-class, no-control-regex -- each forbidden character is matched on its own
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
export const FORBIDDEN_URL_CHARS =
  // eslint-disable-next-line no-misleading-character-class, no-control-regex -- each forbidden character is matched on its own
  /[\s\u0000-\u001F\u007F-\u009F\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const FORMULA_TRIGGER = /^[=+\-@]/;
// A dotted name whose last label starts with a letter: excludes IPv4, IPv6,
// single-label hosts, and names with a trailing dot.
const PUBLIC_HOSTNAME = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;
// An immutable Wayback snapshot: 14-digit timestamp, no modifier such as "id_".
const WAYBACK_SNAPSHOT = /^https:\/\/web\.archive\.org\/web\/(\d{14})\/(https?:\/\/.+)$/;
const EMBEDDED_URL = /https?:\/\/[^\s/?#]+/gi;

/** Trimmed, non-empty, NFC text without control, zero-width, or bidirectional characters. */
const text = () =>
  z
    .string()
    .trim()
    .min(1, 'Expected non-empty text')
    .refine((value) => value === value.normalize('NFC'), 'Expected NFC-normalized text')
    .refine(
      (value) => !FORBIDDEN_TEXT_CHARS.test(value),
      'Unexpected control, zero-width, or bidirectional character',
    );

/** Text that fills a single spreadsheet cell in the CSV export: it must not start a formula. */
const shortText = () =>
  text().refine((value) => !FORMULA_TRIGGER.test(value), 'Must not start with "=", "+", "-", or "@"');

const isoDate = z.iso.date('Expected a valid YYYY-MM-DD calendar date');

const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Expected a lowercase slug with single hyphens');

/** Returns the reason `value` is not an acceptable public URL, or undefined when it is. */
export function publicUrlProblem(value: string, protocols: readonly string[]): string | undefined {
  if (FORBIDDEN_URL_CHARS.test(value)) {
    return 'URL must not contain whitespace, control, or bidirectional characters';
  }
  if (!URL.canParse(value)) return 'Expected a valid URL';
  const url = new URL(value);
  if (!protocols.includes(url.protocol)) {
    return `URL protocol must be ${protocols.map((protocol) => protocol.slice(0, -1)).join(' or ')}`;
  }
  if (url.username !== '' || url.password !== '') return 'URL must not contain credentials';
  if (url.port !== '') return 'URL must not specify a port';
  const host = url.hostname;
  if (!PUBLIC_HOSTNAME.test(host) || host === 'localhost' || host.endsWith('.localhost')) {
    return 'URL host must be a public domain name, not an IP address, localhost, or a single label';
  }
  if (url.href !== value) return `URL must be written in canonical form: ${url.href}`;
  const blocked = findBlockedDomain(host);
  if (blocked) return `URL host "${host}" is on the blocked domain list (${blocked})`;
  return undefined;
}

function safePercentDecode(input: string): string {
  let current = input;
  for (let pass = 0; pass < 2; pass++) {
    const next = current.replace(/%[0-9a-fA-F]{2}/g, (match) => {
      try {
        return decodeURIComponent(match);
      } catch {
        return match;
      }
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

function validWaybackTimestamp(digits: string): boolean {
  const datePart = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  if (!isoDate.safeParse(datePart).success) return false;
  const hour = Number(digits.slice(8, 10));
  const minute = Number(digits.slice(10, 12));
  const second = Number(digits.slice(12, 14));
  return hour <= 23 && minute <= 59 && second <= 59;
}

function hostFromEmbeddedUrl(embedded: string): string | undefined {
  if (URL.canParse(embedded)) return new URL(embedded).hostname;
  const afterScheme = embedded.replace(/^https?:\/\//i, '');
  const withoutCreds = afterScheme.includes('@') ? afterScheme.slice(afterScheme.lastIndexOf('@') + 1) : afterScheme;
  const host = withoutCreds.split(':')[0];
  return host || undefined;
}

/** Returns the reason `value` is not an acceptable archive snapshot URL, or undefined when it is. */
function archiveUrlProblem(value: string): string | undefined {
  const problem = publicUrlProblem(value, ['https:']);
  if (problem) return problem;
  const url = new URL(value);
  if (!ARCHIVE_HOSTS.includes(url.hostname)) {
    return `Archive host must be one of: ${ARCHIVE_HOSTS.join(', ')}`;
  }
  if (url.pathname === '/') {
    return 'Archive URL must point to a specific snapshot, not the archive homepage';
  }
  if (url.hostname === 'web.archive.org') {
    const snapshot = WAYBACK_SNAPSHOT.exec(value);
    if (!snapshot) {
      return 'Expected an immutable Wayback snapshot: https://web.archive.org/web/<14-digit timestamp>/<original URL>';
    }
    const [, timestamp = '', archived = ''] = snapshot;
    if (!validWaybackTimestamp(timestamp)) {
      return 'Wayback snapshot timestamp is not a valid calendar date and time';
    }
    if (!URL.canParse(archived)) {
      return 'Wayback snapshot contains an invalid archived URL';
    }
    const archivedUrl = new URL(archived);
    if (archivedUrl.protocol !== 'http:' && archivedUrl.protocol !== 'https:') {
      return 'Wayback archived URL protocol must be http or https';
    }
    if (archivedUrl.username !== '' || archivedUrl.password !== '') {
      return 'Wayback archived URL must not contain credentials';
    }
    if (archivedUrl.port !== '') {
      return 'Wayback archived URL must not specify a port';
    }
    if (!PUBLIC_HOSTNAME.test(archivedUrl.hostname) || archivedUrl.hostname === 'localhost' || archivedUrl.hostname.endsWith('.localhost')) {
      return 'Wayback archived URL host must be a public domain name';
    }
    const blockedTarget = findBlockedDomain(archivedUrl.hostname);
    if (blockedTarget) {
      return `Archived URL "${archived}" is on the blocked domain list (${blockedTarget})`;
    }
  }
  // A snapshot of a leak forum is still a link to the leak, including uppercase or percent-encoded forms.
  const tail = value.slice(url.origin.length);
  for (const candidate of new Set([tail, safePercentDecode(tail)])) {
    for (const [embedded] of candidate.matchAll(EMBEDDED_URL)) {
      const host = hostFromEmbeddedUrl(embedded);
      const blocked = host ? findBlockedDomain(host) : undefined;
      if (blocked) return `Archived URL "${embedded}" is on the blocked domain list (${blocked})`;
    }
  }
  return undefined;
}

const urlSchema = (problemOf: (value: string) => string | undefined) =>
  z.string().superRefine((value, ctx) => {
    const problem = problemOf(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const fuenteSchema = z
  .strictObject({
    titulo: shortText(),
    url: urlSchema((value) => publicUrlProblem(value, ['http:', 'https:'])),
    url_archivo: urlSchema(archiveUrlProblem).optional(),
    medio: shortText(),
    fecha: isoDate,
    tipo: z.enum(SOURCE_TYPES),
  })
  .superRefine((fuente, ctx) => {
    const snapshot = fuente.url_archivo ? WAYBACK_SNAPSHOT.exec(fuente.url_archivo) : null;
    const archived = snapshot?.[2];
    if (!archived || !URL.canParse(archived) || !URL.canParse(fuente.url)) return;
    const archivedHost = new URL(archived).hostname;
    const sourceHost = new URL(fuente.url).hostname;
    if (archivedHost !== sourceHost) {
      ctx.addIssue({
        code: 'custom',
        path: ['url_archivo'],
        message: `Wayback snapshot host "${archivedHost}" does not match the url host "${sourceHost}"`,
      });
    }
  });

export const correccionSchema = z.strictObject({
  fecha: isoDate,
  descripcion: text(),
});

/** A dated development of the case. `fuente` repeats the url of one of the `fuentes` of the incident. */
export const eventoSchema = z.strictObject({
  fecha: isoDate,
  descripcion: text(),
  fuente: z.string(),
});

/** What is known to have happened after the incident. "sin_constancia" means that no reviewed source says so. */
export const seguimientoSchema = z.strictObject({
  investigacion: z.enum(INVESTIGATION_STATUSES),
  sancion: z.enum(SANCTION_STATUSES),
  aviso_afectados: z.enum(NOTICE_STATUSES),
  ultima_novedad: isoDate,
  nota: text().optional(),
});

export const entidadSchema = z.strictObject({
  id: slug,
  nombre: shortText(),
  siglas: shortText().optional(),
  nombres_anteriores: z.array(text()).optional(),
  tipo: z.enum(ENTITY_TYPES),
  sector: shortText(),
  grupo_sector: z.enum(SECTOR_GROUPS).optional(),
});

export const incidenteSchema = z.strictObject({
  // The slug is permanent, so only its YYYY-MM- prefix is checked, not its
  // agreement with fecha_publicacion (which may be corrected later).
  id: slug.regex(/^\d{4}-(?:0[1-9]|1[0-2])-/, 'Expected the id to start with YYYY-MM-'),
  entidad_id: slug,
  estado: z.enum(INCIDENT_STATUSES),
  tipo_incidente: z.enum(INCIDENT_TYPES),
  fecha_publicacion: isoDate,
  fecha_incidente: isoDate.optional(),
  riesgo: z.enum(RISK_LEVELS),
  personas_afectadas: z.union([text(), z.number().int().nonnegative()]).optional(),
  titulo: shortText(),
  resumen: text(),
  hechos: text(),
  datos_expuestos: z
    .array(z.enum(EXPOSED_DATA_CATEGORIES))
    .min(1)
    .refine(
      (categories) => categories.length === 1 || !categories.includes('por_confirmar'),
      '"por_confirmar" cannot be combined with other categories',
    ),
  datos_expuestos_detalle: text().optional(),
  alcance_panama: text().optional(),
  respuesta_entidad: text(),
  recomendaciones: text(),
  fuentes: z.array(fuenteSchema).min(1),
  eventos: z.array(eventoSchema).min(1).optional(),
  seguimiento: seguimientoSchema.optional(),
  fecha_revision: isoDate,
  correcciones: z.array(correccionSchema).optional(),
});

export type Entidad = z.infer<typeof entidadSchema>;
export type Incidente = z.infer<typeof incidenteSchema>;
export type Seguimiento = z.infer<typeof seguimientoSchema>;
export type SectorGroup = (typeof SECTOR_GROUPS)[number];

/** An entity without `grupo_sector` belongs to "otros", so that no entity is left out. */
export const sectorGroupOf = (entidad: Pick<Entidad, 'grupo_sector'>): SectorGroup => entidad.grupo_sector ?? 'otros';
