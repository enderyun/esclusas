import type { APIRoute } from 'astro';
import { loadValidatedCatalog } from '../../lib/catalog';
import { buildJsonExport, plainRecords } from '../../lib/export';

// Prerendered to a static file. public/_headers sets its content type and CORS in production.
export const GET: APIRoute = async ({ site }) => {
  const { entidades, incidentes } = plainRecords(await loadValidatedCatalog());
  const catalog = buildJsonExport(entidades, incidentes, { site });
  return new Response(`${JSON.stringify(catalog, null, 2)}\n`, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
