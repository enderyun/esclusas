import { getCollection, type CollectionEntry } from 'astro:content';

export interface ValidatedCatalog {
  entidades: CollectionEntry<'entidades'>[];
  incidentes: CollectionEntry<'incidentes'>[];
  entidadesById: Map<string, CollectionEntry<'entidades'>>;
}

/**
 * Loads and validates cross-collection invariants that Astro's built-in
 * `reference()` does not reject with a non-zero exit code during build.
 */
export async function loadValidatedCatalog(): Promise<ValidatedCatalog> {
  const entidades = await getCollection('entidades');
  const incidentes = await getCollection('incidentes');
  const errors: string[] = [];

  const entidadesById = new Map<string, CollectionEntry<'entidades'>>();
  const seenNames = new Map<string, string>();

  for (const entity of entidades) {
    if (entity.id !== entity.data.id) {
      errors.push(
        `entidades/${entity.id}: filename stem "${entity.id}" does not match YAML id "${entity.data.id}"`,
      );
    }
    if (entidadesById.has(entity.data.id)) {
      errors.push(`entidades/${entity.id}: duplicate entity id "${entity.data.id}"`);
    }
    entidadesById.set(entity.data.id, entity);

    const normalizedName = entity.data.nombre.trim().toLowerCase();
    const priorId = seenNames.get(normalizedName);
    if (priorId) {
      errors.push(
        `entidades/${entity.id}: duplicate entity nombre "${entity.data.nombre}" (already used by "${priorId}")`,
      );
    } else {
      seenNames.set(normalizedName, entity.data.id);
    }
  }

  const seenIncidentIds = new Set<string>();
  for (const incident of incidentes) {
    if (incident.id !== incident.data.id) {
      errors.push(
        `incidentes/${incident.id}: filename stem "${incident.id}" does not match YAML id "${incident.data.id}"`,
      );
    }
    if (seenIncidentIds.has(incident.data.id)) {
      errors.push(`incidentes/${incident.id}: duplicate incident id "${incident.data.id}"`);
    }
    seenIncidentIds.add(incident.data.id);

    const targetEntityId = incident.data.entidad_id.id;
    const entity = entidadesById.get(targetEntityId);
    if (!entity) {
      errors.push(
        `incidentes/${incident.id}: entidad_id "${targetEntityId}" does not exist in entidades`,
      );
      continue;
    }

    if (entity.data.tipo === 'multinacional' && !incident.data.alcance_panama?.trim()) {
      errors.push(
        `incidentes/${incident.id}: alcance_panama is required when entidad "${targetEntityId}" has tipo "multinacional"`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`Catalog validation failed:\n- ${errors.join('\n- ')}`);
  }

  return { entidades, incidentes, entidadesById };
}
