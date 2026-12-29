/**
 * Totals of the catalog for the charts of the home page.
 *
 * Every incident counts, whatever its status, so each figure equals the number
 * of incidents on the filter page that it links to.
 *
 * This module must not import `astro:content`.
 */
import { publicationYear, type FilterableIncident } from './routes.ts';
import {
  ENTITY_TYPES,
  EXPOSED_DATA_CATEGORIES,
  INCIDENT_STATUSES,
  RISK_LEVELS,
  type Incidente,
} from './schemas.ts';

type CountableIncident = FilterableIncident & Pick<Incidente, 'estado'>;

export interface Count<Value extends string> {
  value: Value;
  count: number;
}

/** Counts of the values that occur, in the order of `values`. */
function countBy<Item, Value extends string>(
  items: readonly Item[],
  values: readonly Value[],
  has: (item: Item, value: Value) => boolean,
): Count<Value>[] {
  return values
    .map((value) => ({ value, count: items.filter((item) => has(item, value)).length }))
    .filter(({ count }) => count > 0);
}

const countRisks = (incidents: readonly CountableIncident[]) =>
  countBy(incidents, RISK_LEVELS, ({ riesgo }, value) => riesgo === value);

/** Like `countBy`, largest first, with the risk levels of the incidents behind each count. */
const groupBy = <Value extends string>(
  incidents: readonly CountableIncident[],
  values: readonly Value[],
  has: (incident: CountableIncident, value: Value) => boolean,
) =>
  countBy(incidents, values, has)
    .map((group) => ({ ...group, risks: countRisks(incidents.filter((incident) => has(incident, group.value))) }))
    .toSorted((a, b) => b.count - a.count);

/** Categories that name no specific data, so they are reported apart instead of drawn. */
const UNDRAWN_CATEGORIES = ['otros', 'por_confirmar'] as const satisfies readonly Incidente['datos_expuestos'][number][];

export function summarizeIncidents(incidents: readonly CountableIncident[]) {
  const byYear = Map.groupBy(incidents, publicationYear);
  const yearNumbers = [...byYear.keys()].map(Number);
  const firstYear = Math.min(...yearNumbers);
  // The years without incidents stay: without them, distant years would look consecutive.
  const span = yearNumbers.length > 0 ? Math.max(...yearNumbers) - firstYear + 1 : 0;

  return {
    statuses: countBy(incidents, INCIDENT_STATUSES, ({ estado }, value) => estado === value),
    risks: countRisks(incidents),
    years: Array.from({ length: span }, (_, index) => {
      const year = String(firstYear + index);
      const items = byYear.get(year) ?? [];
      return { value: year, count: items.length, risks: countRisks(items) };
    }),
    entityTypes: groupBy(incidents, ENTITY_TYPES, ({ entidad }, value) => entidad.tipo === value),
    exposedData: groupBy(
      incidents,
      EXPOSED_DATA_CATEGORIES.filter((category) => !UNDRAWN_CATEGORIES.some((undrawn) => undrawn === category)),
      ({ datos_expuestos }, value) => datos_expuestos.includes(value),
    ),
    undrawnData: countBy(incidents, UNDRAWN_CATEGORIES, ({ datos_expuestos }, value) =>
      datos_expuestos.every((category) => category === value),
    ),
  };
}
