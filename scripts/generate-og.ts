/**
 * Social preview images behind `bun run og`. Node runs this file directly.
 *
 * Draws one 1200x630 PNG per incident in public/og/ with the Chromium of
 * Playwright and the typeface of the site, and deletes the images that no
 * longer match a record. The images are committed: the build only reads them,
 * and an incident without its image uses /og-image.png.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { ESTADO_LABELS, formatDate, RIESGO_LABELS } from '../src/lib/labels.ts';
import { ogImageFile, type OgIncident } from '../src/lib/og-key.ts';
import { entidadSchema, incidenteSchema } from '../src/lib/schemas.ts';
import { listRecordFiles, parseRecord } from '../src/lib/yaml-loader.ts';

const ROOT = process.cwd();
const OUTPUT_DIR = join(ROOT, 'public', 'og');
// The light theme of global.css.
const RISK_COLORS = { critico: '#c8102e', alto: '#ea6a0a', medio: '#e0ac00', bajo: '#2f7fc1' } as const;

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

async function readCollection<T>(name: string, schema: { parse: (data: unknown) => T }): Promise<T[]> {
  const { files } = await listRecordFiles(join(ROOT, 'src', 'content', name));
  return files.map((file) => schema.parse(parseRecord(readFileSync(file, 'utf-8')).data));
}

function pageOf({ titulo, riesgo, estado, fecha_publicacion, entidad }: OgIncident, font: string): string {
  return `<!doctype html><html lang="es"><meta charset="utf-8"><style>
    @font-face { font-family: 'Radio Canada'; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 300 700; }
    * { box-sizing: border-box; margin: 0; }
    body { width: 1200px; height: 630px; padding: 64px 72px; display: flex; flex-direction: column; background: #fff;
      color: #0f172a; font-family: 'Radio Canada'; border-top: 16px solid ${RISK_COLORS[riesgo]}; }
    header { display: flex; align-items: center; gap: 18px; color: #072357; font-size: 34px; font-weight: 700; }
    svg { fill: none; stroke: #072357; stroke-width: 4.8; stroke-linecap: round; stroke-linejoin: round; }
    main { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 18px; min-height: 0; }
    .entity { color: #475569; font-size: 32px; font-weight: 600; }
    h1 { color: #072357; font-size: 54px; line-height: 1.15; letter-spacing: -0.02em; text-wrap: balance;
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
    footer { display: flex; align-items: center; gap: 36px; font-size: 28px; color: #475569; }
    .risk { display: flex; align-items: center; gap: 14px; color: #0f172a; font-weight: 600; }
    .risk i { width: 24px; height: 24px; border-radius: 5px; background: ${RISK_COLORS[riesgo]}; }
    .date { margin-left: auto; }
  </style><body>
    <header><svg viewBox="0 0 72 72" width="56" height="56"><path d="M58 6H15.25L5.5 36L15.25 66H58"/><path d="M58 14H21.25L14.1 36L21.25 58H58"/>
      <path stroke="#005293" d="M58 22H27.25L22.7 36L27.25 50H58"/><path stroke="#c8102e" d="M37 36H67"/></svg>Esclusas</header>
    <main><p class="entity">${escapeHtml(entidad.nombre)}</p><h1>${escapeHtml(titulo)}</h1></main>
    <footer><span class="risk"><i></i>Riesgo ${RIESGO_LABELS[riesgo]}</span><span>Estado: ${ESTADO_LABELS[estado]}</span>
      <span class="date">${formatDate(fecha_publicacion)}</span></footer>
  </body></html>`;
}

const entities = new Map((await readCollection('entidades', entidadSchema)).map((entidad) => [entidad.id, entidad]));
const incidents = (await readCollection('incidentes', incidenteSchema)).map((incidente): OgIncident => {
  const entidad = entities.get(incidente.entidad_id);
  if (!entidad) throw new Error(`og: "${incidente.id}" references the unknown entity "${incidente.entidad_id}"`);
  return { ...incidente, entidad };
});

mkdirSync(OUTPUT_DIR, { recursive: true });
const expected = new Set(incidents.map(ogImageFile));
for (const file of readdirSync(OUTPUT_DIR)) {
  if (file.endsWith('.png') && !expected.has(file)) {
    unlinkSync(join(OUTPUT_DIR, file));
    console.log(`og: deleted ${file}`);
  }
}

const pending = incidents.filter((incident) => !existsSync(join(OUTPUT_DIR, ogImageFile(incident))));
if (pending.length > 0) {
  const font = readFileSync(join(ROOT, 'src', 'fonts', 'radio-canada-latin.woff2')).toString('base64');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    for (const incident of pending) {
      await page.setContent(pageOf(incident, font));
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(OUTPUT_DIR, ogImageFile(incident)) });
      console.log(`og: wrote ${ogImageFile(incident)}`);
    }
  } finally {
    await browser.close();
  }
}
console.log(`og: ${incidents.length} images up to date`);
