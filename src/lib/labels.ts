/**
 * Spanish display text for the closed vocabularies of the data contract, and
 * for its dates and counts.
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
  exposicion_configuracion: 'exposición por mala configuración',
  otro: 'otro',
};

export const TIPO_ENTIDAD_LABELS: Record<Entidad['tipo'], string> = {
  publica: 'pública',
  privada_panama: 'privada de Panamá',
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

/** 150000 becomes "150,000", as numbers are written in Panama. */
export const formatNumber = (value: number): string => value.toLocaleString('es-PA');

/** "1 incidente" or "2 incidentes". */
export const countLabel = (count: number, singular: string, plural: string): string =>
  `${formatNumber(count)} ${count === 1 ? singular : plural}`;
