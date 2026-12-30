/**
 * Shared sort definitions, comparators, and search matching helpers for the
 * entity directory and incident timeline.
 *
 * Kept free of Astro or Node-only imports so Astro pages, client scripts, and
 * Node tests can all load it directly.
 */
import { normalizeText } from './normalize.ts';

export const ENTITY_SORT_OPTIONS = [
  { value: 'reciente', label: 'Más recientes' },
  { value: 'antiguo', label: 'Menos recientes' },
  { value: 'nombre-asc', label: 'Nombre (A-Z)' },
  { value: 'nombre-desc', label: 'Nombre (Z-A)' },
  { value: 'incidentes', label: 'Más incidentes' },
  { value: 'riesgo', label: 'Mayor riesgo' },
] as const;

/** Order of the entity directory until the reader picks another one. */
export const DEFAULT_ENTITY_SORT = 'reciente';

export const INCIDENT_SORT_OPTIONS = [
  { value: 'reciente', label: 'Más recientes' },
  { value: 'antiguo', label: 'Más antiguos' },
  { value: 'riesgo', label: 'Mayor riesgo' },
  { value: 'nombre-asc', label: 'Entidad (A-Z)' },
  { value: 'nombre-desc', label: 'Entidad (Z-A)' },
] as const;

export type EntitySort = (typeof ENTITY_SORT_OPTIONS)[number]['value'];
export type IncidentSort = (typeof INCIDENT_SORT_OPTIONS)[number]['value'];

export interface SortableEntityItem {
  name: string;
  lastDate: string;
  incidents: number;
  risk: string;
}

export interface SortableIncidentItem {
  id: string;
  date: string;
  risk: string;
  entityName: string;
}

export interface EntitySearchInput {
  nombre: string;
  siglas?: string;
  nombres_anteriores?: readonly string[];
  sector: string;
  tipoLabel: string;
}

const RISK_RANK: Record<string, number> = {
  critico: 4,
  alto: 3,
  medio: 2,
  bajo: 1,
  sin_riesgo_activo: 0,
};

const ENTITY_SORT_SET = new Set<string>(ENTITY_SORT_OPTIONS.map((option) => option.value));
const INCIDENT_SORT_SET = new Set<string>(INCIDENT_SORT_OPTIONS.map((option) => option.value));

export function isEntitySort(value: string | null | undefined): value is EntitySort {
  return Boolean(value && ENTITY_SORT_SET.has(value));
}

export function isIncidentSort(value: string | null | undefined): value is IncidentSort {
  return Boolean(value && INCIDENT_SORT_SET.has(value));
}

export function isFlatIncidentSort(sort: IncidentSort): boolean {
  return sort !== 'reciente' && sort !== 'antiguo';
}

function compareNamesAsc(a: string, b: string): number {
  return a.localeCompare(b, 'es');
}

function compareDatesDesc(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : -1;
}

function compareDatesAsc(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : 1;
}

function riskRankOf(risk: string): number {
  return RISK_RANK[risk] ?? 0;
}

export function compareEntityItems(a: SortableEntityItem, b: SortableEntityItem, sort: EntitySort): number {
  if (sort === 'nombre-asc') {
    return compareNamesAsc(a.name, b.name);
  }
  if (sort === 'nombre-desc') {
    return compareNamesAsc(b.name, a.name);
  }
  if (sort === 'reciente') {
    return compareDatesDesc(a.lastDate, b.lastDate) || compareNamesAsc(a.name, b.name);
  }
  if (sort === 'antiguo') {
    return compareDatesAsc(a.lastDate, b.lastDate) || compareNamesAsc(a.name, b.name);
  }
  if (sort === 'incidentes') {
    return b.incidents - a.incidents || compareDatesDesc(a.lastDate, b.lastDate) || compareNamesAsc(a.name, b.name);
  }
  // sort === 'riesgo'
  return (
    riskRankOf(b.risk) - riskRankOf(a.risk) ||
    b.incidents - a.incidents ||
    compareDatesDesc(a.lastDate, b.lastDate) ||
    compareNamesAsc(a.name, b.name)
  );
}

export function compareIncidentItems(a: SortableIncidentItem, b: SortableIncidentItem, sort: IncidentSort): number {
  const compareIdAsc = () => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  if (sort === 'antiguo') {
    return compareDatesAsc(a.date, b.date) || compareIdAsc();
  }
  if (sort === 'riesgo') {
    return riskRankOf(b.risk) - riskRankOf(a.risk) || compareDatesDesc(a.date, b.date) || compareIdAsc();
  }
  if (sort === 'nombre-asc') {
    return compareNamesAsc(a.entityName, b.entityName) || compareDatesDesc(a.date, b.date) || compareIdAsc();
  }
  if (sort === 'nombre-desc') {
    return compareNamesAsc(b.entityName, a.entityName) || compareDatesDesc(a.date, b.date) || compareIdAsc();
  }
  // sort === 'reciente'
  return compareDatesDesc(a.date, b.date) || compareIdAsc();
}

/** What /mis-entidades/ shows before a search: in the page from the server, and again from its script. */
export const ENTITY_SUGGESTIONS = 8;
export const SUGGESTIONS_NOTE = 'Estas son las que tienen más incidentes.';

export function buildEntitySearchHaystack(input: EntitySearchInput): string {
  return normalizeText(
    [input.nombre, input.siglas, ...(input.nombres_anteriores ?? []), input.sector, input.tipoLabel]
      .filter(Boolean)
      .join(' '),
  );
}

// Everyday words for an attack, and how the records name it.
const ATTACK_WORDS = /^(?:hack|jaque|ciberata)/;
const ATTACK_NAMES = ['ataque', 'acceso no autorizado', 'ransomware'];

/** The term itself, its singular (long words only, so that acronyms stay exact), and its synonyms. */
function variantsOf(term: string): string[] {
  const variants = [term];
  if (term.length > 5 && term.endsWith('s')) variants.push(term.slice(0, term.endsWith('es') ? -2 : -1));
  if (ATTACK_WORDS.test(term)) variants.push(...ATTACK_NAMES);
  return variants;
}

export function matchesSearchQuery(haystack: string, query: string): boolean {
  const normalized = normalizeText(query);
  if (!normalized) return true;
  const terms = normalized.split(' ');
  return terms.every((term) => variantsOf(term).some((variant) => haystack.includes(variant)));
}
