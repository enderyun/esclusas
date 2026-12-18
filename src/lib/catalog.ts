import { getCollection, type CollectionEntry } from 'astro:content';
import { checkCatalog } from './rules';

export interface ValidatedCatalog {
  entidades: CollectionEntry<'entidades'>[];
  incidentes: CollectionEntry<'incidentes'>[];
  entidadesById: Map<string, CollectionEntry<'entidades'>>;
}

async function validateCatalog(): Promise<ValidatedCatalog> {
  const entidades = await getCollection('entidades');
  const incidentes = await getCollection('incidentes');

  const issues = checkCatalog(
    entidades.map((entity) => ({
      file: entity.filePath ?? `src/content/entidades/${entity.id}.yaml`,
      stem: entity.id,
      data: entity.data,
    })),
    incidentes.map((incident) => ({
      file: incident.filePath ?? `src/content/incidentes/${incident.id}.yaml`,
      stem: incident.id,
      data: { ...incident.data, entidad_id: incident.data.entidad_id.id },
    })),
    { today: new Date().toISOString().slice(0, 10) },
  );
  if (issues.length > 0) {
    const lines = issues.map((issue) => `${issue.file}: [${issue.rule}] ${issue.message}`);
    throw new Error(`Catalog validation failed:\n- ${lines.join('\n- ')}`);
  }

  const entidadesById = new Map(entidades.map((entity) => [entity.data.id, entity]));
  return { entidades, incidentes, entidadesById };
}

let cached: Promise<ValidatedCatalog> | undefined;

/**
 * The only entry point to the collections: pages and endpoints call this
 * instead of `getCollection()`, so the cross-record rules of `checkCatalog`
 * always run. `pnpm validate` rejects `astro:content` imports anywhere else.
 *
 * The result is computed once per build. `astro dev` revalidates on every call
 * so that content edits are picked up without restarting the server.
 */
export function loadValidatedCatalog(): Promise<ValidatedCatalog> {
  if (import.meta.env.DEV) return validateCatalog();
  cached ??= validateCatalog();
  return cached;
}
