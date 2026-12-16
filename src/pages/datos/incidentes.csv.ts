import type { APIRoute } from 'astro';
import { loadValidatedCatalog } from '../../lib/catalog';
import { buildCsvExport, plainRecords } from '../../lib/export';

// Prerendered to a static file. public/_headers sets its content type and CORS in production.
export const GET: APIRoute = async ({ site }) => {
  const { entidades, incidentes } = plainRecords(await loadValidatedCatalog());
  return new Response(buildCsvExport(entidades, incidentes, { site }), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  });
};
