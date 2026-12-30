/**
 * Cross-record rules of the catalog. `checkCatalog` is pure: the Astro build
 * (`src/lib/catalog.ts`) and the standalone validator (`scripts/validate.ts`)
 * call it with records that already passed the schemas in `schemas.ts`.
 */
import { normalizeText } from './normalize.ts';
import type { Entidad, Incidente } from './schemas.ts';

export interface CatalogRecord<T> {
  /** Repository-relative path of the YAML file. */
  file: string;
  /** Filename without the `.yaml` extension. */
  stem: string;
  data: T;
}

export type EntityRecord = CatalogRecord<Pick<Entidad, 'id' | 'nombre' | 'siglas' | 'nombres_anteriores' | 'tipo'>>;

export type IncidentRecord = CatalogRecord<
  Pick<
    Incidente,
    'id' | 'entidad_id' | 'alcance_panama' | 'fecha_publicacion' | 'fecha_incidente' | 'fecha_revision'
  > & {
    fuentes: Pick<Incidente['fuentes'][number], 'url' | 'fecha'>[];
    correcciones?: { fecha: string }[];
    eventos?: { fecha: string; fuente: string }[];
    seguimiento?: { ultima_novedad: string };
  }
>;

export type CatalogRule =
  | 'id-matches-filename'
  | 'entidad-exists'
  | 'alcance-panama-required'
  | 'entity-name-unique'
  | 'date-coherence'
  | 'source-url-unique'
  | 'event-source-exists';

export interface CatalogIssue {
  file: string;
  rule: CatalogRule;
  /** Location of the offending field inside the record. */
  path: (string | number)[];
  message: string;
}

const byStem = (a: { stem: string }, b: { stem: string }) => (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0);
const PANAMA_ISO_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' });

/** Current calendar date in Panama (YYYY-MM-DD), avoiding UTC rollover 5 hours early. */
export const panamaToday = (now = new Date()): string => PANAMA_ISO_DATE.format(now);

/**
 * Checks every rule that spans more than one field or record. Dates are ISO
 * `YYYY-MM-DD` strings, so they compare correctly as plain strings. Issues come
 * back in a stable order that does not depend on the order of the inputs.
 */
export function checkCatalog(
  entidades: readonly EntityRecord[],
  incidentes: readonly IncidentRecord[],
  options: { today: string },
): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const entitiesById = new Map<string, EntityRecord>();
  const nameOwners = new Map<string, EntityRecord>();

  for (const entity of entidades.toSorted(byStem)) {
    const add = (rule: CatalogRule, path: CatalogIssue['path'], message: string) =>
      issues.push({ file: entity.file, rule, path, message });

    if (entity.stem !== entity.data.id) {
      add('id-matches-filename', ['id'], `filename stem "${entity.stem}" does not match YAML id "${entity.data.id}"`);
    }
    entitiesById.set(entity.data.id, entity);

    const labels: [CatalogIssue['path'], string | undefined][] = [
      [['nombre'], entity.data.nombre],
      [['siglas'], entity.data.siglas],
      ...(entity.data.nombres_anteriores ?? []).map((name, index): [CatalogIssue['path'], string] => [
        ['nombres_anteriores', index],
        name,
      ]),
    ];
    for (const [path, label] of labels) {
      if (label === undefined) continue;
      const key = normalizeText(label);
      const owner = nameOwners.get(key);
      if (owner && owner !== entity) {
        add('entity-name-unique', path, `${path[0]} "${label}" is already used by entity "${owner.data.id}"`);
      } else {
        nameOwners.set(key, entity);
      }
    }
  }

  for (const incident of incidentes.toSorted(byStem)) {
    const add = (rule: CatalogRule, path: CatalogIssue['path'], message: string) =>
      issues.push({ file: incident.file, rule, path, message });
    const { data } = incident;

    if (incident.stem !== data.id) {
      add('id-matches-filename', ['id'], `filename stem "${incident.stem}" does not match YAML id "${data.id}"`);
    }

    const entity = entitiesById.get(data.entidad_id);
    if (!entity) {
      add('entidad-exists', ['entidad_id'], `entidad_id "${data.entidad_id}" does not exist in entidades`);
    } else if (entity.data.tipo === 'multinacional' && !data.alcance_panama?.trim()) {
      add(
        'alcance-panama-required',
        ['alcance_panama'],
        `alcance_panama is required because entity "${data.entidad_id}" has tipo "multinacional"`,
      );
    }

    if (data.fecha_incidente !== undefined && data.fecha_incidente > data.fecha_publicacion) {
      add(
        'date-coherence',
        ['fecha_incidente'],
        `fecha_incidente (${data.fecha_incidente}) is after fecha_publicacion (${data.fecha_publicacion})`,
      );
    }
    if (data.fecha_publicacion > data.fecha_revision) {
      add(
        'date-coherence',
        ['fecha_revision'],
        `fecha_revision (${data.fecha_revision}) is before fecha_publicacion (${data.fecha_publicacion})`,
      );
    }
    if (data.fecha_revision > options.today) {
      add(
        'date-coherence',
        ['fecha_revision'],
        `fecha_revision (${data.fecha_revision}) is in the future (today is ${options.today})`,
      );
    }

    const seenUrls = new Set<string>();
    data.fuentes.forEach((fuente, index) => {
      if (fuente.fecha > options.today) {
        add(
          'date-coherence',
          ['fuentes', index, 'fecha'],
          `fuentes[${index}].fecha (${fuente.fecha}) is in the future (today is ${options.today})`,
        );
      }
      if (seenUrls.has(fuente.url)) {
        add('source-url-unique', ['fuentes', index, 'url'], `fuentes[${index}].url repeats "${fuente.url}"`);
      }
      seenUrls.add(fuente.url);
    });

    (data.eventos ?? []).forEach((evento, index, all) => {
      const previous = all[index - 1];
      if (evento.fecha > data.fecha_revision) {
        add(
          'date-coherence',
          ['eventos', index, 'fecha'],
          `eventos[${index}].fecha (${evento.fecha}) is after fecha_revision (${data.fecha_revision})`,
        );
      } else if (previous && evento.fecha < previous.fecha) {
        add(
          'date-coherence',
          ['eventos', index, 'fecha'],
          `eventos[${index}].fecha (${evento.fecha}) is earlier than the previous event (${previous.fecha})`,
        );
      }
      if (!seenUrls.has(evento.fuente)) {
        add(
          'event-source-exists',
          ['eventos', index, 'fuente'],
          `eventos[${index}].fuente is not the url of any of the fuentes`,
        );
      }
    });

    if (data.seguimiento && data.seguimiento.ultima_novedad > data.fecha_revision) {
      add(
        'date-coherence',
        ['seguimiento', 'ultima_novedad'],
        `seguimiento.ultima_novedad (${data.seguimiento.ultima_novedad}) is after fecha_revision (${data.fecha_revision})`,
      );
    }

    (data.correcciones ?? []).forEach((correccion, index, all) => {
      const path = ['correcciones', index, 'fecha'];
      const previous = all[index - 1];
      if (correccion.fecha < data.fecha_publicacion || correccion.fecha > data.fecha_revision) {
        add(
          'date-coherence',
          path,
          `correcciones[${index}].fecha (${correccion.fecha}) is outside [fecha_publicacion, fecha_revision]`,
        );
      } else if (previous && correccion.fecha < previous.fecha) {
        add(
          'date-coherence',
          path,
          `correcciones[${index}].fecha (${correccion.fecha}) is earlier than the previous correction (${previous.fecha})`,
        );
      }
    });
  }

  return issues;
}
