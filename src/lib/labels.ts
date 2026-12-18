/**
 * Spanish display text for the closed vocabularies of the data contract, and
 * for its dates, counts, lists, and entity monograms.
 *
 * Labels are written in lower case, as they read inside a sentence
 * ("riesgo crítico"); `capitalize` adapts them for a heading or a table cell.
 *
 * This module must not import `astro:content`.
 */
import type { Entidad, Incidente } from './schemas.ts';

export const ESTADO_LABELS: Record<Incidente['estado'], string> = {
  confirmado: 'confirmado',
  reportado_sin_confirmar: 'reportado sin confirmar',
  desmentido: 'desmentido',
};

export const RIESGO_LABELS: Record<Incidente['riesgo'], string> = {
  critico: 'crítico',
  alto: 'alto',
  medio: 'medio',
  bajo: 'bajo',
};

export const TIPO_INCIDENTE_LABELS: Record<Incidente['tipo_incidente'], string> = {
  filtracion: 'filtración de datos',
  ransomware: 'ransomware',
  acceso_no_autorizado: 'acceso no autorizado',
  exposicion_configuracion: 'exposición por error de configuración',
  otro: 'otro',
};

export const TIPO_ENTIDAD_LABELS: Record<Entidad['tipo'], string> = {
  publica: 'pública',
  privada_panama: 'privada en Panamá',
  multinacional: 'multinacional',
};

export const DATOS_EXPUESTOS_LABELS: Record<Incidente['datos_expuestos'][number], string> = {
  cedula: 'cédula',
  salud: 'datos de salud',
  financieros: 'datos financieros',
  credenciales: 'credenciales',
  biometricos: 'datos biométricos',
  contacto: 'datos de contacto',
  otros: 'otros datos',
};

export const TIPO_FUENTE_LABELS: Record<Incidente['fuentes'][number]['tipo'], string> = {
  oficial: 'fuente oficial',
  prensa: 'prensa',
  resolucion: 'resolución',
  investigacion: 'investigación',
};

export const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const LONG_DATE = new Intl.DateTimeFormat('es-PA', { dateStyle: 'long', timeZone: 'UTC' });

/** "2026-03-09" becomes "9 de marzo de 2026". The date is read as UTC, so no time zone can shift the day. */
export const formatDate = (isoDate: string): string => LONG_DATE.format(new Date(`${isoDate}T00:00:00Z`));

const SHORT_DATE = new Intl.DateTimeFormat('es-PA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "2024-06-12" becomes "12 jun 2024", the compact date of the entity directory. */
export const formatShortDate = (isoDate: string): string => SHORT_DATE.format(new Date(`${isoDate}T00:00:00Z`));

const DAY_MONTH = new Intl.DateTimeFormat('es-PA', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "2024-06-12" becomes "12 jun", used on the chronological axis where the year heads each group. */
export const formatDayMonth = (isoDate: string): string => DAY_MONTH.format(new Date(`${isoDate}T00:00:00Z`));

const CONJUNCTION = new Intl.ListFormat('es', { type: 'conjunction' });

/** ["cédula", "datos de contacto"] becomes "cédula y datos de contacto". */
export const formatList = (items: readonly string[]): string => CONJUNCTION.format(items);

/** 150000 becomes "150,000", as numbers are written in Panama. */
export const formatNumber = (value: number): string => value.toLocaleString('es-PA');

/** "1 incidente" or "2 incidentes". */
export const countLabel = (count: number, singular: string, plural: string): string =>
  `${formatNumber(count)} ${count === 1 ? singular : plural}`;

const MINOR_WORDS = new Set(['a', 'de', 'del', 'e', 'el', 'en', 'la', 'las', 'los', 'para', 'por', 'y']);

/**
 * Two letters that stand where a logo would: the start of the siglas, or the
 * initials of the first two meaningful words of the name. The site loads no
 * external image, so no entity has a logo.
 */
export function entityMonogram({ nombre, siglas }: Pick<Entidad, 'nombre' | 'siglas'>): string {
  const letters = siglas
    ? (siglas.match(/\p{L}/gu) ?? [])
    : (nombre.match(/\p{L}+/gu) ?? []).filter((word) => !MINOR_WORDS.has(word.toLowerCase())).map((word) => [...word][0]);
  return letters.slice(0, 2).join('').toUpperCase();
}
