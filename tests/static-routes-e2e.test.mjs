/**
 * Static routes, end to end: builds the synthetic fixtures, serves them with
 * `astro preview` (workerd), and checks every route with fetch, with Chromium
 * through Playwright (without and with JavaScript), and with axe.
 *
 * The expectations come from the YAML fixtures and from the literals in this
 * file. No module of the site is imported, so the oracle stays independent.
 *
 * Each run writes its evidence to test-results/e2e/ (ignored by git).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium } from 'playwright';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const ASTRO_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'astro');
const VALIDATE_SCRIPT = join(REPO_ROOT, 'scripts', 'validate.ts');
const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'content');
const ARTIFACT_DIR = join(REPO_ROOT, 'test-results', 'e2e');
const WORKER_DIR = '.cloudflare/output/v1/workers/default';
const ASSETS_DIR = `${WORKER_DIR}/assets`;
const SITE = 'https://esclusas.org';
const REPO_URL = 'https://github.com/enderyun/esclusas';
const CONTACT_MAILBOX = 'contacto@esclusas.org';

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; " +
  "require-trusted-types-for 'script'; trusted-types 'none'";

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-opener-policy': 'same-origin',
};

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// The closed vocabularies of the data contract and the text that the site shows for each value.
const RIESGO_TEXT = { critico: 'Riesgo crítico', alto: 'Riesgo alto', medio: 'Riesgo medio', bajo: 'Riesgo bajo' };
const ESTADO_TEXT = {
  confirmado: 'Confirmado',
  reportado_sin_confirmar: 'Reportado sin confirmar',
  desmentido: 'Desmentido',
};
const TIPO_INCIDENTE_TEXT = {
  filtracion: 'Filtración de datos',
  ransomware: 'Ransomware',
  acceso_no_autorizado: 'Acceso no autorizado',
  exposicion_configuracion: 'Exposición por error de configuración',
  otro: 'Otro',
};
const TIPO_ENTIDAD_TEXT = { publica: 'Pública', privada_panama: 'Privada en Panamá', multinacional: 'Multinacional' };
const DATO_TEXT = {
  cedula: 'Cédula',
  salud: 'Datos de salud',
  financieros: 'Datos financieros',
  credenciales: 'Credenciales',
  biometricos: 'Datos biométricos',
  contacto: 'Datos de contacto',
  otros: 'Otros datos',
  por_confirmar: 'Alcance por confirmar',
};

const STATIC_ROUTES = [
  '/',
  '/incidentes/',
  '/entidades/',
  '/declaracion/',
  '/criterios/',
  '/datos/',
  '/que-hacer/',
  '/sectores/',
  '/para-entidades/',
  '/mis-entidades/',
];
const MAIN_SECTIONS = ['/incidentes/', '/entidades/', '/que-hacer/', '/datos/', '/criterios/', '/declaracion/'];
// The registers of other countries: brechas.es and the ones it lists. Each one shows its flag.
const SISTER_REGISTERS = [
  'https://brechasar.com/',
  'https://brechas.co/',
  'https://filtraciones.ec/',
  'https://brechas.es/',
  'https://donneesexposees.fr/',
  'https://brechasgt.com/',
  'https://brechasmexico.com/',
  'https://datenlecks.ch/',
  'https://brechasuy.com/',
];
/** The switch on screen: the panel has one at its foot, and the bar of a narrow window has another. */
const themeSwitch = (page) => page.locator('[data-theme-toggle]').filter({ visible: true });
const FOOTER_LINKS = [
  '/datos/',
  '/declaracion/',
  '/criterios/',
  '/que-hacer/',
  '/sectores/',
  '/para-entidades/',
  '/mis-entidades/',
  '/rss.xml',
  '/actualizaciones.xml',
  REPO_URL,
  ...SISTER_REGISTERS,
];
const DATA_FILES = ['/datos/incidentes.json', '/datos/incidentes.csv', '/rss.xml', '/actualizaciones.xml'];
const HOME_LATEST_LIMIT = 5;

function run(file, args, cwd) {
  return new Promise((done) => {
    execFile(
      file,
      args,
      {
        cwd,
        encoding: 'utf-8',
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, HOME: cwd, TMPDIR: cwd, ASTRO_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        const status = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        done({ status, stdout, stderr, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Copies the site into `dir` with an empty catalog, whatever records the repository holds. */
function populateWorkspace(dir) {
  for (const entry of [
    'package.json',
    'tsconfig.json',
    'astro.config.mjs',
    'cloudflare.config.ts',
    'public',
    'src',
    'config',
  ]) {
    cpSync(join(REPO_ROOT, entry), join(dir, entry), { recursive: true });
  }
  useContent(dir, null);
  // One symlink per package keeps Astro's content cache (node_modules/.astro) private to the workspace.
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(REPO_ROOT, 'node_modules'))) {
    if (name === '.astro' || name === '.vite') continue;
    symlinkSync(join(REPO_ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
}

/** Replaces src/content with a copy of `source`, or with two empty collections. */
function useContent(dir, source) {
  const content = join(dir, 'src/content');
  rmSync(content, { recursive: true, force: true });
  if (source) {
    cpSync(source, content, { recursive: true });
    return;
  }
  for (const collection of ['entidades', 'incidentes']) mkdirSync(join(content, collection), { recursive: true });
}

/** The data contract trims every text value; block scalars in YAML end with a line break. */
function trimDeep(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(trimDeep);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, trimDeep(item)]));
  }
  return value;
}

const filterSlug = (value) => value.replaceAll('_', '-');
const incidentPath = (incidente) => `/incidente/${incidente.id}/`;
const entityPath = (entidad) => `/entidad/${entidad.id}/`;

/** Reads the YAML fixtures directly and derives what every page must show. */
function loadOracle() {
  const read = (collection) =>
    readdirSync(join(FIXTURES_DIR, collection))
      .filter((file) => file.endsWith('.yaml'))
      .map((file) =>
        trimDeep(parseYaml(readFileSync(join(FIXTURES_DIR, collection, file), 'utf-8'), { schema: 'core' })),
      );

  const entidades = read('entidades').sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const entidadesById = new Map(entidades.map((entidad) => [entidad.id, entidad]));
  const entidadOf = (incidente) => entidadesById.get(incidente.entidad_id);
  // Newest publication first; the id breaks ties.
  const incidentes = read('incidentes').sort((a, b) => {
    if (a.fecha_publicacion !== b.fecha_publicacion) return a.fecha_publicacion < b.fecha_publicacion ? 1 : -1;
    return a.id < b.id ? -1 : 1;
  });
  const incidentesDe = (entidad) => incidentes.filter((incidente) => incidente.entidad_id === entidad.id);
  const years = [...new Set(incidentes.map((incidente) => incidente.fecha_publicacion.slice(0, 4)))];

  const filters = [
    ...years.map((year) => ({
      path: `/incidentes/anio/${year}/`,
      matches: (incidente) => incidente.fecha_publicacion.startsWith(year),
    })),
    ...Object.keys(RIESGO_TEXT).map((riesgo) => ({
      path: `/incidentes/riesgo/${riesgo}/`,
      matches: (incidente) => incidente.riesgo === riesgo,
    })),
    ...Object.keys(TIPO_ENTIDAD_TEXT).map((tipo) => ({
      path: `/incidentes/tipo-entidad/${filterSlug(tipo)}/`,
      matches: (incidente) => entidadOf(incidente).tipo === tipo,
    })),
    ...Object.keys(DATO_TEXT).map((dato) => ({
      path: `/incidentes/dato/${filterSlug(dato)}/`,
      matches: (incidente) => incidente.datos_expuestos.includes(dato),
    })),
  ];

  // The order of /entidades/: last published incident first; the name breaks ties.
  const lastDateOf = (entidad) => incidentesDe(entidad)[0]?.fecha_publicacion ?? '';
  const entidadesRecientes = entidades.toSorted((a, b) => {
    if (lastDateOf(a) === lastDateOf(b)) return 0;
    return lastDateOf(a) < lastDateOf(b) ? 1 : -1;
  });

  // Only the sectors with entities have a page; an entity without grupo_sector belongs to "otros".
  const sectors = [...new Set(entidades.map((entidad) => entidad.grupo_sector ?? 'otros'))].map((group) => ({
    path: `/sectores/${filterSlug(group)}/`,
    matches: (incidente) => (entidadOf(incidente).grupo_sector ?? 'otros') === group,
  }));

  return {
    sectors,
    entidades,
    entidadesRecientes,
    incidentes,
    entidadOf,
    incidentesDe,
    filters,
    routes: [
      ...STATIC_ROUTES,
      ...filters.map((filter) => filter.path),
      ...sectors.map((sector) => sector.path),
      ...incidentes.map(incidentPath),
      ...entidades.map(entityPath),
    ],
    reincidentes: entidades.filter(
      (entidad) => incidentesDe(entidad).filter((incidente) => incidente.estado !== 'desmentido').length > 1,
    ),
    actualizado: incidentes
      .map((incidente) => incidente.fecha_revision)
      .sort()
      .at(-1),
  };
}

/** The enum filter pages exist even when no incident matches them. */
const ENUM_FILTER_ROUTES = [
  ...Object.keys(RIESGO_TEXT).map((riesgo) => `/incidentes/riesgo/${riesgo}/`),
  ...Object.keys(TIPO_ENTIDAD_TEXT).map((tipo) => `/incidentes/tipo-entidad/${filterSlug(tipo)}/`),
  ...Object.keys(DATO_TEXT).map((dato) => `/incidentes/dato/${filterSlug(dato)}/`),
];

const sorted = (list) => [...list].sort();
const linesOf = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const sitemapUrls = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
const sitemapEntries = (xml) =>
  new Map(
    [...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map(([, url, lastmod]) => [
      url,
      lastmod,
    ]),
  );
const builtFileOf = (route) => `${route.slice(1)}index.html`;

/** Writes one evidence file. The preview server gets a random port, so `origin` is cut out to keep runs comparable. */
function writeArtifact(name, data, origin) {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  writeFileSync(join(ARTIFACT_DIR, name), `${JSON.stringify(data, null, 2).replaceAll(origin, '')}\n`);
}

// The builds and the preview server share one workspace and run one after the
// other: concurrent Astro processes race for the workerd inspector port.
test('the built site serves every static route without JavaScript, under a strict CSP, and without WCAG violations', async (t) => {
  const oracle = loadOracle();
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-e2e-'));
  const assets = join(dir, ASSETS_DIR);
  let baseUrl;
  let browser;
  let stopped;

  try {
    populateWorkspace(dir);

    const emptyBuild = await run(ASTRO_BIN, ['build', '--force'], dir);
    assert.equal(emptyBuild.status, 0, `Expected the empty catalog to build:\n${emptyBuild.output}`);

    await t.test('an empty catalog builds a clean empty state and every enum filter page', () => {
      const built = (route) => readFileSync(join(assets, builtFileOf(route)), 'utf-8');

      const home = built('/');
      assert.ok(
        home.includes('Aún no hay incidentes publicados'),
        'Expected the home page to explain the empty registry',
      );
      assert.ok(
        home.includes('Aún no hay entidades registradas'),
        'Expected the home page to explain the empty directory',
      );
      assert.ok(!home.includes('<article'), 'Expected no incident entry on the empty home page');
      assert.ok(!home.includes('data-home-charts'), 'Expected no charts without incidents');
      const list = built('/incidentes/');
      assert.ok(!list.includes('/incidentes/anio/'), 'Expected no year filter without incidents');
      for (const route of ENUM_FILTER_ROUTES)
        assert.ok(list.includes(`href="${route}"`), `Expected a link to ${route}`);

      for (const route of ['/incidentes/', '/entidades/', ...ENUM_FILTER_ROUTES]) {
        const html = built(route);
        assert.ok(!html.includes('<article'), `${route}: expected no entry in an empty catalog`);
        assert.match(html, /<h1[ >]/, `${route}: expected a heading`);
      }
      assert.equal(existsSync(join(assets, 'incidentes/anio')), false, 'Expected no year page without incidents');
      assert.equal(existsSync(join(assets, 'incidente')), false, 'Expected no incident page without incidents');
      assert.equal(existsSync(join(assets, 'entidad')), false, 'Expected no entity page without entities');

      const sitemap = readFileSync(join(assets, 'sitemap-0.xml'), 'utf-8');
      assert.deepEqual(
        sorted(sitemapUrls(sitemap)),
        sorted([...STATIC_ROUTES, ...ENUM_FILTER_ROUTES].map((route) => `${SITE}${route}`)),
      );
      assert.ok(!sitemap.includes('<lastmod>'), 'Expected no fabricated lastmod in an empty catalog sitemap');
    });

    // The fixtures have no year with enough incidents for a report: two more in 2025 make it. The oracle leaves them out.
    useContent(dir, FIXTURES_DIR);
    const source = join(dir, 'src/content/incidentes/2025-02-clinica-bahia-azul-ransomware.yaml');
    for (const [month, investigacion, aviso] of [
      ['04', 'abierta', 'realizado'],
      ['05', 'sin_constancia', 'sin_constancia'],
    ]) {
      const id = `2025-${month}-clinica-bahia-azul-copia`;
      const copy = readFileSync(source, 'utf-8')
        .replace(/^id: .*$/m, `id: ${id}`)
        .replace(/^fecha_publicacion: .*$/m, `fecha_publicacion: "2025-${month}-20"`)
        .replace(/^fecha_revision: .*$/m, `fecha_revision: "2025-${month}-25"`);
      const followUp = `seguimiento:\n  investigacion: ${investigacion}\n  sancion: sin_constancia\n  aviso_afectados: ${aviso}\n  ultima_novedad: "2025-${month}-20"\n`;
      writeFileSync(join(dir, `src/content/incidentes/${id}.yaml`), `${copy.trimEnd()}\n${followUp}`);
    }
    const reportBuild = await run(ASTRO_BIN, ['build', '--force'], dir);
    assert.equal(reportBuild.status, 0, `Expected the year with a report to build:\n${reportBuild.output}`);
    const reportHtml = readFileSync(join(assets, 'informe/2025/index.html'), 'utf-8');
    useContent(dir, FIXTURES_DIR);

    await t.test(
      'the validator scans layouts, components, and styles, and needs the allowlist for the contact mailbox',
      async () => {
        const copy = join(dir, 'source-check');
        for (const entry of ['src', 'config']) cpSync(join(dir, entry), join(copy, entry), { recursive: true });
        const validate = () => run(process.execPath, [VALIDATE_SCRIPT], copy);
        const reportOf = (file, rule) => new RegExp(`^${file.replaceAll('.', '\\.')}:\\d+: \\[${rule}\\] `, 'm');

        const clean = await validate();
        assert.equal(clean.status, 0, `Expected the site sources and the fixtures to pass:\n${clean.output}`);

        const leaks = [
          { file: 'src/layouts/Fuga.astro', text: '---\n---\n<p>persona.afectada@gmail.com</p>\n', rule: 'email' },
          { file: 'src/components/Fuga.astro', text: '---\n---\n<p>Cédula: 8-123-4567</p>\n', rule: 'cedula' },
          { file: 'src/styles/fuga.css', text: '/* breachforums.st/Thread-1 */\n', rule: 'blocked-domain' },
          { file: 'src/scripts/fuga.ts', text: 'export const leak = "8-456-7890";\n', rule: 'cedula' },
        ];
        for (const leak of leaks) writeFileSync(join(copy, leak.file), leak.text);
        const leaked = await validate();
        assert.equal(leaked.status, 1, `Expected the planted leaks to fail:\n${leaked.output}`);
        for (const leak of leaks) assert.match(leaked.stderr, reportOf(leak.file, leak.rule));
        assert.match(leaked.stderr, /^validate: 4 problem\(s\) found$/m);
        for (const leak of leaks) rmSync(join(copy, leak.file));

        // The mailbox is published on one page only, through one reviewed allowlist entry.
        const allowlist = join(copy, 'config/hygiene-allowlist.txt');
        const entries = readFileSync(allowlist, 'utf-8');
        const withoutMailbox = entries
          .split('\n')
          .filter((line) => !line.includes(CONTACT_MAILBOX))
          .join('\n');
        assert.notEqual(withoutMailbox, entries, 'Expected an allowlist entry for the contact mailbox');
        writeFileSync(allowlist, withoutMailbox);
        const unlisted = await validate();
        assert.equal(unlisted.status, 1, `Expected the mailbox to need its allowlist entry:\n${unlisted.output}`);
        assert.match(unlisted.stderr, reportOf('src/pages/criterios.astro', 'email'));
        for (const line of linesOf(unlisted.stderr).filter((line) => line.includes('[email]'))) {
          assert.ok(
            line.startsWith('src/pages/criterios.astro:'),
            `Expected the mailbox only in criterios.astro: ${line}`,
          );
        }
        appendFileSync(allowlist, '\n');
      },
    );

    // Plant a real first-party WebP logo (plus a lower-priority PNG) to verify
    // virtual:esclusas-logos works inside workerd prerendering and respects avif > webp > svg > png.
    const sampleWebp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQkR70qv+BiOh/AAA=', 'base64');
    writeFileSync(join(dir, 'public/logos/autoridad-tramites-ficticia.webp'), sampleWebp);
    writeFileSync(join(dir, 'public/logos/autoridad-tramites-ficticia.png'), sampleWebp);

    const build = await run(ASTRO_BIN, ['build', '--force'], dir);
    assert.equal(build.status, 0, `Expected the fixtures to build:\n${build.output}`);

    const preview = await run(
      ASTRO_BIN,
      ['preview', '--background', '--host', '127.0.0.1', '--port', String(await freePort())],
      dir,
    );
    assert.equal(preview.status, 0, `Expected the preview server to start:\n${preview.output}`);
    baseUrl = /running at (http:\/\/127\.0\.0\.1:\d+)/.exec(preview.output)?.[1];
    assert.ok(baseUrl, `Expected the preview server to report its URL:\n${preview.output}`);

    const get = (path) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });
    const headerRecords = [];
    /** Fetches `path`, keeps its headers for the artifact, and returns the response with its body. */
    const probe = async (path) => {
      const response = await get(path);
      const body = Buffer.from(await response.arrayBuffer());
      headerRecords.push({
        path,
        status: response.status,
        contentType: response.headers.get('content-type'),
        cacheControl: response.headers.get('cache-control'),
        location: response.headers.get('location'),
        cors: response.headers.get('access-control-allow-origin'),
        csp: response.headers.get('content-security-policy'),
      });
      return { response, body, text: body.toString('utf-8') };
    };
    const assertSecurityHeaders = (response, path, expectedCorp = 'same-origin') => {
      for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
        assert.equal(response.headers.get(header), value, `${path}: ${header}`);
      }
      assert.equal(
        response.headers.get('cross-origin-resource-policy'),
        expectedCorp,
        `${path}: cross-origin-resource-policy`,
      );
    };

    const stylesheets = new Set();
    const scripts = new Set();
    const jsonLdByRoute = new Map();

    await t.test('every HTML route answers 200 with the full CSP header and no inline executable code', async () => {
      for (const route of oracle.routes) {
        const { response, text: html } = await probe(route);
        assert.equal(response.status, 200, route);
        assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8', route);
        assert.equal(response.headers.get('access-control-allow-origin'), null, `${route}: unexpected CORS header`);
        // /mis-entidades/ omits it: prefetching would reveal the marked entities.
        const speculationRules = route === '/mis-entidades/' ? null : '"/speculation-rules.json"';
        assert.equal(response.headers.get('speculation-rules'), speculationRules, `${route}: Speculation-Rules header`);
        assertSecurityHeaders(response, route);

        assert.match(html, /^<!DOCTYPE html><html lang="es-PA">/, route);
        assert.ok(!/http-equiv/i.test(html), `${route}: the CSP must travel as an HTTP header, not as a meta element`);
        assert.ok(!/<style\b/i.test(html), `${route}: unexpected style element`);
        assert.ok(!/\sstyle\s*=/i.test(html), `${route}: unexpected inline style attribute`);
        assert.ok(!/\son[a-z]+\s*=/i.test(html), `${route}: unexpected inline event handler`);
        assert.ok(!/(?:src|href|srcset)\s*=\s*["']?\s*data:/i.test(html), `${route}: unexpected data: URI`);

        // Every HTML route loads external progressive scripts under /_astro/ with zero inline JS.
        // The only allowed non-empty <script> elements are inert JSON-LD data blocks with escaped HTML characters.
        const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
        let externalScriptCount = 0;
        const routeJsonLd = [];
        for (const [, attrs, body] of scriptTags) {
          if (/^\s*type="application\/ld\+json"\s*$/.test(attrs)) {
            assert.ok(body.trim().length > 0, `${route}: JSON-LD script block must not be empty`);
            assert.doesNotMatch(body, /[<>]/, `${route}: JSON-LD body must escape "<" and ">"`);
            const parsed = JSON.parse(body);
            assert.equal(parsed['@context'], 'https://schema.org', `${route}: JSON-LD must declare Schema.org context`);
            assert.equal(typeof parsed['@type'], 'string', `${route}: JSON-LD must declare a @type`);
            routeJsonLd.push(parsed);
            continue;
          }
          assert.equal(body.trim(), '', `${route}: inline script content is forbidden under strict CSP`);
          const srcMatch = /\bsrc="([^"]+)"/.exec(attrs);
          assert.ok(srcMatch, `${route}: script tag must load an external file (${attrs})`);
          assert.match(
            srcMatch[1],
            /^\/_astro\/[\w.-]+\.js$/,
            `${route}: script must come from /_astro/ (${srcMatch[1]})`,
          );
          scripts.add(srcMatch[1]);
          externalScriptCount += 1;
        }
        assert.ok(externalScriptCount > 0, `${route}: expected external progressive enhancement scripts`);
        jsonLdByRoute.set(route, routeJsonLd);

        // Astro drops a line break between text and an inline element, which glues two words together.
        const glued = /[\p{L}\p{N},.;:]<(?:a|code|time|strong|em)\b[^>]*>[^<]*/u.exec(html);
        assert.equal(glued, null, `${route}: expected a space before the inline element in "${glued?.[0]}"`);
        const gluedAfter = /<\/(?:a|code|time|strong|em)>[\p{L}\p{N}(][^<]*/u.exec(html);
        assert.equal(gluedAfter, null, `${route}: expected a space after the inline element in "${gluedAfter?.[0]}"`);

        const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(([, href]) => href);
        assert.ok(links.length > 0, `${route}: expected an external stylesheet`);
        for (const href of links) {
          assert.match(href, /^\/_astro\/[\w.-]+\.css$/, `${route}: stylesheets must come from /_astro/`);
          stylesheets.add(href);
        }
      }

      // Structured data coverage matches each page kind.
      assert.deepEqual(
        jsonLdByRoute.get('/').map((item) => item['@type']),
        ['Organization', 'WebSite'],
      );
      const datasetBlocks = jsonLdByRoute.get('/datos/');
      assert.deepEqual(
        datasetBlocks.map((item) => item['@type']),
        ['Dataset'],
      );
      assert.equal(datasetBlocks[0].dateModified, oracle.actualizado);
      assert.deepEqual(
        datasetBlocks[0].distribution.map((item) => item.contentUrl),
        [`${SITE}/datos/incidentes.json`, `${SITE}/datos/incidentes.csv`, `${SITE}/rss.xml`],
      );
      for (const incidente of oracle.incidentes) {
        const route = incidentPath(incidente);
        const blocks = jsonLdByRoute.get(route);
        assert.deepEqual(
          blocks.map((item) => item['@type']),
          ['Report', 'BreadcrumbList'],
          route,
        );
        assert.equal(blocks[0].headline, incidente.titulo, route);
        assert.equal(blocks[0].datePublished, incidente.fecha_publicacion, route);
        assert.equal(blocks[0].dateModified, incidente.fecha_revision, route);
        assert.equal(blocks[0].url, `${SITE}${route}`, route);
        assert.equal(blocks[1].itemListElement.length, 4, route);
      }
      for (const entidad of oracle.entidades) {
        const route = entityPath(entidad);
        const blocks = jsonLdByRoute.get(route);
        assert.deepEqual(
          blocks.map((item) => item['@type']),
          ['BreadcrumbList'],
          route,
        );
        assert.equal(blocks[0].itemListElement.length, 3, route);
      }
      for (const filter of oracle.filters) {
        const blocks = jsonLdByRoute.get(filter.path);
        assert.deepEqual(
          blocks.map((item) => item['@type']),
          ['BreadcrumbList'],
          filter.path,
        );
        assert.equal(blocks[0].itemListElement.length, 3, filter.path);
      }
    });

    await t.test(
      'the stylesheets and scripts under /_astro/ are immutable and load nothing from elsewhere',
      async () => {
        assert.ok(stylesheets.size > 0, 'Expected at least one stylesheet');
        let combinedCss = '';
        const fonts = new Set();
        for (const href of stylesheets) {
          const { response, text: css } = await probe(href);
          assert.equal(response.status, 200, href);
          assert.equal(response.headers.get('content-type'), 'text/css; charset=utf-8', href);
          assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable', href);
          assert.equal(response.headers.get('access-control-allow-origin'), null, `${href}: unexpected CORS header`);
          assert.equal(
            response.headers.get('speculation-rules'),
            null,
            `${href}: CSS asset must omit Speculation-Rules`,
          );
          assertSecurityHeaders(response, href);
          assert.ok(css.length > 0, `${href}: expected a non-empty stylesheet`);
          assert.ok(!/@import/i.test(css), `${href}: unexpected @import`);
          for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]*)/gi)) {
            assert.match(
              url,
              /^\/_astro\/[\w.-]+\.woff2$/,
              `${href}: only the self-hosted typeface may be loaded (${url})`,
            );
            fonts.add(url);
          }
          combinedCss += `\n${css}`;
        }
        assert.match(
          combinedCss,
          /@media\s*\(forced-colors:\s*active\)/,
          'Expected forced-colors support in built CSS',
        );
        assert.match(
          combinedCss,
          /@media\s*\(pointer:\s*coarse\)/,
          'Expected coarse-pointer touch target sizing in built CSS',
        );
        assert.match(
          combinedCss,
          /content:\s*["']\/["']\s*\/\s*["']["']/,
          'Expected empty alt text on breadcrumb slash separator',
        );
        assert.equal(fonts.size, 1, 'Expected one self-hosted typeface file');
        for (const href of fonts) {
          const { response } = await probe(href);
          assert.equal(response.status, 200, href);
          assert.equal(response.headers.get('content-type'), 'font/woff2', href);
          assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable', href);
          assert.equal(response.headers.get('access-control-allow-origin'), null, `${href}: unexpected CORS header`);
          assertSecurityHeaders(response, href);
        }
        assert.ok(scripts.size > 0, 'Expected at least one external search script');
        for (const src of scripts) {
          const { response, text: js } = await probe(src);
          assert.equal(response.status, 200, src);
          assert.match(response.headers.get('content-type') ?? '', /(?:text|application)\/javascript/i, src);
          assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable', src);
          assert.equal(response.headers.get('access-control-allow-origin'), null, `${src}: unexpected CORS header`);
          assertSecurityHeaders(response, src);
          assert.ok(js.length > 0, `${src}: expected a non-empty script`);
        }
      },
    );

    await t.test(
      'the sitemap lists exactly the public routes with catalog lastmod, and robots.txt, OG image, and favicons are served',
      async () => {
        const index = await probe('/sitemap-index.xml');
        assert.equal(index.response.status, 200);
        assert.equal(index.response.headers.get('content-type'), 'application/xml');
        assert.deepEqual(sitemapUrls(index.text), [`${SITE}/sitemap-0.xml`]);
        assert.ok(
          index.text.includes(`<lastmod>${oracle.actualizado}T00:00:00.000Z</lastmod>`),
          `Expected sitemap-index.xml to stamp the latest catalog revision (${oracle.actualizado})`,
        );

        const sitemap = await probe('/sitemap-0.xml');
        assert.equal(sitemap.response.status, 200);
        assert.equal(sitemap.response.headers.get('content-type'), 'application/xml');
        assert.deepEqual(sorted(sitemapUrls(sitemap.text)), sorted(oracle.routes.map((route) => `${SITE}${route}`)));
        assert.ok(!sitemap.text.includes('404'), 'Expected the 404 page to stay out of the sitemap');

        const entries = sitemapEntries(sitemap.text);
        const isoStamp = (date) => `${date}T00:00:00.000Z`;
        for (const route of ['/', '/incidentes/', '/entidades/', '/datos/', '/sectores/']) {
          assert.equal(entries.get(`${SITE}${route}`), isoStamp(oracle.actualizado), `${route}: sitemap lastmod`);
        }
        for (const route of ['/criterios/', '/declaracion/', '/que-hacer/', '/para-entidades/', '/mis-entidades/']) {
          assert.equal(entries.get(`${SITE}${route}`), undefined, `${route}: static page must omit sitemap lastmod`);
        }
        for (const incidente of oracle.incidentes) {
          const route = incidentPath(incidente);
          assert.equal(entries.get(`${SITE}${route}`), isoStamp(incidente.fecha_revision), `${route}: sitemap lastmod`);
        }
        for (const entidad of oracle.entidades) {
          const route = entityPath(entidad);
          const latest = oracle
            .incidentesDe(entidad)
            .map((item) => item.fecha_revision)
            .sort()
            .at(-1);
          assert.equal(
            entries.get(`${SITE}${route}`),
            latest ? isoStamp(latest) : undefined,
            `${route}: sitemap lastmod`,
          );
        }
        for (const filter of [...oracle.filters, ...oracle.sectors]) {
          const latest = oracle.incidentes
            .filter(filter.matches)
            .map((item) => item.fecha_revision)
            .sort()
            .at(-1);
          assert.equal(
            entries.get(`${SITE}${filter.path}`),
            latest ? isoStamp(latest) : undefined,
            `${filter.path}: sitemap lastmod`,
          );
        }

        const robots = await probe('/robots.txt');
        assert.equal(robots.response.status, 200);
        assert.equal(robots.response.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.deepEqual(linesOf(robots.text), ['User-agent: *', 'Allow: /', `Sitemap: ${SITE}/sitemap-index.xml`]);

        const svg = await probe('/favicon.svg');
        assert.equal(svg.response.status, 200);
        assert.equal(svg.response.headers.get('content-type'), 'image/svg+xml');
        assert.equal(svg.response.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800');
        assert.match(svg.text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
        assert.ok(
          !/<script|\son[a-z]+\s*=|href\s*=|url\(|<style|\sstyle\s*=/i.test(svg.text),
          'Expected a self-contained favicon.svg',
        );

        const ico = await probe('/favicon.ico');
        assert.equal(ico.response.status, 200);
        assert.equal(ico.response.headers.get('content-type'), 'image/vnd.microsoft.icon');
        assert.equal(ico.response.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800');
        // ICONDIR: reserved 0, type 1 (icon), then the number of images.
        assert.deepEqual([...ico.body.subarray(0, 4)], [0, 0, 1, 0]);
        assert.ok(ico.body.readUInt16LE(4) >= 1, 'Expected at least one image in favicon.ico');

        const manifest = await probe('/site.webmanifest');
        assert.equal(manifest.response.status, 200);
        assert.equal(manifest.response.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
        assert.equal(
          manifest.response.headers.get('cache-control'),
          'public, max-age=86400, stale-while-revalidate=604800',
        );
        assert.equal(manifest.response.headers.get('speculation-rules'), null);
        const app = JSON.parse(manifest.text);
        assert.deepEqual(
          [app.name, app.lang, app.id, app.start_url, app.scope, app.display],
          ['Esclusas', 'es-PA', '/', '/', '/', 'standalone'],
        );
        assert.deepEqual(
          app.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`),
          ['192x192 any', '512x512 any', '512x512 maskable'],
        );
        for (const { src, sizes } of [...app.icons, { src: '/icons/apple-touch-icon.png', sizes: '180x180' }]) {
          const icon = await probe(src);
          assert.equal(icon.response.status, 200, src);
          assert.equal(icon.response.headers.get('content-type'), 'image/png', src);
          assert.equal(icon.response.headers.get('speculation-rules'), null, src);
          assert.equal(`${icon.body.readUInt32BE(16)}x${icon.body.readUInt32BE(20)}`, sizes, src);
        }

        const ogImage = await probe('/og-image.png');
        assert.equal(ogImage.response.status, 200);
        assert.equal(ogImage.response.headers.get('content-type'), 'image/png');
        assert.equal(
          ogImage.response.headers.get('cache-control'),
          'public, max-age=86400, stale-while-revalidate=604800',
        );
        assertSecurityHeaders(ogImage.response, '/og-image.png', 'cross-origin');
        assert.deepEqual([...ogImage.body.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        assert.equal(ogImage.body.readUInt32BE(16), 1200, 'Expected 1200px OG image width');
        assert.equal(ogImage.body.readUInt32BE(20), 630, 'Expected 630px OG image height');

        const specRules = await probe('/speculation-rules.json');
        assert.equal(specRules.response.status, 200);
        assert.equal(
          specRules.response.headers.get('content-type'),
          'application/speculationrules+json; charset=utf-8',
        );
        assert.equal(
          specRules.response.headers.get('cache-control'),
          'public, max-age=86400, stale-while-revalidate=604800',
        );
        assert.equal(specRules.response.headers.get('speculation-rules'), null);
        assert.ok(
          Array.isArray(JSON.parse(specRules.text).prefetch),
          'Expected prefetch rules in /speculation-rules.json',
        );

        for (const file of [index, sitemap, robots, svg, ico, ogImage, specRules]) {
          assert.equal(file.response.headers.get('access-control-allow-origin'), null);
          assert.equal(
            file.response.headers.get('speculation-rules'),
            null,
            `${file.response.url}: non-HTML asset must omit Speculation-Rules`,
          );
        }
      },
    );

    await t.test(
      'a path without its trailing slash redirects, and an unknown path gets the noindex 404 page',
      async () => {
        for (const route of [
          '/incidentes/',
          '/entidades/',
          incidentPath(oracle.incidentes[0]),
          oracle.filters[0].path,
        ]) {
          const { response } = await probe(route.slice(0, -1));
          assert.equal(response.status, 307, route);
          assert.equal(response.headers.get('location'), route);
        }

        for (const path of ['/ruta-inexistente/', '/incidente/2026-01-no-existe/', '/incidentes/riesgo/extremo/']) {
          const { response, text: html } = await probe(path);
          assert.equal(response.status, 404, path);
          assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8', path);
          assertSecurityHeaders(response, path);
          assert.match(html, /<meta name="robots" content="noindex">/, path);
          assert.ok(!html.includes('rel="canonical"'), `${path}: a page that is not found has no canonical address`);
          assert.ok(!html.includes('application/ld+json'), `${path}: a 404 page must not emit structured data`);
          assert.match(html, /<link rel="stylesheet" href="\/_astro\/[\w.-]+\.css">/, path);
          assert.ok(html.includes('href="/"'), `${path}: expected a way back to the home page`);
        }
      },
    );

    await t.test('CORS stays strictly on the data and feed files', async () => {
      for (const file of DATA_FILES) {
        const { response } = await probe(file);
        assert.equal(response.status, 200, file);
        assert.equal(response.headers.get('access-control-allow-origin'), '*', file);
        assert.equal(
          response.headers.get('speculation-rules'),
          null,
          `${file}: machine files must omit Speculation-Rules`,
        );
        assertSecurityHeaders(response, file, 'cross-origin');
      }
      const withCors = headerRecords.filter((record) => record.cors !== null).map((record) => record.path);
      assert.deepEqual(sorted(withCors), sorted(DATA_FILES));
      writeArtifact('headers.json', { csp: CSP, responses: headerRecords }, baseUrl);
    });

    await t.test('the default worker stays assets-only', () => {
      const workerDir = join(dir, WORKER_DIR);
      assert.deepEqual(readdirSync(workerDir).sort(), ['assets', 'worker.config.json']);
      const config = JSON.parse(readFileSync(join(workerDir, 'worker.config.json'), 'utf-8'));
      assert.equal(config.entrypoint, undefined);
      assert.equal(config.main, undefined);
      assert.equal(config.assets.runWorkerFirst, false);
      assert.equal(config.assets.htmlHandling, 'auto-trailing-slash');
      assert.equal(config.assets.notFoundHandling, '404-page');
      assert.deepEqual(Object.keys(config.env), ['ASSETS']);
      const builtScripts = readdirSync(assets, { recursive: true })
        .map(String)
        .filter((file) => /\.m?js$/.test(file));
      assert.ok(builtScripts.length > 0, 'Expected the progressive search bundle under _astro/');
      for (const script of builtScripts) {
        assert.match(script, /^_astro\/[\w.-]+\.js$/, `Unexpected script outside _astro/: ${script}`);
      }
    });

    browser = await chromium.launch();

    const hrefsOf = (locator) => locator.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    const textOf = async (locator) => (await locator.innerText()).trim();
    /** The text of a node in document order, as a screen reader announces it: no layout, no CSS casing. */
    const spokenTextOf = async (locator) => (await locator.textContent()).replace(/\s+/g, ' ').trim();
    /** True when a sighted reader can see the text: innerText also returns clipped, screen-reader-only text. */
    const showsText = async (scope, text) => {
      const match = scope.getByText(text, { exact: true });
      if ((await match.count()) !== 1) return false;
      const box = await match.boundingBox();
      return Boolean(box && box.width > 20 && box.height > 10);
    };
    const open = async (page, path) => {
      const response = await page.goto(`${baseUrl}${path}`, { waitUntil: 'load' });
      assert.equal(response.status(), 200, path);
    };
    /** Contrast of a color of each match against the deep water of the header, the hero, and the footer. WCAG 1.4.11 asks for 3. */
    const contrastsOnWater = (page, selector, property, ground = '.site-footer') =>
      page.evaluate(
        ([target, name, under]) => {
          const luminance = (color) => {
            const [r, g, b] = color
              .match(/[\d.]+/g)
              .map((channel) => channel / 255)
              .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const water = luminance(getComputedStyle(document.querySelector(under)).backgroundColor);
          return [...document.querySelectorAll(target)].map((element) => {
            const ink = luminance(getComputedStyle(element)[name]);
            return (Math.max(ink, water) + 0.05) / (Math.min(ink, water) + 0.05);
          });
        },
        [selector, property, ground],
      );
    /** Addresses of the entries that a page lists, in order. */
    const listedIncidents = (page) => hrefsOf(page.locator('main article :is(h2, h3) a'));

    const noScript = await browser.newContext({ javaScriptEnabled: false });
    const page = await noScript.newPage();

    await t.test(
      'without JavaScript, every page renders inside the layout and every internal link answers 200',
      async () => {
        /** The local path of an internal link, or null for a link that leaves the site. */
        const internalPath = (href, from) => {
          const url = new URL(href, `${SITE}${from}`);
          if (url.origin !== SITE) return null;
          return `${url.pathname}${url.search}`;
        };

        const linked = new Map([['/', 'text/html; charset=utf-8']]);
        const queue = ['/'];
        const rendered = [];
        const titles = new Map();
        let externalLinks = 0;

        while (queue.length > 0) {
          const route = queue.shift();
          await open(page, route);
          rendered.push(route);

          // Layout.
          assert.equal(await page.locator('html').getAttribute('lang'), 'es-PA', route);
          assert.equal(await page.locator('h1').count(), 1, `${route}: expected exactly one h1`);
          const headingLevels = await page
            .locator('h1, h2, h3, h4, h5, h6')
            .evaluateAll((nodes) => nodes.map((node) => Number(node.tagName.slice(1))));
          for (let i = 1; i < headingLevels.length; i++) {
            assert.ok(
              headingLevels[i] <= headingLevels[i - 1] + 1,
              `${route}: heading hierarchy skipped from h${headingLevels[i - 1]} to h${headingLevels[i]} (${headingLevels.join(',')})`,
            );
          }
          assert.equal(await page.locator('main#contenido').count(), 1, `${route}: expected one main landmark`);
          assert.equal(
            await page.locator('main#contenido').getAttribute('tabindex'),
            '-1',
            `${route}: main skip target should be programmatically focusable`,
          );
          assert.equal(
            await page.locator('body a').first().getAttribute('href'),
            '#contenido',
            `${route}: expected the skip link first`,
          );
          const navigation = await hrefsOf(page.getByRole('navigation', { name: 'Principal' }).locator('a'));
          for (const section of MAIN_SECTIONS)
            assert.ok(navigation.includes(section), `${route}: expected ${section} in the main navigation`);
          const footer = page.locator('body > footer');
          const footerLinks = await hrefsOf(footer.locator('a'));
          for (const link of FOOTER_LINKS)
            assert.ok(footerLinks.includes(link), `${route}: expected ${link} in the footer`);
          assert.deepEqual(
            sorted(await hrefsOf(footer.locator('a:has(svg[aria-hidden="true"] path)'))),
            sorted(SISTER_REGISTERS),
            `${route}: expected a flag on every sister register`,
          );
          const footerText = await textOf(footer);
          for (const license of ['MIT', 'CC BY 4.0'])
            assert.ok(footerText.includes(license), `${route}: expected ${license} in the footer`);

          // Spanish copy uses parentheses and bold, never dashes or angle quotes.
          assert.doesNotMatch(await page.locator('body').textContent(), /[«»—–]/, route);

          // Metadata.
          const title = await page.title();
          assert.ok(title.includes('Esclusas'), `${route}: expected the site name in the title "${title}"`);
          assert.equal(titles.get(title), undefined, `${route}: the title "${title}" repeats ${titles.get(title)}`);
          titles.set(title, route);
          const meta = (selector, attribute = 'content') => page.locator(`head ${selector}`).getAttribute(attribute);
          const description = await meta('meta[name="description"]');
          assert.ok(description.length >= 50, `${route}: expected a meaningful description`);
          assert.equal(await meta('link[rel="canonical"]', 'href'), `${SITE}${route}`, route);
          assert.equal(await meta('meta[property="og:url"]'), `${SITE}${route}`, route);
          assert.equal(
            await meta('meta[property="og:type"]'),
            route.startsWith('/incidente/') ? 'article' : 'website',
            route,
          );
          assert.equal(await meta('meta[property="og:description"]'), description, route);
          assert.equal(await meta('meta[property="og:title"]'), title, route);
          assert.equal(await meta('meta[property="og:locale"]'), 'es_PA', route);
          assert.equal(await meta('meta[property="og:site_name"]'), 'Esclusas', route);
          assert.equal(await meta('meta[property="og:image"]'), `${SITE}/og-image.png`, route);
          assert.equal(await meta('meta[property="og:image:type"]'), 'image/png', route);
          assert.equal(await meta('meta[property="og:image:width"]'), '1200', route);
          assert.equal(await meta('meta[property="og:image:height"]'), '630', route);
          const ogImageAlt = await meta('meta[property="og:image:alt"]');
          assert.ok(ogImageAlt && ogImageAlt.length >= 20, `${route}: expected a descriptive og:image:alt`);
          assert.doesNotMatch(ogImageAlt, /[«»\u2014\u2013]/, route);
          assert.equal(await meta('meta[name="twitter:card"]'), 'summary_large_image', route);
          assert.equal(await meta('meta[name="twitter:title"]'), title, route);
          assert.equal(await meta('meta[name="twitter:description"]'), description, route);
          assert.equal(await meta('meta[name="twitter:image"]'), `${SITE}/og-image.png`, route);
          assert.equal(await meta('meta[name="twitter:image:alt"]'), ogImageAlt, route);
          assert.equal(await meta('meta[name="color-scheme"]'), 'light dark', route);
          assert.equal(await meta('meta[name="text-scale"]'), 'scale', route);
          assert.equal(await meta('link[rel="alternate"][type="application/rss+xml"]', 'href'), '/rss.xml', route);
          assert.deepEqual(
            sorted(await hrefsOf(page.locator('head link[rel="icon"]'))),
            ['/favicon.ico?v=2', '/favicon.svg?v=2'],
            route,
          );
          assert.equal(
            await page.locator('head meta[name="robots"]').count(),
            0,
            `${route}: a public page must stay indexable`,
          );

          // Links.
          for (const href of await hrefsOf(page.locator('a[href], link[href]'))) {
            if (href.startsWith('mailto:')) continue;
            const target = internalPath(href, route);
            if (target === null) {
              externalLinks += 1;
              continue;
            }
            if (linked.has(target)) continue;
            const response = await get(target);
            await response.arrayBuffer();
            assert.equal(response.status, 200, `${route} links to ${href}`);
            const contentType = response.headers.get('content-type');
            linked.set(target, contentType);
            if (contentType.startsWith('text/html')) queue.push(target);
          }
        }

        // Every route is reachable by links from the home page, and nothing else is.
        assert.deepEqual(sorted(rendered), sorted(oracle.routes));
        for (const file of [
          ...DATA_FILES,
          '/favicon.ico?v=2',
          '/favicon.svg?v=2',
          '/icons/apple-touch-icon.png',
          '/site.webmanifest',
          ...stylesheets,
        ]) {
          assert.ok(linked.has(file), `Expected a link to ${file}`);
        }
        assert.ok(externalLinks > 0, 'Expected the crawl to meet the external source links and leave them alone');
      },
    );

    await t.test('Chromium accepts the site as an installable app', async () => {
      const cdp = await page.context().newCDPSession(page);
      await open(page, '/');
      const { url, errors } = await cdp.send('Page.getAppManifest');
      assert.equal(new URL(url).pathname, '/site.webmanifest');
      assert.deepEqual(errors, []);
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      assert.deepEqual(
        // A test context is private browsing, where no site can be installed.
        installabilityErrors.map(({ errorId }) => errorId).filter((id) => id !== 'in-incognito'),
        [],
      );
      await cdp.detach();
    });

    await t.test('every visitor reads the site in its own typeface, not in a font of the device', async () => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      for (const route of ['/', '/entidades/', incidentPath(oracle.incidentes[0]), '/criterios/', '/datos/']) {
        await open(page, route);
        const preloads = await page
          .locator('head link[rel="preload"][as="font"]')
          .evaluateAll((links) => links.map((link) => link.href));
        await page.evaluate(() => document.fonts.ready);
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
          nodeId: root.nodeId,
          selector: ':is(header, main, footer) :is(h1, h2, h3, p, li, dt, dd, th, td, summary):not(:has(code))',
        });
        const used = new Set();
        for (const nodeId of nodeIds) {
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
          for (const { familyName, isCustomFont } of fonts)
            used.add(isCustomFont ? familyName : `${familyName} (device)`);
        }
        assert.deepEqual([...used], ['Radio Canada'], `${route}: typefaces in use`);
        // The preloaded file must be the one that the stylesheet asks for, or the browser downloads two.
        const downloads = await page.evaluate(() =>
          performance
            .getEntriesByType('resource')
            .map(({ name }) => name)
            .filter((name) => name.endsWith('.woff2')),
        );
        assert.equal(preloads.length, 1, `${route}: expected one font preload`);
        assert.deepEqual([...new Set(downloads)], preloads, `${route}: font downloads`);
      }
      await cdp.detach();
    });

    await t.test(
      'without JavaScript, the home page hides the search form and shows the latest incidents before the riskiest entities',
      async () => {
        await open(page, '/');
        assert.equal(
          await page.locator('[data-search-form]').isVisible(),
          false,
          'Search form stays hidden without JavaScript',
        );
        assert.deepEqual(await listedIncidents(page), oracle.incidentes.slice(0, HOME_LATEST_LIMIT).map(incidentPath));
        const links = await hrefsOf(page.locator('main a'));
        assert.ok(links.includes('/incidentes/'), 'Expected a link to the complete list');
        assert.ok(links.includes('/entidades/'), 'Expected a link to the entity directory');
        assert.deepEqual(await page.locator('main h2').allInnerTexts(), [
          'Incidentes recientes',
          'Panorama en cifras',
          'Entidades con mayor riesgo',
        ]);
        assert.deepEqual(await hrefsOf(page.locator('main tbody th a')), [
          '/entidad/autoridad-tramites-ficticia/',
          '/entidad/clinica-bahia-azul/',
          '/entidad/globex-datos/',
          '/entidad/municipio-rio-claro/',
        ]);
      },
    );

    await t.test(
      'without JavaScript, /incidentes/ lists every incident newest first and each filter lists its matches',
      async () => {
        await open(page, '/incidentes/');
        assert.deepEqual(await listedIncidents(page), oracle.incidentes.map(incidentPath));
        const filterNavigation = page.getByRole('navigation', { name: 'Filtros del registro' });
        assert.deepEqual(
          sorted(await hrefsOf(filterNavigation.locator('a'))),
          sorted(oracle.filters.map((filter) => filter.path)),
        );

        // Each row shows the date, the entity, what happened, the exposed data, the risk, and the status when not confirmed.
        for (const incidente of oracle.incidentes) {
          const entidad = oracle.entidadOf(incidente);
          const entry = page.locator(`main article:has(:is(h2, h3) a[href="${incidentPath(incidente)}"])`);
          const text = await textOf(entry);
          const spoken = await spokenTextOf(entry);
          assert.ok(text.includes(entidad.nombre), `${incidente.id}: expected "${entidad.nombre}" in its row`);
          assert.ok(
            spoken.includes(`${entidad.nombre}: ${incidente.titulo}`),
            `${incidente.id}: expected the entity and the title, separated, in spoken row text ("${spoken}")`,
          );
          assert.equal(
            await showsText(entry, incidente.titulo),
            true,
            `${incidente.id}: expected "${incidente.titulo}" visible in its row`,
          );
          assert.ok(
            spoken.includes(ESTADO_TEXT[incidente.estado]),
            `${incidente.id}: expected "${ESTADO_TEXT[incidente.estado]}" in spoken row text`,
          );
          for (const dato of incidente.datos_expuestos) {
            const expected = DATO_TEXT[dato].toLowerCase();
            assert.ok(
              text.toLowerCase().includes(expected),
              `${incidente.id}: expected the exposed data "${expected}" in its entry`,
            );
          }
          assert.ok(
            spoken.includes(RIESGO_TEXT[incidente.riesgo]),
            `${incidente.id}: expected "${RIESGO_TEXT[incidente.riesgo]}" in "${spoken}"`,
          );
          assert.equal(await entry.locator(`time[datetime="${incidente.fecha_publicacion}"]`).count(), 1, incidente.id);
        }
        // Literal expectations for the values that a timeline row formats (year sits on the axis ruler above).
        const row = await textOf(
          page.locator('main article:has(:is(h2, h3) a[href="/incidente/2024-06-autoridad-tramites-expedientes/"])'),
        );
        for (const expected of ['12 jun', 'Cédula y datos de contacto', 'Crítico']) {
          assert.ok(row.includes(expected), `Expected "${expected}" in the formatted row "${row}"`);
        }

        // The filters wait in a native disclosure: closed on load, and it opens with no JavaScript in the page.
        const disclosure = filterNavigation.locator('details');
        assert.equal(await disclosure.count(), 1);
        assert.equal(await textOf(disclosure.locator('summary')), 'Filtros');
        const firstFilter = filterNavigation.locator(`a[href="${oracle.filters[0].path}"]`);
        assert.equal(await firstFilter.isVisible(), false, 'Expected the filter tray to start closed');
        await disclosure.locator('summary').click();
        assert.equal(await firstFilter.isVisible(), true, 'Expected the filter tray to open');
        const tray = await textOf(disclosure);
        for (const group of ['Año', 'Nivel de riesgo', 'Tipo de entidad', 'Dato expuesto']) {
          assert.ok(tray.includes(group), `Expected the filter group "${group}" in the tray`);
        }

        const empty = [];
        for (const filter of oracle.filters) {
          const matches = oracle.incidentes.filter(filter.matches);
          await open(page, filter.path);
          assert.deepEqual(await listedIncidents(page), matches.map(incidentPath), filter.path);
          // The filter navigation marks the page that is open and announces the same count that the page lists.
          const navigation = page.getByRole('navigation', { name: 'Filtros del registro' });
          const current = navigation.locator('[aria-current="page"]');
          assert.equal(await current.getAttribute('href'), filter.path);
          const option = await spokenTextOf(current.locator('xpath=..'));
          assert.match(
            option,
            new RegExp(`\\s${matches.length}$`),
            `${filter.path}: expected its count in "${option}"`,
          );
          // Beside the "Filtros" control, one link leads back to the complete list.
          assert.equal(await textOf(navigation.locator('a[href="/incidentes/"]')), 'Ver todos', filter.path);
          if (matches.length === 0) {
            empty.push(filter.path);
            assert.ok(
              (await textOf(page.locator('main'))).includes('Ningún incidente'),
              `${filter.path}: expected an empty state`,
            );
          }
        }
        // Nothing says that data was exposed when the scope is unknown, so its page must not claim it.
        await open(page, '/incidentes/dato/por-confirmar/');
        assert.match(await textOf(page.locator('h1')), /^Incidentes con alcance por confirmar/);
        assert.deepEqual(
          empty,
          ['/incidentes/dato/biometricos/'],
          'The fixtures leave exactly this filter without incidents',
        );
      },
    );

    await t.test(
      'without JavaScript, each sector lists its incidents, and the guide answers for every exposed data category',
      async () => {
        await open(page, '/sectores/');
        assert.deepEqual(
          sorted((await hrefsOf(page.locator('main a'))).filter((href) => href.startsWith('/sectores/'))),
          sorted(oracle.sectors.map((sector) => sector.path)),
        );
        // Each row draws its incidents by risk, on one scale for all the sectors.
        const rows = await page.locator('[data-sector]').evaluateAll((items) =>
          items.map((item) => ({
            path: item.querySelector('a').getAttribute('href'),
            width: parseFloat(item.querySelector('[data-mark]')?.getAttribute('width') ?? '0'),
            risks: [...item.querySelectorAll('[data-risk]')].map((segment) => [
              segment.dataset.risk,
              Math.round(parseFloat(segment.getAttribute('width'))),
            ]),
          })),
        );
        const incidentsOf = (path) =>
          oracle.incidentes.filter(oracle.sectors.find((sector) => sector.path === path).matches);
        const largest = Math.max(...rows.map(({ path }) => incidentsOf(path).length));
        for (const { path, width, risks } of rows) {
          const incidents = incidentsOf(path);
          assert.ok(
            Math.abs(width - (incidents.length / largest) * 100) < 0.01,
            `${path}: a bar of ${width}% for ${incidents.length} of ${largest}`,
          );
          const expected = Object.keys(RIESGO_TEXT)
            .map((riesgo) => [riesgo, incidents.filter((incidente) => incidente.riesgo === riesgo).length])
            .filter(([, count]) => count > 0)
            .map(([riesgo, count]) => [riesgo, Math.round((count / incidents.length) * 100)]);
          assert.deepEqual(risks, expected, `${path}: risk levels`);
        }
        for (const sector of oracle.sectors) {
          await open(page, sector.path);
          assert.deepEqual(
            await listedIncidents(page),
            oracle.incidentes.filter(sector.matches).map(incidentPath),
            sector.path,
          );
        }
        await open(page, '/que-hacer/');
        // Article 37 of the Decreto Ejecutivo 285 de 2021 lists five things that a breach notice must say.
        assert.equal(await page.locator('#aviso ol > li').count(), 5, 'Expected the five points of a breach notice');
        assert.ok(
          (await hrefsOf(page.getByRole('navigation', { name: 'En esta página' }).locator('a'))).includes('#aviso'),
        );
        for (const dato of Object.keys(DATO_TEXT))
          assert.equal(await page.locator(`[id="${dato}"]`).count(), 1, `Expected advice for ${dato}`);
      },
    );

    await t.test('the report of a year draws each incident once, in its month and with its risk', async () => {
      const report = await noScript.newPage();
      await report.setContent(reportHtml);
      const months = await report
        .locator('[data-month]')
        .evaluateAll((columns) =>
          columns.map((column) =>
            [...column.querySelectorAll('a[data-unit]')].map(
              (unit) => `${unit.getAttribute('href')} ${unit.dataset.risk}`,
            ),
          ),
        );
      const year = [
        ...oracle.incidentes.filter(({ fecha_publicacion }) => fecha_publicacion.startsWith('2025')),
        ...['04', '05'].map((month) => ({
          id: `2025-${month}-clinica-bahia-azul-copia`,
          fecha_publicacion: `2025-${month}-20`,
          riesgo: oracle.incidentes.find(({ id }) => id === '2025-02-clinica-bahia-azul-ransomware').riesgo,
        })),
      ];
      assert.equal(months.length, 12);
      months.forEach((units, index) => {
        const expected = year
          .filter(({ fecha_publicacion }) => Number(fecha_publicacion.slice(5, 7)) === index + 1)
          .map((incidente) => `${incidentPath(incidente)} ${incidente.riesgo}`);
        assert.deepEqual(sorted(units), sorted(expected), `month ${index + 1}`);
      });
      // The page used to repeat the whole register under its figures.
      assert.equal(await report.locator('main article').count(), 0);
      const followed = await report
        .locator('[data-follow-up]')
        .evaluateAll((rows) =>
          rows.map((row) => [
            row.querySelectorAll('[data-square]').length,
            row.querySelectorAll('[data-square="si"]').length,
            row.querySelector('[data-figure]').textContent.trim(),
          ]),
        );
      // Investigation, sanction and notice, over the two incidents with a follow-up.
      assert.deepEqual(followed, [
        [2, 1, '1 de 2'],
        [2, 0, '0 de 2'],
        [2, 1, '1 de 2'],
      ]);
      await report.close();
    });

    await t.test(
      'without JavaScript, the guide for entities lists what articles 37 and 38 of the decree require',
      async () => {
        await open(page, '/para-entidades/');
        assert.equal(await page.locator('[data-notice-points] > li').count(), 5, 'Article 37: contents of the notice');
        assert.equal(await page.locator('[data-record-points] > li').count(), 4, 'Article 38: contents of the record');
      },
    );

    await t.test('without JavaScript, each incident page shows the complete record', async () => {
      for (const incidente of oracle.incidentes) {
        const route = incidentPath(incidente);
        const entidad = oracle.entidadOf(incidente);
        await open(page, route);
        const main = page.locator('main');
        const text = await textOf(main);

        assert.equal(await textOf(page.locator('h1')), incidente.titulo);
        const breadcrumbLinks = await hrefsOf(page.getByRole('navigation', { name: 'Ruta' }).locator('a'));
        assert.deepEqual(
          breadcrumbLinks,
          ['/', '/incidentes/', entityPath(entidad)],
          `${route}: hierarchical breadcrumb`,
        );
        assert.equal(
          await main.locator('.incident-entity-link .entity-logo img').count(),
          1,
          `${route}: entity logo in incident header`,
        );
        assert.ok(
          (await textOf(main.locator(`a[href="${entityPath(entidad)}"]`).first())).includes(entidad.nombre),
          route,
        );
        for (const expected of [
          incidente.resumen,
          ESTADO_TEXT[incidente.estado],
          RIESGO_TEXT[incidente.riesgo],
          TIPO_INCIDENTE_TEXT[incidente.tipo_incidente],
          ...incidente.datos_expuestos.map((dato) => DATO_TEXT[dato]),
          ...(incidente.datos_expuestos_detalle ? [incidente.datos_expuestos_detalle] : []),
          ...(incidente.alcance_panama ? [incidente.alcance_panama] : []),
          ...(typeof incidente.personas_afectadas === 'string' ? [incidente.personas_afectadas] : []),
        ]) {
          assert.ok(text.includes(expected), `${route}: expected "${expected}"`);
        }
        assert.equal(text.includes('Alcance en Panamá'), Boolean(incidente.alcance_panama), `${route}: alcance_panama`);
        for (const dato of incidente.datos_expuestos) {
          assert.equal(
            await main.locator(`a[href="/incidentes/dato/${filterSlug(dato)}/"]`).count(),
            1,
            `${route}: link to ${dato}`,
          );
        }

        // In the long texts, each line is a paragraph and each run of "- " lines is one real list.
        for (const [field, heading] of [
          ['hechos', 'Hechos'],
          ['respuesta_entidad', 'Respuesta de la entidad'],
          ['recomendaciones', 'Recomendaciones'],
        ]) {
          const section = main.locator('section', { has: page.getByRole('heading', { name: heading, exact: true }) });
          const blocks = await section.locator(':scope > :is(p, ul)').evaluateAll((elements) =>
            elements.map((element) => {
              const { top, bottom } = element.getBoundingClientRect();
              const texts = element.matches('ul')
                ? [...element.children].map((item) => item.innerText.trim())
                : element.innerText.trim();
              return { texts, top, bottom };
            }),
          );
          const expected = [];
          for (const line of linesOf(incidente[field])) {
            if (!line.startsWith('- ')) expected.push(line);
            else if (Array.isArray(expected.at(-1))) expected.at(-1).push(line.slice(2));
            else expected.push([line.slice(2)]);
          }
          assert.deepEqual(
            blocks.map(({ texts }) => texts),
            expected,
            `${route}: ${field}`,
          );
          for (const [index, block] of blocks.slice(1).entries()) {
            assert.ok(block.top - blocks[index].bottom >= 8, `${route}: expected space between the blocks of ${field}`);
          }
        }

        // Timeline.
        for (const fecha of [incidente.fecha_incidente, incidente.fecha_publicacion, incidente.fecha_revision].filter(
          Boolean,
        )) {
          assert.ok(
            (await main.locator(`time[datetime="${fecha}"]`).count()) >= 1,
            `${route}: expected the date ${fecha}`,
          );
        }
        assert.equal(
          text.includes('Fecha del incidente'),
          Boolean(incidente.fecha_incidente),
          `${route}: fecha_incidente`,
        );

        // Sources, in their order, each followed by its archived copy when it has one.
        const external = (await hrefsOf(main.locator('a[href]'))).filter((href) => /^https?:/.test(href));
        assert.deepEqual(
          external,
          incidente.fuentes.flatMap((fuente) => (fuente.url_archivo ? [fuente.url, fuente.url_archivo] : [fuente.url])),
          route,
        );
        for (const fuente of incidente.fuentes) {
          for (const expected of [fuente.titulo, fuente.medio])
            assert.ok(text.includes(expected), `${route}: expected "${expected}"`);
          assert.ok(
            (await main.locator(`time[datetime="${fuente.fecha}"]`).count()) >= 1,
            `${route}: source date ${fuente.fecha}`,
          );
        }

        // Incident timeline is separated from record revision/modifications history.
        const headings = await main.locator('h2').allInnerTexts();
        for (const heading of [
          'Cronología',
          'Hechos',
          'Respuesta de la entidad',
          'Recomendaciones',
          'Fuentes',
          'Historial de la ficha',
        ]) {
          assert.ok(headings.includes(heading), `${route}: expected the section "${heading}"`);
        }
        assert.deepEqual(
          headings.slice(0, 2),
          ['Ficha del incidente', 'Recomendaciones'],
          `${route}: what an affected person can do must follow the key facts`,
        );
        const hasLetter = incidente.estado !== 'desmentido' && entidad.tipo !== 'multinacional';
        assert.equal(headings.includes('Preguntar a la entidad'), hasLetter, `${route}: letter to the entity`);
        if (hasLetter) {
          const letter = main.locator('#carta-entidad');
          assert.equal(await letter.isVisible(), false, `${route}: expected the letter closed`);
          await main.locator('details:has(#carta-entidad) summary').click();
          assert.ok((await textOf(letter)).includes(`en ${entidad.nombre}:`), `${route}: letter for ${entidad.nombre}`);
        }
        const chronoSection = await textOf(main.locator('section:has(> h2:text-is("Cronología"))'));
        assert.ok(
          !chronoSection.includes('Última revisión editorial'),
          `${route}: revision date must live in Historial de la ficha, not Cronología`,
        );
        const historySection = await textOf(main.locator('section:has(> h2:text-is("Historial de la ficha"))'));
        assert.ok(
          historySection.includes('Última revisión editorial'),
          `${route}: expected revision date in Historial de la ficha`,
        );
        for (const correccion of incidente.correcciones ?? []) {
          assert.ok(
            historySection.includes(correccion.descripcion),
            `${route}: expected the correction "${correccion.descripcion}" in Historial de la ficha`,
          );
          assert.ok(
            (await main.locator(`time[datetime="${correccion.fecha}"]`).count()) >= 1,
            `${route}: correction date`,
          );
        }
        // Developments, each one tied to its source, and the follow-up status.
        for (const evento of incidente.eventos ?? []) {
          assert.ok(
            chronoSection.includes(evento.descripcion),
            `${route}: expected the development "${evento.descripcion}"`,
          );
          const position = incidente.fuentes.findIndex((fuente) => fuente.url === evento.fuente) + 1;
          assert.ok(
            (await hrefsOf(main.locator(`[id="evento-${evento.fecha}"] a`))).includes(`#fuente-${position}`),
            `${route}: expected a link from the development to source ${position}`,
          );
          assert.equal(await main.locator(`#fuente-${position}`).count(), 1, route);
        }
        assert.equal(headings.includes('Seguimiento'), Boolean(incidente.seguimiento), `${route}: seguimiento`);
        if (incidente.seguimiento?.nota)
          assert.ok(text.includes(incidente.seguimiento.nota), `${route}: follow-up note`);
        // Help tooltips accompany archived copy links and the categories that name no specific data.
        const archiveCount = incidente.fuentes.filter((fuente) => Boolean(fuente.url_archivo)).length;
        assert.equal(
          await main.locator('button[aria-label="¿Qué significa Copia archivada?"]').count(),
          archiveCount,
          `${route}: archive tooltips`,
        );
        for (const dato of ['otros', 'por_confirmar']) {
          assert.equal(
            await main.locator(`button[aria-label="¿Qué significa ${DATO_TEXT[dato]}?"]`).count(),
            incidente.datos_expuestos.includes(dato) ? 1 : 0,
            `${route}: ${dato} tooltip`,
          );
        }
      }

      // Literal expectations for values that the page formats.
      await open(page, '/incidente/2024-06-autoridad-tramites-expedientes/');
      const formatted = await textOf(page.locator('main'));
      for (const expected of [
        '150,000',
        '28 de mayo de 2024',
        '12 de junio de 2024',
        '2 de septiembre de 2024',
        '1 de julio de 2024',
      ]) {
        assert.ok(formatted.includes(expected), `Expected "${expected}" in the formatted record`);
      }
      // Markup inside a record is shown as text, never interpreted.
      await open(page, '/incidente/2025-02-clinica-bahia-azul-ransomware/');
      assert.ok((await textOf(page.locator('main'))).includes('<script>alert("prueba")</script>'));
      // The only scripts are the external ones that the first check of this file verifies.
      assert.equal(await page.locator('main script:not([src])').count(), 0);
    });

    await t.test(
      'without JavaScript, the directory and the entity profiles show each entity and its history',
      async () => {
        await open(page, '/entidades/');
        assert.deepEqual(
          await hrefsOf(page.locator('main table tbody th a')),
          oracle.entidadesRecientes.map(entityPath),
        );

        for (const entidad of oracle.entidades) {
          const count = oracle.incidentesDe(entidad).length;
          const substantiated = oracle
            .incidentesDe(entidad)
            .filter((incidente) => incidente.estado !== 'desmentido').length;
          const rowLocator = page.locator(`main table tbody tr:has(th a[href="${entityPath(entidad)}"])`);
          const spoken = await spokenTextOf(rowLocator);
          for (const expected of [
            entidad.nombre,
            entidad.sector,
            TIPO_ENTIDAD_TEXT[entidad.tipo],
            count === 1 ? '1 incidente' : `${count} incidentes`,
          ]) {
            assert.ok(
              spoken.toLowerCase().includes(expected.toLowerCase()),
              `${entidad.id}: expected "${expected}" in the directory ("${spoken}")`,
            );
          }
          assert.equal(spoken.includes('Reincidente'), substantiated > 1, `${entidad.id}: repeat marker`);
        }
        // A refuted rumor ("desmentido") must never turn an entity into a repeat offender: the authority has one.
        assert.deepEqual(
          oracle.reincidentes.map(({ id }) => id),
          ['clinica-bahia-azul'],
        );

        for (const entidad of oracle.entidades) {
          const route = entityPath(entidad);
          await open(page, route);
          const text = await textOf(page.locator('main'));
          assert.equal(await textOf(page.locator('h1')), entidad.nombre);
          for (const expected of [
            entidad.sector,
            TIPO_ENTIDAD_TEXT[entidad.tipo],
            ...(entidad.siglas ? [entidad.siglas] : []),
            ...(entidad.nombres_anteriores ?? []),
          ]) {
            assert.ok(text.toLowerCase().includes(expected.toLowerCase()), `${route}: expected "${expected}"`);
          }
          // The history reads from the newest incident to the oldest.
          assert.deepEqual(await listedIncidents(page), oracle.incidentesDe(entidad).map(incidentPath), route);
        }
      },
    );

    await t.test(
      'without JavaScript, /criterios/ explains every status and risk level and publishes the contact mailbox, and /declaracion/ explains visitor privacy',
      async () => {
        await open(page, '/criterios/');
        const main = page.locator('main');
        const text = (await textOf(main)).toLowerCase();
        for (const label of [
          ...Object.values(ESTADO_TEXT),
          ...Object.values(RIESGO_TEXT),
          DATO_TEXT.por_confirmar,
          'Multinacional',
        ]) {
          assert.ok(text.includes(label.toLowerCase()), `Expected /criterios/ to explain "${label}"`);
        }
        const mailbox = main.locator(`a[href="mailto:${CONTACT_MAILBOX}"]`);
        assert.equal(await mailbox.count(), 1);
        assert.equal(await textOf(mailbox), CONTACT_MAILBOX);

        await open(page, '/declaracion/');
        const declaracionText = (await textOf(page.locator('main'))).toLowerCase();
        for (const label of ['Cloudflare', 'cookies']) {
          assert.ok(declaracionText.includes(label.toLowerCase()), `Expected /declaracion/ to explain "${label}"`);
        }
      },
    );

    await noScript.close();

    await t.test(
      'with JavaScript, no route reports a CSP violation, a console message, a page error, or a failed request',
      async () => {
        const context = await browser.newContext();
        const events = { violations: [], console: [], pageErrors: [], failedRequests: [], badResponses: [] };
        // Neither the binding nor the init script is page content, so the CSP does not apply to them.
        await context.exposeBinding('reportCspViolation', (_source, violation) => events.violations.push(violation));
        await context.addInitScript(() => {
          document.addEventListener('securitypolicyviolation', (event) => {
            window.reportCspViolation({
              documentURI: event.documentURI,
              blockedURI: event.blockedURI,
              directive: event.effectiveDirective,
              disposition: event.disposition,
            });
          });
        });
        const strict = await context.newPage();
        const pendingRequests = new Set();
        let notifySettled = null;
        const onRequestSettled = (request) => {
          pendingRequests.delete(request);
          if (pendingRequests.size === 0 && notifySettled) {
            const done = notifySettled;
            notifySettled = null;
            done();
          }
        };
        const waitForInFlightRequests = async (timeoutMs = 5_000) => {
          // Let Chromium run post-load lazy-image and Speculation-Rules ticks, then drain started
          // requests so moving to the next route never cancels valid in-flight subresources.
          const deadline = Date.now() + timeoutMs;
          await strict.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
          );
          while (pendingRequests.size > 0 && Date.now() < deadline) {
            await new Promise((done) => {
              const finish = () => {
                clearTimeout(timer);
                done();
              };
              const timer = setTimeout(
                () => {
                  if (notifySettled === finish) notifySettled = null;
                  done();
                },
                Math.max(1, deadline - Date.now()),
              );
              notifySettled = finish;
            });
            if (pendingRequests.size === 0 && Date.now() < deadline) {
              await strict.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));
            }
          }
        };
        strict.on('request', (request) => pendingRequests.add(request));
        strict.on('requestfinished', onRequestSettled);
        strict.on('console', (message) =>
          events.console.push({ url: strict.url(), type: message.type(), text: message.text() }),
        );
        strict.on('pageerror', (error) => events.pageErrors.push({ url: strict.url(), error: String(error) }));
        strict.on('requestfailed', (request) => {
          events.failedRequests.push({ url: request.url(), error: request.failure()?.errorText });
          onRequestSettled(request);
        });
        strict.on('response', (response) => {
          if (response.status() >= 400) events.badResponses.push({ url: response.url(), status: response.status() });
        });

        for (const route of oracle.routes) {
          await open(strict, route);
          const rules = await strict.evaluate(() =>
            [...document.styleSheets].reduce((total, sheet) => total + sheet.cssRules.length, 0),
          );
          assert.ok(rules > 0, `${route}: expected the external stylesheet to apply under the CSP`);
          await waitForInFlightRequests();
        }
        const visited = structuredClone(events);

        // The not-found page: the browser itself logs the 404 of the document, and nothing else.
        const missing = `${baseUrl}/ruta-inexistente/`;
        const notFound = await strict.goto(missing, { waitUntil: 'load' });
        assert.equal(notFound.status(), 404);
        assert.equal(await strict.locator('h1').count(), 1);
        await waitForInFlightRequests();
        const notFoundEvents = {
          violations: events.violations.slice(visited.violations.length),
          console: events.console.slice(visited.console.length),
          pageErrors: events.pageErrors.slice(visited.pageErrors.length),
          failedRequests: events.failedRequests.slice(visited.failedRequests.length),
          badResponses: events.badResponses.slice(visited.badResponses.length),
        };

        // Live progressive search on / under strict CSP: instant entity-first lookup, accents, siglas,
        // previous names, empty state, keyboard shortcut, and safe rendering of literal script markup.
        await open(strict, '/');
        // Skip link must paint above the sticky header, and scroll-padding-top must clear the header height.
        const wideViewport = strict.viewportSize();
        await strict.setViewportSize({ width: 1000, height: 720 });
        const skipLink = strict.locator('.skip-link');
        await skipLink.focus();
        const skipCheck = await strict.evaluate(() => {
          const link = document.querySelector('.skip-link');
          const header = document.querySelector('.site-header');
          const rect = link.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {
            hitsSkipLink: hit === link || link.contains(hit),
            scrollPaddingTop: parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop),
            headerHeight: header.getBoundingClientRect().height,
          };
        });
        assert.equal(skipCheck.hitsSkipLink, true, 'Focused skip link must render above sticky .site-header');
        assert.ok(
          skipCheck.scrollPaddingTop >= skipCheck.headerHeight,
          `Expected html scroll-padding-top (${skipCheck.scrollPaddingTop}px) >= sticky header (${skipCheck.headerHeight}px)`,
        );
        await strict.setViewportSize(wideViewport);

        const searchForm = strict.locator('[data-search-form]');
        const searchInput = strict.locator('[data-search-input]');
        const searchPanel = strict.locator('[data-search-panel]');
        assert.equal(await searchForm.isVisible(), true, 'Search form should appear when JavaScript is enabled');
        assert.equal(await searchPanel.isVisible(), false, 'Search dropdown starts hidden');

        await searchInput.focus();
        assert.equal(
          await strict.locator('.search-field').evaluate((el) => getComputedStyle(el).outlineStyle),
          'solid',
          'Focused .search-field must show a solid outline',
        );
        const [focusContrast] = await contrastsOnWater(strict, '.search-field', 'outlineColor');
        assert.ok(focusContrast >= 3, `Focused .search-field outline has a contrast of ${focusContrast.toFixed(2)}`);

        await searchInput.fill('tramites');
        await searchPanel.waitFor({ state: 'visible' });
        assert.equal(
          await searchInput.getAttribute('aria-expanded'),
          'true',
          'Search input must set aria-expanded="true" when results open',
        );
        assert.equal(
          await strict.locator('[data-search-submit]').isVisible(),
          true,
          'Explicit submit button should appear when a match is ready',
        );
        // Live region announcements are debounced so rapid typing does not spam screen readers.
        assert.equal(
          await strict.locator('[data-search-status]').textContent(),
          '',
          'Search live status should debounce before announcing',
        );
        await strict.waitForFunction(() =>
          (document.querySelector('[data-search-status]')?.textContent ?? '').includes('Resultados:'),
        );
        const entityLinks = await hrefsOf(strict.locator('[data-search-entities-list] a'));
        assert.deepEqual(entityLinks, ['/entidad/autoridad-tramites-ficticia/']);
        const incidentLinks = await hrefsOf(strict.locator('[data-search-incidents-list] a'));
        assert.ok(incidentLinks.includes('/incidente/2024-06-autoridad-tramites-expedientes/'));
        for (const incidente of oracle.incidentes.filter((item) => incidentLinks.includes(incidentPath(item)))) {
          const hit = strict.locator(`[data-search-incidents-list] a[href="${incidentPath(incidente)}"]`);
          assert.equal(
            await showsText(hit, incidente.titulo),
            true,
            `${incidente.id}: expected its title visible in the search results`,
          );
        }

        // Custom WebP entity logo renders in the live search dropdown, directory table, and entity profile.
        const searchLogo = strict.locator('[data-search-entities-list] img[data-hit-logo]').first();
        assert.equal(await searchLogo.getAttribute('src'), '/logos/autoridad-tramites-ficticia.webp');
        assert.match((await searchLogo.getAttribute('class')) ?? '', /\bsearch-logo-custom\b/);
        assert.equal(
          await searchLogo.evaluate((img) => img.complete && img.naturalWidth > 0),
          true,
          'Expected the custom WebP logo in live search to decode cleanly',
        );
        const tableCustomLogo = strict
          .locator('tr', { has: strict.locator('a[href="/entidad/autoridad-tramites-ficticia/"]') })
          .locator('.entity-logo-custom img');
        assert.equal(await tableCustomLogo.getAttribute('src'), '/logos/autoridad-tramites-ficticia.webp');
        const tableFallbackLogo = strict
          .locator('tr', { has: strict.locator('a[href="/entidad/clinica-bahia-azul/"]') })
          .locator('.entity-logo img');
        assert.equal(await tableFallbackLogo.getAttribute('src'), '/logos/entidad-privada.svg');
        const logoRes = await probe('/logos/autoridad-tramites-ficticia.webp');
        assert.equal(logoRes.response.status, 200);
        assert.equal(logoRes.response.headers.get('content-type'), 'image/webp');
        assert.equal(
          logoRes.response.headers.get('cache-control'),
          'public, max-age=86400, stale-while-revalidate=604800',
        );
        assert.equal(logoRes.response.headers.get('speculation-rules'), null, 'Logo asset must omit Speculation-Rules');
        assert.equal(
          await strict.locator('table.directory .entity-logo img').first().getAttribute('loading'),
          'lazy',
          'Home below-the-fold entity logos should use loading="lazy"',
        );

        // Search by siglas and by former name (nombres_anteriores).
        await searchInput.fill('antf');
        assert.deepEqual(await hrefsOf(strict.locator('[data-search-entities-list] a')), [
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await searchInput.fill('direccion general');
        assert.deepEqual(await hrefsOf(strict.locator('[data-search-entities-list] a')), [
          '/entidad/autoridad-tramites-ficticia/',
        ]);

        // Search for the record whose prose contains literal <script> markup: must stay inert text.
        await searchInput.fill('clinica');
        assert.deepEqual(await hrefsOf(strict.locator('[data-search-entities-list] a')), [
          '/entidad/clinica-bahia-azul/',
        ]);

        // Empty state and Escape reset.
        await searchInput.fill('zzz-entidad-inexistente');
        assert.equal(await strict.locator('[data-search-empty]').isVisible(), true);
        await searchInput.press('Escape');
        assert.equal(await searchInput.inputValue(), '');
        assert.equal(await searchPanel.isVisible(), false);

        // Combinable <select> filters on /incidentes/.
        await open(strict, '/incidentes/');
        const incForm = strict.locator('[data-incident-filters]');
        assert.equal(
          await incForm.isVisible(),
          true,
          '/incidentes/: combinable select filter bar should be visible with JS',
        );
        assert.equal(
          await strict.locator('[data-static-filters]').isVisible(),
          false,
          '/incidentes/: static chip disclosure hides with JS',
        );
        assert.equal(
          await incForm.locator('[data-filter-status]').textContent(),
          '',
          '/incidentes/: live region must stay silent on initial page load',
        );
        await incForm.locator('[data-filter-select="anio"]').selectOption('2024');
        await incForm.locator('[data-filter-select="riesgo"]').selectOption('critico');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '1');
        assert.match(await incForm.locator('[data-filter-status]').textContent(), /1 incidente visible/);
        assert.deepEqual(await hrefsOf(strict.locator('[data-incident-row]:not([hidden]) :is(h2, h3) a')), [
          '/incidente/2024-06-autoridad-tramites-expedientes/',
        ]);
        // The controls offer no combination without results, but a shared link can still carry one.
        await open(strict, '/incidentes/?anio=2024&dato=biometricos');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '0');
        assert.equal(await strict.locator('[data-filter-empty]').isVisible(), true);
        await incForm.locator('[data-filter-reset]').click();
        assert.equal(await textOf(strict.locator('[data-filter-count]')), String(oracle.incidentes.length));

        // Sorting on /incidentes/: chronological year groups for recent/oldest, flat list with year on date for risk/name.
        const incSort = incForm.locator('[data-filter-sort]');
        assert.equal(await incSort.inputValue(), 'reciente', '/incidentes/: default sort must be reciente');
        await incSort.selectOption('antiguo');
        assert.equal(new URL(strict.url()).searchParams.get('orden'), 'antiguo');
        assert.deepEqual(
          await strict
            .locator('[data-year-group]:not([hidden])')
            .evaluateAll((nodes) => nodes.map((n) => n.dataset.year)),
          ['2024', '2025', '2026'],
          '/incidentes/: oldest-first sort must reverse chronological year groups',
        );
        assert.deepEqual(
          await hrefsOf(strict.locator('[data-incident-row]:not([hidden]) :is(h2, h3) a')),
          [...oracle.incidentes].reverse().map(incidentPath),
        );
        await incSort.selectOption('riesgo');
        assert.equal(
          await strict.locator('[data-flat-list]').isVisible(),
          true,
          '/incidentes/: risk sort must use flat list',
        );
        assert.equal(
          await strict.locator('[data-year-group]:not([hidden])').count(),
          0,
          '/incidentes/: year groups hide in flat sort',
        );
        assert.deepEqual(
          await hrefsOf(strict.locator('[data-flat-list] [data-incident-row]:not([hidden]) :is(h2, h3) a')),
          [
            '/incidente/2024-06-autoridad-tramites-expedientes/',
            '/incidente/2025-02-clinica-bahia-azul-ransomware/',
            '/incidente/2025-11-globex-datos-acceso/',
            '/incidente/2025-09-clinica-bahia-azul-incidente/',
            '/incidente/2026-05-autoridad-tramites-rumor/',
            '/incidente/2026-03-municipio-rio-claro-exposicion/',
          ],
        );
        assert.match(
          await textOf(strict.locator('[data-flat-list] time.tl-date').first()),
          /12 jun 2024/,
          '/incidentes/: flat sort must reveal the year alongside day and month',
        );
        await incSort.selectOption('nombre-desc');
        assert.equal(
          await hrefsOf(strict.locator('[data-flat-list] [data-incident-row]:not([hidden]) :is(h2, h3) a')).then(
            (list) => list[0],
          ),
          '/incidente/2026-03-municipio-rio-claro-exposicion/',
        );
        await incForm.locator('[data-filter-reset]').click();
        assert.equal(await incSort.inputValue(), 'reciente', '/incidentes/: reset must restore default reciente sort');
        assert.equal(
          await strict.locator('[data-flat-list]').isVisible(),
          false,
          '/incidentes/: reset must restore chronological year groups',
        );
        assert.deepEqual(
          await hrefsOf(strict.locator('[data-incident-row]:not([hidden]) :is(h2, h3) a')),
          oracle.incidentes.map(incidentPath),
        );
        await open(strict, '/incidentes/?orden=antiguo');
        assert.equal(await strict.locator('[data-incident-filters] [data-filter-sort]').inputValue(), 'antiguo');
        assert.deepEqual(
          await hrefsOf(strict.locator('[data-incident-row]:not([hidden]) :is(h2, h3) a')),
          [...oracle.incidentes].reverse().map(incidentPath),
        );

        // Combinable <select> filters on a pre-filtered static page (/incidentes/anio/2024/).
        await open(strict, '/incidentes/anio/2024/');
        const preForm = strict.locator('[data-incident-filters]');
        assert.equal(await preForm.locator('[data-filter-select="anio"]').inputValue(), '2024');
        await preForm.locator('[data-filter-select="riesgo"]').selectOption('critico');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '1');

        // Combinable <select> filters on /entidades/ must not shift the table position.
        await open(strict, '/entidades/');
        const entForm = strict.locator('[data-entity-filters]');
        assert.equal(
          await entForm.isVisible(),
          true,
          '/entidades/: combinable select filter bar should be visible with JS',
        );
        assert.equal(
          await entForm.locator('[data-filter-status]').textContent(),
          '',
          '/entidades/: live region must stay silent on initial page load',
        );
        const entRiskSelect = entForm.locator('[data-filter-select="riesgo"]');
        const baseSelectCheck = await entRiskSelect.evaluate((el) => ({
          supported: CSS.supports('appearance', 'base-select'),
          appearance: getComputedStyle(el).appearance,
        }));
        if (baseSelectCheck.supported) {
          assert.equal(
            baseSelectCheck.appearance,
            'base-select',
            'Expected built stylesheet to apply appearance: base-select',
          );
        }
        const tableBefore = await strict.locator('[data-entity-table]').boundingBox();
        await entForm.locator('[data-filter-select="tipo"]').selectOption('publica');
        await entRiskSelect.selectOption('critico');
        assert.match(await entForm.locator('[data-filter-status]').textContent(), /1 entidad visible/);
        await strict.keyboard.press('Tab');
        await entRiskSelect.focus();
        const selectFocusColor = await entRiskSelect.evaluate((el) => getComputedStyle(el).outlineColor);
        assert.equal(
          selectFocusColor,
          'rgb(0, 82, 147)',
          'Focused active filter select must use high-contrast --blue outline',
        );
        const tableAfter = await strict.locator('[data-entity-table]').boundingBox();
        assert.equal(tableAfter?.x, tableBefore?.x, '/entidades/: table must not shift horizontally when filtering');
        assert.equal(tableAfter?.y, tableBefore?.y, '/entidades/: table must not shift vertically when filtering');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '1');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await entRiskSelect.selectOption('');
        await entForm.locator('[data-filter-reset]').click();
        assert.equal(await textOf(strict.locator('[data-filter-count]')), String(oracle.entidades.length));
        assert.equal(
          await strict.evaluate(() => document.activeElement?.id),
          'filtro-ent-buscar',
          'Resetting entity filters on /entidades/ must restore focus to the first filter control (search input)',
        );
        // Inline entity search on /entidades/: accent-insensitive name, siglas, former names, clear button, Escape, and "/" shortcut.
        const entSearch = entForm.locator('[data-filter-search]');
        assert.equal(await entSearch.isVisible(), true, '/entidades/: inline search input should be visible with JS');
        await entSearch.fill('clinica');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '1');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/clinica-bahia-azul/',
        ]);
        assert.equal(new URL(strict.url()).searchParams.get('q'), 'clinica');
        assert.equal(await entForm.locator('[data-filter-search-clear]').isVisible(), true);
        await entForm.locator('[data-filter-search-clear]').click();
        assert.equal(await entSearch.inputValue(), '');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), String(oracle.entidades.length));
        await entSearch.fill('antf');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await entSearch.fill('alcaldia rio claro');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/municipio-rio-claro/',
        ]);
        await entSearch.press('Escape');
        assert.equal(await entSearch.inputValue(), '');
        assert.equal(await textOf(strict.locator('[data-filter-count]')), String(oracle.entidades.length));
        await strict.locator('h1').click();
        await strict.keyboard.press('/');
        assert.equal(await strict.evaluate(() => document.activeElement?.id), 'filtro-ent-buscar');

        // Sorting on /entidades/: default is reciente; supports A-Z, oldest, Z-A, incident count, and risk.
        const entSort = entForm.locator('[data-filter-sort]');
        assert.equal(await entSort.inputValue(), 'reciente', '/entidades/: default sort must be reciente');
        await entSort.selectOption('nombre-asc');
        assert.equal(new URL(strict.url()).searchParams.get('orden'), 'nombre-asc');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/autoridad-tramites-ficticia/',
          '/entidad/clinica-bahia-azul/',
          '/entidad/globex-datos/',
          '/entidad/municipio-rio-claro/',
        ]);
        await entSort.selectOption('antiguo');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/clinica-bahia-azul/',
          '/entidad/globex-datos/',
          '/entidad/municipio-rio-claro/',
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await entSort.selectOption('nombre-desc');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/municipio-rio-claro/',
          '/entidad/globex-datos/',
          '/entidad/clinica-bahia-azul/',
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await entSort.selectOption('riesgo');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/autoridad-tramites-ficticia/',
          '/entidad/clinica-bahia-azul/',
          '/entidad/globex-datos/',
          '/entidad/municipio-rio-claro/',
        ]);
        await entForm.locator('[data-filter-reset]').click();
        assert.equal(await entSort.inputValue(), 'reciente', '/entidades/: reset must restore reciente sort');
        assert.deepEqual(
          await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')),
          oracle.entidadesRecientes.map(entityPath),
        );

        // URL hydration of both search query and sort order on /entidades/.
        await open(strict, '/entidades/?q=gobierno&orden=nombre-desc');
        assert.equal(await strict.locator('[data-entity-filters] [data-filter-search]').inputValue(), 'gobierno');
        assert.equal(await strict.locator('[data-entity-filters] [data-filter-sort]').inputValue(), 'nombre-desc');
        assert.deepEqual(await hrefsOf(strict.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/municipio-rio-claro/',
          '/entidad/autoridad-tramites-ficticia/',
        ]);
        await open(strict, '/entidades/');

        // Repeat filter is a reversible single-click checkbox toggle.
        const repeatCheck = entForm.locator('[data-filter-checkbox="reincidente"]');
        assert.equal(await repeatCheck.getAttribute('type'), 'checkbox');
        await repeatCheck.check();
        assert.equal(await textOf(strict.locator('[data-filter-count]')), '1');
        await repeatCheck.uncheck();
        assert.equal(await textOf(strict.locator('[data-filter-count]')), String(oracle.entidades.length));

        // The home page shows two short extracts, so filtering and sorting live only on the complete lists.
        await open(strict, '/');
        assert.equal(
          await strict.locator('main select, main [data-static-filters]').count(),
          0,
          '/: extracts must not offer filters',
        );

        // Native zero-JS popover "?" help tooltip opens on click/activation and closes on Escape (WCAG 1.4.13).
        await open(strict, '/incidente/2024-06-autoridad-tramites-expedientes/');
        const incLogo = strict.locator('.incident-entity-link .entity-logo-custom img');
        assert.equal(await incLogo.getAttribute('src'), '/logos/autoridad-tramites-ficticia.webp');
        const archiveTipTrigger = strict.locator('button[aria-label="¿Qué significa Copia archivada?"]').first();
        const tipId = await archiveTipTrigger.getAttribute('aria-describedby');
        assert.ok(tipId, 'HelpTip trigger must reference its tooltip via aria-describedby');
        assert.equal(
          await archiveTipTrigger.getAttribute('popovertarget'),
          tipId,
          'HelpTip trigger must target its popover',
        );
        const tipBubble = strict.locator(`#${tipId}`);
        assert.equal(await tipBubble.getAttribute('popover'), 'auto');
        assert.equal(await tipBubble.isVisible(), false, 'Tooltip starts hidden');
        await archiveTipTrigger.click();
        assert.equal(await tipBubble.isVisible(), true, 'Tooltip opens in top layer on activation');
        await strict.keyboard.press('Escape');
        assert.equal(await tipBubble.isVisible(), false, 'Tooltip dismisses on Escape (WCAG 1.4.13)');
        // Fine-pointer target sizes >= 24px (WCAG 2.5.8).
        const targetHeights = await strict.evaluate(() => {
          const breadcrumb = document.querySelector('.breadcrumb a')?.getBoundingClientRect().height ?? 0;
          const archive = document.querySelector('.archive-link')?.getBoundingClientRect().height ?? 0;
          const footer = document.querySelector('.site-footer a')?.getBoundingClientRect().height ?? 0;
          const tipBtn = document.querySelector('.help-tip-trigger');
          const tipAfter = tipBtn ? getComputedStyle(tipBtn, '::after') : null;
          const tipRect = tipBtn?.getBoundingClientRect();
          const tipHitHeight =
            tipRect && tipAfter
              ? tipRect.height - parseFloat(tipAfter.top || '0') - parseFloat(tipAfter.bottom || '0')
              : 0;
          return { breadcrumb, archive, footer, tipHitHeight };
        });
        assert.ok(
          targetHeights.breadcrumb >= 24,
          `Expected .breadcrumb a height >= 24px, got ${targetHeights.breadcrumb}`,
        );
        assert.ok(targetHeights.archive >= 24, `Expected .archive-link height >= 24px, got ${targetHeights.archive}`);
        assert.ok(targetHeights.footer >= 24, `Expected .site-footer a height >= 24px, got ${targetHeights.footer}`);
        assert.ok(
          targetHeights.tipHitHeight >= 24,
          `Expected .help-tip-trigger hit height >= 24px, got ${targetHeights.tipHitHeight}`,
        );

        // Full-row click target (Fitts's Law): clicking the far-right cell of an entity row opens its profile.
        await open(strict, '/entidades/');
        const gravestBox = await strict
          .locator('tr', { has: strict.locator('a[href="/entidad/autoridad-tramites-ficticia/"]') })
          .locator('td.dir-gravest')
          .boundingBox();
        assert.ok(gravestBox, 'Expected bounding box on the far-right directory cell');
        await Promise.all([
          strict.waitForURL('**/entidad/autoridad-tramites-ficticia/'),
          strict.mouse.click(gravestBox.x + gravestBox.width / 2, gravestBox.y + gravestBox.height / 2),
        ]);
        assert.deepEqual(await hrefsOf(strict.getByRole('navigation', { name: 'Ruta' }).locator('a')), [
          '/',
          '/entidades/',
        ]);

        // Progressive CC BY 4.0 citation copy button and GitHub repository link on /datos/.
        await open(strict, '/datos/');
        const datosRepoLink = strict.locator(`main a[href="${REPO_URL}"]`);
        assert.equal(
          await datosRepoLink.count(),
          1,
          '/datos/: expected a link to the public GitHub repository in main',
        );
        assert.equal(await datosRepoLink.getAttribute('rel'), 'noopener noreferrer');
        const copyBtn = strict.locator('[data-copy-button]');
        assert.equal(await copyBtn.isVisible(), true, '/datos/: citation copy button should be visible with JS');
        await strict.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText: async (value) => {
                window.__copiedText = value;
              },
            },
          });
        });
        await copyBtn.click();
        await strict.waitForFunction(() => document.querySelector('[data-copy-tip]')?.textContent?.includes('Copiado'));
        assert.equal(
          await strict.evaluate(() => window.__copiedText),
          'Fuente: Esclusas (esclusas.org), CC BY 4.0',
          '/datos/: copy button must copy the exact CC BY 4.0 attribution line',
        );

        // Header theme toggle: follows system scheme by default, overrides on click, persists across navigation/reload, and keeps the brand marks visible.
        await open(strict, '/');
        const lightToggle = themeSwitch(strict);
        assert.equal(await lightToggle.isVisible(), true, 'Theme toggle must be visible with JavaScript');
        assert.equal(
          await lightToggle.getAttribute('aria-pressed'),
          'false',
          'Light OS default must report aria-pressed="false"',
        );
        assert.equal(
          await strict.locator('html').getAttribute('data-theme'),
          null,
          'System default must not set data-theme before user override',
        );
        assert.equal(
          await strict.evaluate(() => getComputedStyle(document.body).backgroundColor),
          'rgb(255, 255, 255)',
          'Light OS default must render light background',
        );

        const measureLayout = (targetPage) =>
          targetPage.evaluate(() => {
            const rect = (selector) => {
              const box = document.querySelector(selector)?.getBoundingClientRect();
              return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
            };
            return {
              brand: rect('.brand'),
              heroMark: rect('.hero-mark'),
              heroTitle: rect('.hero-title'),
              firstSection: rect('.section-title'),
            };
          });
        const assertMarksVisible = async (targetPage, state) => {
          // The mark of the opening is on the water, and the one of the panel is on the paper.
          const ratios = [
            ...(await contrastsOnWater(targetPage, '.hero-mark path', 'stroke')),
            ...(await contrastsOnWater(targetPage, '.brand svg path', 'stroke', 'body')),
          ];
          assert.equal(ratios.length, 8, `${state}: strokes of the header mark and the hero mark`);
          for (const ratio of ratios)
            assert.ok(ratio >= 3, `${state}: a brand stroke has a contrast of ${ratio.toFixed(2)}`);
        };
        await assertMarksVisible(strict, 'Light OS default');
        const layoutBeforeToggle = await measureLayout(strict);

        await lightToggle.click();
        assert.equal(
          await strict.locator('html').getAttribute('data-theme'),
          'dark',
          'Clicking toggle in light mode must set data-theme="dark"',
        );
        assert.equal(
          await lightToggle.getAttribute('aria-pressed'),
          'true',
          'Dark override must report aria-pressed="true"',
        );
        assert.deepEqual(
          await measureLayout(strict),
          layoutBeforeToggle,
          'Switching between light and dark mode must cause zero layout shift',
        );
        assert.equal(
          await strict.evaluate(() => localStorage.getItem('esclusas-theme')),
          'dark',
          'Theme choice must persist in localStorage',
        );
        assert.equal(
          await strict.evaluate(() => getComputedStyle(document.body).backgroundColor),
          'rgb(11, 17, 32)',
          'Dark override must switch page background to dark token',
        );
        await assertMarksVisible(strict, 'Dark override');

        // Persisted dark override survives cross-page navigation and reload.
        await open(strict, '/criterios/');
        assert.equal(
          await strict.locator('html').getAttribute('data-theme'),
          'dark',
          '/criterios/: persisted dark override must apply on load',
        );
        assert.equal(await themeSwitch(strict).getAttribute('aria-pressed'), 'true');
        assert.equal(await strict.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(11, 17, 32)');

        // Clicking again switches back to light and persists.
        await themeSwitch(strict).click();
        assert.equal(
          await strict.locator('html').getAttribute('data-theme'),
          'light',
          'Second click must switch to data-theme="light"',
        );
        assert.equal(await themeSwitch(strict).getAttribute('aria-pressed'), 'false');
        assert.equal(await strict.evaluate(() => localStorage.getItem('esclusas-theme')), 'light');
        await strict.evaluate(() => localStorage.removeItem('esclusas-theme'));

        // Dark OS preference can also be overridden to light mode, which also keeps the brand marks visible.
        const darkOverrideContext = await browser.newContext({ colorScheme: 'dark' });
        const darkOverridePage = await darkOverrideContext.newPage();
        await open(darkOverridePage, '/');
        const darkToggle = themeSwitch(darkOverridePage);
        assert.equal(
          await darkToggle.getAttribute('aria-pressed'),
          'true',
          'Dark OS default must report aria-pressed="true"',
        );
        assert.equal(
          await darkOverridePage.evaluate(() => getComputedStyle(document.body).backgroundColor),
          'rgb(11, 17, 32)',
        );
        await darkToggle.click();
        assert.equal(await darkOverridePage.locator('html').getAttribute('data-theme'), 'light');
        assert.equal(await darkToggle.getAttribute('aria-pressed'), 'false');
        assert.equal(
          await darkOverridePage.evaluate(() => getComputedStyle(document.body).backgroundColor),
          'rgb(255, 255, 255)',
          'Light override on dark OS must render light background',
        );
        await assertMarksVisible(darkOverridePage, 'Light override on dark OS');
        await darkOverridePage.reload({ waitUntil: 'load' });
        assert.equal(
          await darkOverridePage.locator('html').getAttribute('data-theme'),
          'light',
          'Light override must persist after reload',
        );
        assert.equal(
          await darkOverridePage.evaluate(() => getComputedStyle(document.body).backgroundColor),
          'rgb(255, 255, 255)',
        );
        await darkOverrideContext.close();

        // The hero moves on load, and stays still for visitors who ask for reduced motion.
        for (const [reducedMotion, moves] of [
          ['no-preference', true],
          ['reduce', false],
        ]) {
          const motionContext = await browser.newContext({ reducedMotion });
          const motionPage = await motionContext.newPage();
          await open(motionPage, '/');
          for (const drawing of ['.hero-mark', '.hero-lock']) {
            const strokes = await motionPage.evaluate(
              (selector) =>
                [...document.querySelectorAll(`${selector} path`)].map(
                  (path) => getComputedStyle(path).animationName !== 'none',
                ),
              drawing,
            );
            assert.ok(strokes.length > 0, `Expected strokes in ${drawing}`);
            assert.ok(
              strokes.every((animated) => animated === moves),
              `${drawing} animation with reduced motion "${reducedMotion}"`,
            );
          }
          // Motion that starts by itself and lasts over five seconds would need a pause button (WCAG 2.2.2).
          const longest = await motionPage.evaluate(() =>
            Math.max(
              0,
              ...document
                .getAnimations()
                .filter(({ timeline }) => timeline === document.timeline)
                .map(({ effect }) => effect.getComputedTiming().endTime),
            ),
          );
          assert.ok(longest <= 5000, `The hero moves by itself for ${longest} ms`);
          await motionContext.close();
        }

        // Re-open / for the inline CSP control test below.
        await open(strict, '/');

        // Control: the same collector reports both an inline <style> blocked by style-src and a script sink blocked by Trusted Types.
        const beforeControl = events.violations.length;
        const ttBlocked = await strict.evaluate(() => {
          const style = document.createElement('style');
          style.textContent = 'body { outline: 1px solid red; }';
          document.head.append(style);
          let blocked = false;
          try {
            const inlineScript = document.createElement('script');
            inlineScript.textContent = 'window.__cspInlineExecuted = true;';
            document.head.append(inlineScript);
          } catch (err) {
            blocked = err instanceof TypeError;
          }
          return blocked;
        });
        assert.equal(
          ttBlocked,
          true,
          'Trusted Types must reject string assignment to script.textContent with TypeError',
        );
        for (let attempt = 0; attempt < 200 && events.violations.length < beforeControl + 2; attempt++) {
          await strict.waitForTimeout(25);
        }
        const inlineExecuted = await strict.evaluate(() => Boolean(window.__cspInlineExecuted));
        assert.equal(inlineExecuted, false, 'Injected inline script must never execute under strict CSP');
        const control = events.violations.slice(beforeControl);
        await context.close();

        writeArtifact(
          'csp-violations.json',
          {
            csp: CSP,
            browser: `chromium ${browser.version()}`,
            routes: oracle.routes,
            ...visited,
            notFound: { url: '/ruta-inexistente/', ...notFoundEvents },
            control: { injected: 'inline <style> and inline <script> elements', reported: control },
          },
          baseUrl,
        );

        assert.deepEqual(visited, {
          violations: [],
          console: [],
          pageErrors: [],
          failedRequests: [],
          badResponses: [],
        });
        assert.deepEqual(notFoundEvents.violations, []);
        assert.deepEqual(notFoundEvents.pageErrors, []);
        assert.deepEqual(notFoundEvents.failedRequests, []);
        assert.deepEqual(notFoundEvents.badResponses, [{ url: missing, status: 404 }]);
        assert.deepEqual(
          notFoundEvents.console.map((message) => message.type),
          ['error'],
        );
        assert.match(notFoundEvents.console[0].text, /status of 404/);
        assert.deepEqual(
          sorted(control.map((violation) => `${violation.directive}|${violation.blockedURI}|${violation.disposition}`)),
          ['require-trusted-types-for|trusted-types-sink|enforce', 'style-src-elem|inline|enforce'],
          'Expected the collector to report both Trusted Types script-sink and inline style violations',
        );
      },
    );

    await t.test('the header stays on one row at every width, from a small phone to a desktop', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      await open(ui, '/criterios/');
      const wrapped = [];
      const brokenNames = [];
      for (let width = 320; width < 1280; width += 20) {
        await ui.setViewportSize({ width, height: 800 });
        const nameLines = await ui
          .locator('.site-header .brand')
          .getByText('Esclusas', { exact: true })
          .evaluate((name) => {
            const text = document.createRange();
            text.selectNodeContents(name);
            return text.getClientRects().length;
          });
        if (nameLines !== 1) brokenNames.push(width);
        const [brand, toggle] = await Promise.all(
          [ui.locator('.site-header .brand'), themeSwitch(ui)].map((control) => control.boundingBox()),
        );
        if (toggle.y >= brand.y + brand.height || brand.y >= toggle.y + toggle.height) wrapped.push(width);
      }
      assert.deepEqual(wrapped, [], 'The brand and the last control of the header must share a row');
      assert.deepEqual(brokenNames, [], 'The name of the site must stay on one line');
      await uiContext.close();
    });

    await t.test('a panel holds the menu on a wide window, and the content keeps its width in the center', async () => {
      const PANEL = 240;
      const uiContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const ui = await uiContext.newPage();
      const edgesOf = (selector) =>
        ui.evaluate((target) => {
          // The body leaves out the space that the root reserves for the scrollbar.
          const page = document.body.getBoundingClientRect();
          const { left, right } = document.querySelector(target).getBoundingClientRect();
          return { left: Math.round(left), right: Math.round(page.right - right), width: Math.round(right - left) };
        }, selector);
      const isRegister = (route) => ['/', '/sectores/'].includes(route) || /^\/(entidades|incidentes)\//.test(route);
      const index = ui.getByRole('navigation', { name: 'En esta página' });
      const places = { register: new Set(), reading: new Set() };
      for (const route of oracle.routes) {
        await open(ui, route);
        const { left, right } = await edgesOf('main');
        const start = isRegister(route) ? left - PANEL : left;
        assert.ok(
          Math.abs(start - right) <= 1,
          `${route}: the content must be centered, not ${start}px from one side and ${right}px from the other`,
        );
        places[isRegister(route) ? 'register' : 'reading'].add(left);

        // The index may leave out a section, but never point to nothing or call a section by another name.
        const entries = await index.locator('a').evaluateAll((links) =>
          links.map((link) => ({
            label: link.textContent.trim(),
            heading: document.querySelector(`main section${link.getAttribute('href')} > h2`)?.textContent.trim(),
          })),
        );
        for (const { label, heading } of entries) assert.equal(label, heading, `${route}: index entry`);
        const sectionCount = await ui.locator('main section.section > h2').filter({ visible: true }).count();
        const isLong = sectionCount >= 3;
        assert.equal(entries.length > 0, isLong, `${route}: a page with ${sectionCount} sections`);
        if (isLong) assert.equal(await index.isVisible(), true, `${route}: the index must be visible on a wide screen`);
      }
      for (const [kind, lefts] of Object.entries(places)) {
        assert.equal(lefts.size, 1, `The content must not jump sideways between ${kind} pages: ${[...lefts]}`);
      }

      // The panel stays while the page scrolls. The content never grows with the window: a longer row is harder to follow.
      await open(ui, '/incidentes/');
      await ui.evaluate(() => scrollTo({ top: 400, behavior: 'instant' }));
      const panel = await ui.locator('.site-header').boundingBox();
      assert.deepEqual(panel, { x: 0, y: 0, width: PANEL, height: 800 });
      for (const width of [1280, 1366, 1920]) {
        await ui.setViewportSize({ width, height: 800 });
        const register = await edgesOf('main');
        assert.ok(register.left >= PANEL + 24, `${width}px: the panel must not cover the register`);
        assert.ok(register.width <= 1088, `${width}px: ${register.width}px is too wide for a row`);
        assert.deepEqual(
          await edgesOf('.site-footer-inner'),
          register,
          `${width}px: the footer must keep the width of the content`,
        );
      }

      // The index takes the space beside the text, and never moves or covers it.
      await open(ui, '/criterios/');
      for (const width of [900, 1151, 1152, 1279, 1280, 1920]) {
        await ui.setViewportSize({ width, height: 800 });
        const text = await edgesOf('main');
        assert.ok(Math.abs(text.left - text.right) <= 1, `${width}px: the text must stay in the center of the window`);
        assert.equal(await index.isVisible(), width >= 1152, `${width}px: index`);
        if (width < 1152) continue;
        const beside = await edgesOf('.page-index');
        assert.ok(beside.left >= text.left + text.width + 24, `${width}px: the index must leave a gap after the text`);
        assert.equal(beside.right, 32, `${width}px: the index must reach the edge of the window`);
      }
      await uiContext.close();
    });

    await t.test(
      'without JavaScript, every page has the same menu: a panel on a wide window, and a drawer on the others',
      async () => {
        const uiContext = await browser.newContext({
          viewport: { width: 1356, height: 690 },
          javaScriptEnabled: false,
        });
        const ui = await uiContext.newPage();
        const menu = ui.getByRole('navigation', { name: 'Principal', exact: true });
        const pages = [
          '/incidentes/',
          '/entidades/',
          '/sectores/',
          '/datos/',
          '/que-hacer/',
          '/mis-entidades/',
          '/declaracion/',
          '/criterios/',
          '/para-entidades/',
        ];
        const places = new Set();
        for (const route of oracle.routes) {
          await open(ui, route);
          assert.deepEqual(
            await hrefsOf(menu.locator('a').filter({ visible: true })),
            pages,
            `${route}: pages of the menu`,
          );
          const section = route
            .replace(/^\/incidentes?\/.*/, '/incidentes/')
            .replace(/^\/entidad(es)?\/.*/, '/entidades/')
            .replace(/^\/sectores\/.*/, '/sectores/');
          const marked = await menu
            .locator('a[aria-current]')
            .evaluateAll((links) =>
              links.map((link) => [link.getAttribute('href'), link.getAttribute('aria-current')]),
            );
          assert.deepEqual(
            marked,
            route === '/' ? [] : [[section, section === route ? 'page' : 'true']],
            `${route}: section on screen`,
          );
          const { x, y } = await menu.boundingBox();
          if (route !== '/') places.add(`${x} ${y}`);
        }
        assert.equal(places.size, 1, 'The menu must stay in place from one page to the next');

        // The code of the site lives elsewhere: its link says so, to the eye and to a screen reader, and keeps this page open.
        await uiContext.route(`${REPO_URL}**`, (request) => request.fulfill({ body: '' }));
        const opensCode = async (place) => {
          const code = ui
            .locator('header')
            .getByRole('link', { name: 'Código fuente (se abre en otra pestaña)', exact: true });
          assert.equal(await code.count(), 1, `${place}: one link to the code`);
          const wordsWidth = await code.evaluate((link) => {
            const words = document.createRange();
            words.selectNode(
              [...link.childNodes].find(
                ({ nodeType, data }) => nodeType === Node.TEXT_NODE && data.trim() === 'Código fuente',
              ) ?? link.firstChild,
            );
            return words.getBoundingClientRect().width;
          });
          assert.ok(wordsWidth > 60, `${place}: a mark alone does not say where it leads (${wordsWidth}px of words)`);
          const updated = ui.locator('header p').filter({ visible: true, hasText: 'Actualizado el' });
          assert.match(
            await spokenTextOf(updated),
            /^Actualizado el \d{1,2} [a-z]{3,4} \d{4}$/,
            `${place}: date of the register`,
          );
          assert.equal(
            await updated.locator('time').getAttribute('datetime'),
            oracle.actualizado,
            `${place}: the last review of a record`,
          );
          assert.equal(await code.locator('[data-new-tab]').isVisible(), true, `${place}: the arrow`);
          const before = ui.url();
          const [tab] = await Promise.all([uiContext.waitForEvent('page', { timeout: 5000 }), code.click()]);
          await tab.waitForURL(REPO_URL);
          assert.equal(ui.url(), before, `${place}: this page stays open`);
          await tab.close();
        };
        await opensCode('panel');

        // The drawer enters from the edge, holds the page still, and leaves with its button.
        for (const width of [1279, 375]) {
          await ui.setViewportSize({ width, height: 690 });
          await open(ui, '/criterios/');
          const drawer = ui.locator('#site-menu');
          assert.equal(await drawer.isVisible(), false, `${width}px: the drawer starts closed`);
          await ui.getByRole('button', { name: 'Menú', exact: true }).click();
          await drawer.evaluate((element) =>
            Promise.all(element.getAnimations().map((animation) => animation.finished)),
          );
          const box = await drawer.boundingBox();
          assert.ok(
            box.x > 40 && box.x + box.width <= width && box.height === 690,
            `${width}px: ${JSON.stringify(box)}`,
          );
          assert.deepEqual(
            await hrefsOf(drawer.locator('a').filter({ visible: true })),
            [...pages, REPO_URL],
            `${width}px: pages of the drawer`,
          );
          await opensCode(`drawer at ${width}px`);
          await ui.mouse.move(20, 400);
          await ui.mouse.wheel(0, 600);
          assert.equal(
            await ui.locator('h1').evaluate((title) => title.getBoundingClientRect().top > 0),
            true,
            `${width}px: the page behind must not move`,
          );
          await drawer.getByRole('button', { name: 'Cerrar el menú' }).click();
          await drawer.waitFor({ state: 'hidden' });
        }
        await uiContext.close();
      },
    );

    await t.test(
      'the menu leaves out the name of the site while the opening of the home page shows it, without a hole in its place',
      async () => {
        const uiContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const ui = await uiContext.newPage();
        const name = ui.locator('header .brand');
        const topOfMenu = async () => (await ui.locator('.main-menu').boundingBox()).y;
        for (const width of [1280, 375]) {
          await ui.setViewportSize({ width, height: 800 });
          await open(ui, '/criterios/');
          assert.equal(await name.isVisible(), true, `${width}px: every other page shows the name`);
          const underTheName = width === 1280 ? await topOfMenu() : null;
          await open(ui, '/');
          assert.equal(await name.isVisible(), false, `${width}px: the name would show twice`);
          if (width === 1280)
            assert.ok(
              (await topOfMenu()) <= 24,
              `The menu starts at the top of the panel, not at ${await topOfMenu()}px`,
            );
          // One turn of the wheel passes the opening at once: the menu still slides to its place, and back.
          const slide = (position) =>
            ui.evaluate(async (top) => {
              scrollTo({
                top: top === 'end' ? document.querySelector('.search-hero').getBoundingClientRect().bottom : 0,
                behavior: 'instant',
              });
              const places = [];
              const start = performance.now();
              while (performance.now() - start < 800) {
                await new Promise(requestAnimationFrame);
                places.push(document.querySelector('.main-menu').getBoundingClientRect().top);
              }
              return places;
            }, position);
          const there = await slide('end');
          assert.equal(await name.isVisible(), true, `${width}px: the name comes when the opening is gone`);
          const back = await slide('start');
          assert.equal(await name.isVisible(), false, `${width}px: the name leaves when the opening is back`);
          if (width === 1280) {
            assert.equal(
              there.at(-1),
              underTheName,
              'Once the name is back, the menu is where the other pages have it',
            );
            for (const places of [there, back]) {
              const between = new Set(places.filter((place) => place !== places[0] && place !== places.at(-1)));
              assert.ok(between.size >= 5, `The menu jumps: it shows ${between.size} places on its way`);
            }
          }
        }
        await uiContext.close();
      },
    );

    await t.test(
      'the page answers the first scroll after opening it from the menu, with the pointer still on the panel',
      async () => {
        // The browser gives a whole gesture to the first element that can move: a menu that needs a scroll of its own takes it.
        for (const height of [900, 690, 600]) {
          const uiContext = await browser.newContext({ viewport: { width: 1280, height } });
          const ui = await uiContext.newPage();
          await open(ui, '/');
          const link = ui.locator('header a[href="/criterios/"]');
          const { x, y } = await link.boundingBox();
          await Promise.all([ui.waitForURL('**/criterios/'), link.click()]);
          await ui.evaluate(
            () =>
              document.getAnimations().length &&
              Promise.allSettled(document.getAnimations().map(({ finished }) => finished)),
          );
          const devtools = await uiContext.newCDPSession(ui);
          await devtools.send('Input.synthesizeScrollGesture', {
            x,
            y,
            yDistance: -300,
            speed: 1600,
            gestureSourceType: 'mouse',
          });
          assert.ok(
            (await ui.evaluate(() => scrollY)) >= 250,
            `${height}px: the page moved ${await ui.evaluate(() => scrollY)}px of 300`,
          );
          await uiContext.close();
        }
      },
    );

    await t.test('the switch of the theme stands at the foot of the panel, at hand even in a low window', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      for (const height of [1000, 690, 420]) {
        await ui.setViewportSize({ width: 1280, height });
        for (const route of ['/', '/criterios/']) {
          await open(ui, route);
          const box = await themeSwitch(ui).boundingBox();
          assert.ok(
            box.y + box.height <= height && box.y + box.height > height - 40,
            `${route} at ${height}px: ${JSON.stringify(box)}`,
          );
          // The last page of the menu can be reached above it. The keyboard follows: the menu, the code of the site, the switch.
          const last = ui.locator('.main-menu a').filter({ visible: true }).last();
          await last.focus();
          const link = await last.boundingBox();
          assert.ok(
            link.y >= 0 && link.y + link.height <= box.y,
            `${route} at ${height}px: the switch covers the menu`,
          );
          await ui.keyboard.press('Tab');
          assert.equal(
            await ui.evaluate(() => document.activeElement.getAttribute('href')),
            REPO_URL,
            `${route}: order of the keyboard`,
          );
          await ui.keyboard.press('Tab');
          assert.equal(
            await themeSwitch(ui).evaluate((element) => element === document.activeElement),
            true,
            `${route}: order of the keyboard`,
          );
        }
      }
      await uiContext.close();
    });

    await t.test(
      'the logo of an entity travels from a list to its page and back, unless the visitor asks for less motion',
      async () => {
        const incidente = oracle.incidentes[0];
        for (const [reducedMotion, moves] of [
          ['no-preference', true],
          ['reduce', false],
        ]) {
          const uiContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion });
          const ui = await uiContext.newPage();
          await ui.addInitScript(() => {
            globalThis.transitionGroups = new Promise((resolve) => {
              addEventListener('pagereveal', async ({ viewTransition }) => {
                await viewTransition?.ready.catch(() => {});
                resolve(
                  document
                    .getAnimations()
                    .map(({ effect }) => effect.pseudoElement)
                    .filter((name) => name?.startsWith('::view-transition')),
                );
              });
            });
          });
          const groupsAfter = async (action, route) => {
            await Promise.all([ui.waitForURL(`**${route}`), action()]);
            return ui.evaluate(() => globalThis.transitionGroups);
          };
          const travels = (groups) => groups.includes('::view-transition-group(entity-logo)');
          for (const [list, target] of [
            ['/incidentes/', incidentPath(incidente)],
            ['/entidades/', entityPath(oracle.entidadOf(incidente))],
          ]) {
            await open(ui, list);
            const there = await groupsAfter(
              () => ui.locator(`main :is(article, tr) a[href="${target}"]`).first().click(),
              target,
            );
            assert.equal(travels(there), moves, `${reducedMotion}, ${list} to ${target}: ${there}`);
            const back = await groupsAfter(() => ui.locator(`header a[href="${list}"]`).click(), list);
            assert.equal(travels(back), moves, `${reducedMotion}, ${target} to ${list}: ${back}`);
            if (!moves) assert.deepEqual([...there, ...back], [], 'No transition at all');
            assert.equal(
              await ui.evaluate(() => sessionStorage.length),
              0,
              'The path of the last page must not stay in the browser',
            );
          }
          // The mark of the site goes from the opening of the home page to the menu, and back.
          await open(ui, '/');
          for (const [link, route] of [
            ['header a[href="/criterios/"]', '/criterios/'],
            ['header .brand', '/'],
          ]) {
            const groups = await groupsAfter(() => ui.locator(link).click(), route);
            assert.equal(
              groups.includes('::view-transition-group(brand-mark)'),
              moves,
              `${reducedMotion}, to ${route}: ${groups}`,
            );
          }
          await uiContext.close();
        }
      },
    );

    await t.test(
      'the mark of the site stays in view until the end of its way from the home page to the panel',
      async () => {
        const uiContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const ui = await uiContext.newPage();
        // Holds the change of page a moment before it ends, when the mark is in its place.
        await ui.addInitScript(() => {
          addEventListener('pagereveal', async ({ viewTransition }) => {
            if (!viewTransition) return;
            await viewTransition.ready;
            globalThis.held = document
              .getAnimations()
              .filter(({ effect }) => effect.pseudoElement?.startsWith('::view-transition'));
            for (const animation of globalThis.held) {
              animation.pause();
              animation.currentTime = 300;
            }
          });
        });
        await open(ui, '/');
        await Promise.all([ui.waitForURL('**/criterios/'), ui.locator('header a[href="/criterios/"]').click()]);
        await ui.waitForFunction(() => globalThis.held?.length > 0);
        const picture = await ui.screenshot({ clip: { x: 20, y: 18, width: 38, height: 40 } });
        const drawn = await ui.evaluate(async (base64) => {
          const image = await createImageBitmap(
            new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]),
          );
          const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
          canvas.drawImage(image, 0, 0);
          const { data } = canvas.getImageData(0, 0, image.width, image.height);
          // What the eye tells from the paper: the first pixel is a corner without ink.
          const isInk = (_, index) =>
            index % 4 === 0 && [0, 1, 2].some((channel) => Math.abs(data[index + channel] - data[channel]) > 64);
          return (data.filter(isInk).length * 4) / data.length;
        }, picture.toString('base64'));
        assert.ok(drawn > 0.2, `The place of the mark is empty: ${(drawn * 100).toFixed(1)} % of it has ink`);
        await uiContext.close();
      },
    );

    await t.test(
      'on the home page the header joins the hero, and turns solid before the content passes under it',
      async () => {
        const uiContext = await browser.newContext({ viewport: { width: 1000, height: 800 } });
        const ui = await uiContext.newPage();
        const headerFill = () =>
          ui.evaluate(() => {
            const [, , , alpha = 1] = getComputedStyle(document.querySelector('.site-bar'))
              .backgroundColor.match(/[\d.]+/g)
              .map(Number);
            return alpha;
          });
        await open(ui, '/');
        assert.equal(await headerFill(), 0, 'At the top, the drawing of the hero continues behind the header');
        const gap = await ui.evaluate(() => {
          const { bottom } = document.querySelector('.site-bar').getBoundingClientRect();
          return Math.floor(document.querySelector('.hero-mark').getBoundingClientRect().top - bottom);
        });
        await ui.evaluate((distance) => scrollTo({ top: distance, behavior: 'instant' }), gap);
        await ui.waitForFunction(() => scrollY > 0);
        await ui.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await headerFill(), 1, 'The header must be solid when the logo reaches it');
        await open(ui, '/entidades/');
        assert.equal(await headerFill(), 1, 'Every other page has a solid header');
        await uiContext.close();
      },
    );

    await t.test('a logo that shows without scrolling is not deferred', async () => {
      const uiContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const ui = await uiContext.newPage();
      for (const route of ['/', '/incidentes/', '/entidades/']) {
        await open(ui, route);
        const visible = await ui
          .locator('.entity-logo img')
          .evaluateAll((logos) =>
            logos.filter((logo) => logo.getBoundingClientRect().top < innerHeight).map((logo) => logo.loading),
          );
        assert.ok(visible.length > 0, `${route}: expected logos in the first screen`);
        assert.ok(!visible.includes('lazy'), `${route}: the browser must load the first logos at once`);
      }
      await uiContext.close();
    });

    await t.test(
      'risk colors run from red through orange and yellow to blue, everywhere and in both themes',
      async () => {
        const HUES = { critico: [340, 359], alto: [18, 38], medio: [40, 58], bajo: [195, 225] };
        const SELECTORS = [
          ['/incidentes/', '[data-incident-row][data-risk="$"]'],
          ['/entidades/', '[data-entity-row][data-risk="$"]'],
        ];
        for (const colorScheme of ['light', 'dark']) {
          const riskContext = await browser.newContext({ colorScheme });
          const riskPage = await riskContext.newPage();
          /** Hue of the filled blocks and of the label that names the level. */
          const huesOf = (meter) =>
            meter.evaluate((element) => {
              const hue = (color) => {
                const [red, green, blue] = color.match(/[\d.]+/g).map(Number);
                const max = Math.max(red, green, blue);
                const range = max - Math.min(red, green, blue);
                if (range < 40) return -1;
                const sector =
                  max === red
                    ? (green - blue) / range
                    : max === green
                      ? 2 + (blue - red) / range
                      : 4 + (red - green) / range;
                return Math.round((sector * 60 + 360) % 360);
              };
              return [
                getComputedStyle(element.querySelector('i.on')).backgroundColor,
                getComputedStyle(element.parentElement).color,
              ].map(hue);
            });
          const check = async (where, meter, riesgo) => {
            const [from, to] = HUES[riesgo];
            for (const hue of await huesOf(meter)) {
              assert.ok(
                hue >= from && hue <= to,
                `${colorScheme} ${where}: hue ${hue} for ${riesgo}, expected ${from}-${to}`,
              );
            }
          };
          for (const [route, selector] of SELECTORS) {
            await open(riskPage, route);
            for (const riesgo of Object.keys(HUES)) {
              await check(route, riskPage.locator(`${selector.replace('$', riesgo)} .lock-meter`).first(), riesgo);
            }
          }
          await open(riskPage, '/criterios/');
          for (const riesgo of Object.keys(HUES)) {
            const badge = riskPage.locator('.risk', { hasText: RIESGO_TEXT[riesgo] });
            await check('/criterios/', badge.locator('.lock-meter'), riesgo);
          }
          await open(riskPage, '/');
          for (const [query, riesgo] of [
            ['expedientes', 'critico'],
            ['ransomware', 'alto'],
            ['globex', 'medio'],
            ['permisos', 'bajo'],
          ]) {
            await riskPage.locator('[data-search-input]').fill(query);
            const hit = riskPage.locator('[data-search-incidents-list] .lock-meter').first();
            await hit.waitFor();
            await check(`search "${query}"`, hit, riesgo);
          }
          await riskContext.close();
        }
      },
    );

    await t.test('high contrast scrollbar colors invert with the color scheme', async () => {
      for (const [colorScheme, expected] of [
        ['light', 'rgb(0, 0, 0) rgb(255, 255, 255)'],
        ['dark', 'rgb(255, 255, 255) rgb(0, 0, 0)'],
      ]) {
        const contrastContext = await browser.newContext({ contrast: 'more', colorScheme });
        const contrastPage = await contrastContext.newPage();
        await open(contrastPage, '/');
        assert.equal(
          await contrastPage.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor),
          expected,
          `High contrast ${colorScheme} scheme must apply its own scrollbar colors`,
        );
        await contrastContext.close();
      }
    });

    await t.test(
      'the help tooltip has a 44px touch target and stays placed with and without anchor positioning',
      async () => {
        const tipRoute = '/incidente/2024-06-autoridad-tramites-expedientes/';
        for (const anchored of [true, false]) {
          const label = anchored ? 'with anchor positioning' : 'without anchor positioning';
          const touchContext = await browser.newContext({
            viewport: { width: 375, height: 812 },
            hasTouch: true,
            isMobile: true,
          });
          if (!anchored) {
            // Renaming the property makes Chromium treat it as unknown, in both @supports conditions and declarations.
            await touchContext.route('**/*.css', async (route) => {
              const response = await route.fetch();
              await route.fulfill({
                response,
                body: (await response.text()).replaceAll('position-area', 'x-position-area'),
              });
            });
          }
          const touchPage = await touchContext.newPage();
          await open(touchPage, tipRoute);
          assert.equal(
            await touchPage.evaluate(() => matchMedia('(pointer: coarse)').matches),
            true,
            'Expected a coarse pointer',
          );
          const trigger = touchPage.locator('button[aria-label="¿Qué significa Copia archivada?"]').first();
          const hitArea = await trigger.evaluate((button) => {
            const area = getComputedStyle(button, '::after');
            return { width: parseFloat(area.width), height: parseFloat(area.height) };
          });
          assert.ok(
            hitArea.width >= 44 && hitArea.height >= 44,
            `Expected a 44x44px touch target, got ${hitArea.width}x${hitArea.height}`,
          );

          const bubble = touchPage.locator(`#${await trigger.getAttribute('popovertarget')}`);
          assert.equal(await bubble.isVisible(), false, `Tooltip starts hidden ${label}`);
          await trigger.click();
          const bubbleBox = await bubble.boundingBox();
          const triggerBox = await trigger.boundingBox();
          assert.ok(bubbleBox && triggerBox, `Tooltip opens on activation ${label}`);
          assert.ok(
            bubbleBox.x >= 0 &&
              bubbleBox.x + bubbleBox.width <= 375 &&
              bubbleBox.y >= 0 &&
              bubbleBox.y + bubbleBox.height <= 812,
            `Tooltip must fit in the viewport ${label}: ${JSON.stringify(bubbleBox)}`,
          );
          if (anchored) {
            const gap = Math.max(
              triggerBox.y - (bubbleBox.y + bubbleBox.height),
              bubbleBox.y - (triggerBox.y + triggerBox.height),
            );
            assert.ok(gap >= 0 && gap <= 16, `Tooltip must sit next to its trigger, got a ${gap}px gap`);
          } else {
            const bottomGap = 812 - (bubbleBox.y + bubbleBox.height);
            assert.ok(
              bottomGap >= 8 && bottomGap <= 24,
              `Tooltip must dock to the viewport bottom ${label}, got a ${bottomGap}px gap`,
            );
          }
          await touchPage.keyboard.press('Escape');
          assert.equal(await bubble.isVisible(), false, `Tooltip dismisses on Escape ${label}`);
          await trigger.click();
          assert.equal(await bubble.isVisible(), true, `Tooltip reopens ${label}`);
          // Beside the text and away from the bubble, which may be anywhere: its place follows the scroll.
          const { y: bubbleTop } = await bubble.boundingBox();
          await touchPage.mouse.click(4, bubbleTop > 400 ? 200 : 700);
          assert.equal(await bubble.isVisible(), false, `Tooltip light-dismisses ${label}`);
          await touchContext.close();
        }
      },
    );

    await t.test('filtered timelines keep clean spacing and rails, and every sort change is announced', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      const boxOfRail = (locator) =>
        locator.evaluate((rail) => {
          const line = getComputedStyle(rail, '::before');
          return {
            display: line.display,
            bottom: rail.getBoundingClientRect().top + parseFloat(line.top) + parseFloat(line.height),
          };
        });

      // Hidden year groups must not change the spacing of the first visible year.
      await open(ui, '/incidentes/');
      const yearHead = (year) =>
        ui.locator(`[data-year-group][data-year="${year}"]`).evaluate((group) => ({
          label: getComputedStyle(group.querySelector('.tl-year-label')).paddingTop,
          tick: getComputedStyle(group.querySelector('.tl-tick')).marginTop,
        }));
      const firstYearHead = await yearHead('2026');
      const laterYearHead = await yearHead('2024');
      assert.notDeepEqual(laterYearHead, firstYearHead, 'A later visible year keeps its extra spacing');
      const incidentForm = ui.locator('[data-incident-filters]');
      const incidentStatus = incidentForm.locator('[data-filter-status]');
      const incidentSort = incidentForm.locator('[data-filter-sort]');
      await incidentForm.locator('[data-filter-select="anio"]').selectOption('2024');
      assert.deepEqual(
        await yearHead('2024'),
        firstYearHead,
        'The first visible year must align like the first year of the full list',
      );

      // A single visible incident: its rail ends at the dot in year groups and disappears in the flat list.
      const visibleRow = ui.locator('[data-incident-row]:not([hidden])');
      assert.equal(await visibleRow.count(), 1);
      const chronoRail = await boxOfRail(visibleRow.locator('.tl-rail'));
      const chronoDot = await visibleRow.locator('.tl-level').boundingBox();
      assert.ok(
        chronoRail.bottom <= chronoDot.y + chronoDot.height + 1,
        `The rail must end at the last dot (rail ${chronoRail.bottom}px, dot ${chronoDot.y + chronoDot.height}px)`,
      );
      await incidentSort.selectOption('riesgo');
      assert.equal(await visibleRow.count(), 1);
      assert.equal(
        (await boxOfRail(visibleRow.locator('.tl-rail'))).display,
        'none',
        'A single flat row must not draw a rail',
      );
      await incidentForm.locator('[data-filter-select="anio"]').selectOption('2025');
      assert.equal(await visibleRow.count(), 3);
      assert.equal(
        (await boxOfRail(visibleRow.first().locator('.tl-rail'))).display,
        'block',
        'Several flat rows stay connected by the rail',
      );

      // Every sort change must produce a distinct announcement, even when the visible count stays the same.
      const announced = [];
      for (const sort of ['nombre-asc', 'nombre-desc', 'antiguo', 'reciente']) {
        await incidentSort.selectOption(sort);
        announced.push(await textOf(incidentStatus));
      }
      assert.deepEqual(announced, [
        '3 incidentes visibles. Orden: Entidad (A-Z).',
        '3 incidentes visibles. Orden: Entidad (Z-A).',
        '3 incidentes visibles. Orden: Más antiguos.',
        '3 incidentes visibles. Orden: Más recientes.',
      ]);
      await incidentForm.locator('[data-filter-select="anio"]').selectOption('2024');
      assert.equal(
        await textOf(incidentStatus),
        '1 incidente visible.',
        'The default sort is not repeated on filter changes',
      );

      await uiContext.close();
    });

    await t.test(
      'the home charts match the catalog and the page that each figure links to, without JavaScript',
      async () => {
        const uiContext = await browser.newContext({ javaScriptEnabled: false });
        uiContext.setDefaultTimeout(5_000);
        const ui = await uiContext.newPage();
        const countWhere = (matches) => oracle.incidentes.filter(matches).length;
        const charts = ui.locator('[data-home-charts]');
        await open(ui, '/');

        assert.equal(
          await textOf(charts.locator('[data-chart-summary]')),
          '4 confirmados, 1 reportado sin confirmar y 1 desmentido.',
        );

        // Every figure equals the number of incidents that its link lists.
        const figures = await charts.locator('a[data-count]').evaluateAll((links) =>
          links.map((link) => ({
            href: link.getAttribute('href'),
            count: Number(link.dataset.count),
            text: link.textContent.replace(/\s+/g, ' ').trim(),
          })),
        );
        const expected = oracle.filters
          .filter(({ path }) => !['/incidentes/dato/otros/', '/incidentes/dato/por-confirmar/'].includes(path))
          .map(({ path, matches }) => ({ href: path, count: countWhere(matches) }))
          .filter(({ count }) => count > 0);
        assert.deepEqual(
          figures.map(({ href, count }) => `${href} ${count}`).sort(),
          expected.map(({ href, count }) => `${href} ${count}`).sort(),
        );
        for (const { href, count, text } of figures) {
          assert.match(
            text,
            new RegExp(`(^|\\D)${count}(\\D|$)`),
            `${href}: the figure must be readable, not only drawn`,
          );
        }

        // The marks are drawn to scale: the longest one of each chart sets the unit.
        // The two bar charts share one unit, because they stand side by side.
        for (const [chart, selector, dimension] of [
          ['anios', '[data-chart="anios"] a[data-count]', 'height'],
          ['tipo y datos', ':is([data-chart="tipo"], [data-chart="datos"]) a[data-count]', 'width'],
        ]) {
          const marks = await charts
            .locator(selector)
            .evaluateAll(
              (links, side) =>
                links.map((link) => [
                  Number(link.dataset.count),
                  link.querySelector('svg[data-mark]').getBoundingClientRect()[side],
                ]),
              dimension,
            );
          const unit = Math.max(...marks.map(([, size]) => size)) / Math.max(...marks.map(([count]) => count));
          assert.ok(unit > 5, `${chart}: the marks must be visible`);
          for (const [count, size] of marks)
            assert.ok(
              Math.abs(size - count * unit) < 1,
              `${chart}: ${size}px for ${count}, expected ${count * unit}px`,
            );
        }
        // Every mark splits by risk, highest first, as in the legend and the breakdown.
        const order = ['critico', 'alto', 'medio', 'bajo'];
        const splits = await charts.locator('a[data-count]:has([data-mark])').evaluateAll((links) =>
          links.map((link) => {
            const horizontal = Boolean(link.closest('ul'));
            const mark = link.querySelector('[data-mark]').getBoundingClientRect();
            return {
              href: link.getAttribute('href'),
              segments: [...link.querySelectorAll('rect')].map((rect) => {
                const box = rect.getBoundingClientRect();
                const [start, size] = horizontal
                  ? [box.left - mark.left, box.width / mark.width]
                  : [box.top - mark.top, box.height / mark.height];
                return {
                  risk: rect.dataset.risk,
                  start,
                  share: Math.round(size * Number(link.dataset.count) * 10) / 10,
                };
              }),
            };
          }),
        );
        for (const { href, segments } of splits) {
          const { matches } = oracle.filters.find(({ path }) => path === href);
          assert.deepEqual(
            segments.toSorted((a, b) => a.start - b.start).map(({ risk, share }) => `${share} ${risk}`),
            order
              .map(
                (riesgo) => `${countWhere((incidente) => matches(incidente) && incidente.riesgo === riesgo)} ${riesgo}`,
              )
              .filter((part) => !part.startsWith('0 ')),
            href,
          );
        }

        // The categories that name no specific data are explained instead of drawn.
        const foot = charts.locator('[data-charts-foot]');
        assert.ok(
          (await textOf(foot)).includes(
            'No aparecen los que solo registran Otros datos (1) o Alcance por confirmar (1).',
          ),
        );
        assert.deepEqual(await foot.locator('strong').allTextContents(), ['Otros datos', 'Alcance por confirmar']);
        assert.ok((await textOf(foot)).includes('No son todos los que ocurrieron.'));

        // The same figures in one table, without color or pointer.
        await charts.locator('summary').click();
        const table = await charts
          .locator('table')
          .evaluate((element) => [...element.rows].map((row) => [...row.cells].map((cell) => cell.textContent.trim())));
        const rowOf = (label, path) => {
          const { matches } = oracle.filters.find((filter) => filter.path === path);
          return [
            label,
            ...order.map((riesgo) =>
              String(countWhere((incidente) => matches(incidente) && incidente.riesgo === riesgo)),
            ),
            String(countWhere(matches)),
          ];
        };
        assert.deepEqual(table, [
          ['', 'Crítico', 'Alto', 'Medio', 'Bajo', 'Total'],
          ['Año'],
          ...['2026', '2025', '2024'].map((year) => rowOf(year, `/incidentes/anio/${year}/`)),
          ['Tipo de entidad'],
          rowOf('Pública', '/incidentes/tipo-entidad/publica/'),
          rowOf('Privada en Panamá', '/incidentes/tipo-entidad/privada-panama/'),
          rowOf('Multinacional', '/incidentes/tipo-entidad/multinacional/'),
          ['Dato expuesto'],
          rowOf('Datos de contacto', '/incidentes/dato/contacto/'),
          ...[
            ['Cédula', 'cedula'],
            ['Datos de salud', 'salud'],
            ['Datos financieros', 'financieros'],
            ['Credenciales', 'credenciales'],
          ].map(([label, dato]) => rowOf(label, `/incidentes/dato/${dato}/`)),
        ]);
        await uiContext.close();
      },
    );

    await t.test(
      '/mis-entidades/ finds entities, shows only the incidents of the chosen ones, and keeps the list in the browser',
      async () => {
        const own = await browser.newContext();
        const mine = await own.newPage();
        const requests = [];
        const shownIds = () =>
          mine.locator('[data-incident-row]:visible').evaluateAll((rows) => rows.map((row) => row.dataset.id));
        const stored = () => mine.evaluate(() => JSON.parse(localStorage.getItem('esclusas-mis-entidades')));
        const idsOf = (entityId) =>
          oracle.incidentes.filter(({ entidad_id }) => entidad_id === entityId).map(({ id }) => id);
        const search = mine.getByRole('searchbox', { name: 'Agregue una entidad' });
        const chipsOf = (list) =>
          mine
            .locator(`${list} [data-entity]:visible`)
            .evaluateAll((chips) => chips.map((chip) => chip.dataset.entity));
        const found = mine.locator('[data-my-found]');
        const status = mine.locator('[data-my-status]');

        await open(mine, '/mis-entidades/');
        assert.deepEqual(await shownIds(), []);
        for (const section of ['[data-my-chosen]', '[data-my-exposed]', '[data-my-results]']) {
          assert.equal(await mine.locator(section).isVisible(), false, `${section}: nothing to show yet`);
        }
        // Without a search, the page suggests the entities with more incidents.
        const suggested = await chipsOf('[data-my-options]');
        const byIncidents = oracle.entidades
          .toSorted((a, b) => idsOf(b.id).length - idsOf(a.id).length)
          .slice(0, suggested.length);
        assert.ok(suggested.length > 0 && suggested.length <= 8);
        assert.deepEqual(
          suggested.map((id) => idsOf(id).length).sort((a, b) => b - a),
          byIncidents.map(({ id }) => idsOf(id).length),
        );

        // The search forgives accents and knows the short name. Enter adds the first match.
        mine.on('request', (request) => requests.push(request.url()));
        await search.fill('CLINICA');
        assert.deepEqual(await chipsOf('[data-my-options]'), ['clinica-bahia-azul']);
        assert.equal(await found.textContent(), '1 entidad encontrada.');
        await search.press('Enter');
        assert.deepEqual(await chipsOf('[data-my-list]'), ['clinica-bahia-azul']);
        assert.deepEqual(await stored(), ['clinica-bahia-azul']);
        assert.equal(await search.inputValue(), '');
        assert.deepEqual(
          sorted(await shownIds()),
          sorted(idsOf('clinica-bahia-azul')),
          'Expected only the incidents of the chosen entity',
        );
        assert.match(await status.textContent(), /^1 entidad en su lista, 2 incidentes documentados\.$/);
        await search.fill('no existe');
        assert.deepEqual(await chipsOf('[data-my-options]'), []);
        assert.match(await found.textContent(), /^Ninguna entidad coincide/);
        await search.fill('');

        // Every other entity, from the keyboard. Refuted incidents stay listed, but add no exposed data.
        for (const { id, nombre } of oracle.entidades) {
          if (id === 'clinica-bahia-azul') continue;
          await search.fill(nombre);
          await mine.locator(`[data-my-options] [data-entity="${id}"] button`).press('Enter');
          assert.equal(
            await mine.evaluate(() => document.activeElement !== document.body),
            true,
            `${id}: the keyboard must keep its place`,
          );
        }
        assert.equal((await shownIds()).length, oracle.incidentes.length);
        const active = oracle.incidentes.filter(({ estado }) => estado !== 'desmentido');
        const expected = [...new Set(active.flatMap(({ datos_expuestos }) => datos_expuestos))].map((dato) => [
          dato,
          sorted(
            new Set(
              active
                .filter(({ datos_expuestos }) => datos_expuestos.includes(dato))
                .map((incidente) => oracle.entidadOf(incidente).nombre),
            ),
          ),
        ]);
        const cards = await mine
          .locator('[data-category]:visible')
          .evaluateAll((items) =>
            items.map((item) => [
              item.dataset.category,
              [...item.querySelectorAll('[data-category-entity]:not([hidden])')].map((name) => name.textContent.trim()),
            ]),
          );
        assert.deepEqual(
          sorted(cards.map(([dato, names]) => `${dato}: ${sorted(names)}`)),
          sorted(expected.map(([dato, names]) => `${dato}: ${names}`)),
        );

        // A lazy logo would load once its row scrolls into view, and a hovered link could be prefetched.
        await mine.locator('[data-incident-row]').last().scrollIntoViewIfNeeded();
        await mine.locator('[data-incident-row] a').last().hover();
        await mine.waitForTimeout(500);
        assert.equal(await mine.locator('[data-my-entities] img[loading="lazy"]').count(), 0);
        assert.deepEqual(requests, [], 'Choosing entities must not make any request');
        const { violations } = await new AxeBuilder({ page: mine }).withTags(WCAG_TAGS).analyze();
        assert.deepEqual(
          violations.map(({ id }) => id),
          [],
          'axe with every entity chosen',
        );

        await mine.reload({ waitUntil: 'load' });
        assert.equal(
          (await chipsOf('[data-my-list]')).length,
          oracle.entidades.length,
          'The list must survive a reload',
        );
        assert.equal((await shownIds()).length, oracle.incidentes.length);

        // One entity leaves with its chip, and all of them with one button.
        await mine.getByRole('button', { name: /^Quitar .*Clínica/ }).click();
        assert.equal((await shownIds()).length, oracle.incidentes.length - 2);
        assert.equal((await stored()).includes('clinica-bahia-azul'), false);
        await mine.getByRole('button', { name: 'Borrar la lista' }).click();
        assert.equal(await stored(), null, 'Clearing the list must remove it from storage');
        assert.deepEqual(await shownIds(), []);
        assert.equal(await search.evaluate((input) => input === document.activeElement), true);

        // Damaged or unknown stored values are ignored.
        for (const value of ['{', '{"a":1}', '["no-existe", 7]']) {
          await mine.evaluate((text) => localStorage.setItem('esclusas-mis-entidades', text), value);
          await mine.reload({ waitUntil: 'load' });
          assert.equal(await mine.locator('[data-my-chosen]').isVisible(), false, `Stored value ${value}`);
        }
        await own.close();

        const plain = await browser.newContext({ javaScriptEnabled: false });
        const plainPage = await plain.newPage();
        await open(plainPage, '/mis-entidades/');
        assert.equal(
          await plainPage.locator('[data-my-entities]').isVisible(),
          false,
          'Without JavaScript the controls must stay hidden',
        );
        assert.equal(await plainPage.locator('main noscript a[href="/entidades/"]').isVisible(), true);
        await plain.close();
      },
    );

    await t.test(
      'the home charts explain each year on hover and focus, fit a small phone, and pass axe in both themes',
      async () => {
        for (const colorScheme of ['light', 'dark']) {
          const uiContext = await browser.newContext({ colorScheme });
          uiContext.setDefaultTimeout(5_000);
          const ui = await uiContext.newPage();
          for (const width of [1280, 320]) {
            await ui.setViewportSize({ width, height: 900 });
            await open(ui, '/');
            const marks = {
              2024: ui.locator('[data-chart="anios"] a').nth(0),
              2025: ui.locator('[data-chart="anios"] a').nth(1),
              2026: ui.locator('[data-chart="anios"] a').nth(2),
              Pública: ui.locator('[data-chart="tipo"] a').first(),
              Credenciales: ui.locator('[data-chart="datos"] a').last(),
            };
            assert.equal(await ui.locator('[data-chart-tip]:visible').count(), 0);
            for (const [name, breakdown] of [
              ['2024', '1 Crítico'],
              ['2025', '1 Alto 2 Medio'],
              ['2026', '2 Bajo'],
              ['Pública', '1 Crítico 2 Bajo'],
              ['Credenciales', '1 Medio'],
            ]) {
              const column = marks[name];
              for (const reveal of ['hover', 'focus']) {
                if (reveal === 'focus') {
                  await ui.mouse.move(0, 0);
                  // Tab into the column, so that the browser treats the focus as coming from the keyboard.
                  await column.evaluate((element) => {
                    const links = [...document.querySelectorAll('a[href], button, input, summary')].filter(
                      (candidate) => candidate.checkVisibility(),
                    );
                    links[links.indexOf(element) - 1].focus();
                  });
                  await ui.keyboard.press('Tab');
                  assert.equal(await column.evaluate((element) => element === document.activeElement), true);
                } else {
                  await column.hover();
                }
                const tip = column.locator('[data-chart-tip]');
                assert.equal(await tip.isVisible(), true, `${width}px ${reveal}`);
                assert.equal((await tip.innerText()).replace(/\s+/g, ' ').trim(), `${name} ${breakdown}`);
                const box = await tip.boundingBox();
                const total = await column.locator('[data-mark]').boundingBox();
                assert.ok(
                  box.x >= total.x + total.width || box.x + box.width <= total.x || box.y >= total.y + total.height,
                  `${width}px: the breakdown of ${name} must not hide its mark`,
                );
                assert.ok(
                  box.x >= 0 && box.x + box.width <= width,
                  `${width}px: the breakdown of ${name} must stay on the screen`,
                );
              }
              const box = await column.boundingBox();
              assert.ok(box.width >= 24 && box.height >= 24, `${width}px: ${name} must be easy to press`);
              await ui.evaluate(() => document.activeElement.blur());
            }
            assert.equal(
              await ui.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
              true,
              `${width}px: no overflow`,
            );
          }
          const report = await new AxeBuilder({ page: ui }).include('[data-home-charts]').withTags(WCAG_TAGS).analyze();
          assert.deepEqual(
            report.violations.map(({ id }) => id),
            [],
            colorScheme,
          );
          await uiContext.close();
        }
      },
    );

    await t.test('incident lists show the logo of each entity, except on the profile of that entity', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      const fallbackLogo = {
        publica: 'entidad-publica',
        privada_panama: 'entidad-privada',
        multinacional: 'entidad-multinacional',
      };
      const logoOf = ({ id, tipo }) =>
        id === 'autoridad-tramites-ficticia' ? `/logos/${id}.webp` : `/logos/${fallbackLogo[tipo]}.svg`;
      const logosOf = () =>
        ui
          .locator('[data-incident-row]')
          .evaluateAll((rows) =>
            rows.map((row) => [...row.querySelectorAll('img')].map((img) => img.getAttribute('src')).join()),
          );

      for (const width of [1280, 320]) {
        await ui.setViewportSize({ width, height: 900 });
        for (const path of ['/', '/incidentes/']) {
          await open(ui, path);
          const listed = path === '/' ? oracle.incidentes.slice(0, HOME_LATEST_LIMIT) : oracle.incidentes;
          assert.deepEqual(
            await logosOf(),
            listed.map((incidente) => logoOf(oracle.entidadOf(incidente))),
            path,
          );
          const gaps = await ui
            .locator('[data-incident-row]')
            .evaluateAll((rows) =>
              rows.map(
                (row) =>
                  row.querySelector('.tl-entity').getBoundingClientRect().left -
                  row.querySelector('.entity-logo').getBoundingClientRect().right,
              ),
            );
          assert.ok(
            gaps.every((gap) => gap >= 8 && gap <= 16),
            `${path} at ${width}px: the logo sits right before the name (${gaps})`,
          );
        }
      }
      // The rows move to another list when the order is not chronological; the logo goes with them.
      await open(ui, '/incidentes/?orden=nombre-asc');
      assert.deepEqual(
        (await logosOf()).toSorted(),
        oracle.incidentes.map((incidente) => logoOf(oracle.entidadOf(incidente))).toSorted(),
      );
      assert.equal((await logosOf())[0], '/logos/autoridad-tramites-ficticia.webp');

      await open(ui, '/entidad/autoridad-tramites-ficticia/');
      assert.deepEqual(new Set(await logosOf()), new Set(['']), 'The heading of the profile already shows the logo');
      await uiContext.close();
    });

    await t.test('each filter counts what it would show with the others applied, and offers no dead end', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      const pick = (name, value) => ui.locator(`[data-filter-select="${name}"]`).selectOption(value);
      /** Options of a filter as a reader sees them; "x" marks the ones that cannot be chosen. */
      const optionsOf = (name) =>
        ui
          .locator(`[data-filter-select="${name}"]`)
          .evaluate((select) =>
            [...select.options]
              .filter((option) => !option.hidden)
              .map((option) => `${option.disabled ? 'x ' : ''}${option.text}`),
          );
      const closedTextOf = (name) =>
        ui
          .locator(`[data-filter-select="${name}"]`)
          .evaluate((select) => select.querySelector('selectedcontent').textContent.trim());

      await open(ui, '/incidentes/');
      assert.deepEqual(await optionsOf('anio'), ['Todos', '2026 (2)', '2025 (3)', '2024 (1)']);
      assert.equal(await closedTextOf('anio'), 'Todos', 'The label above already names the filter');
      const gaps = await ui
        .locator('.filter-select-wrap')
        .evaluateAll((wraps) => wraps.map((wrap) => wrap.offsetWidth - wrap.querySelector('select').offsetWidth));
      assert.deepEqual(
        new Set(gaps),
        new Set([0]),
        'The chevron sits on the edge of the wrapper, so the wrapper must fit its control',
      );
      await pick('riesgo', 'alto');
      assert.deepEqual(await optionsOf('anio'), ['Todos', 'x 2026 (0)', '2025 (1)', 'x 2024 (0)']);
      assert.deepEqual(
        await optionsOf('riesgo'),
        ['Todos', 'Crítico (1)', 'Alto (1)', 'Medio (2)', 'Bajo (2)'],
        'A filter ignores its own value',
      );
      await pick('riesgo', 'bajo');
      assert.equal(await closedTextOf('riesgo'), 'Bajo (2)');
      await pick('dato', 'contacto');
      assert.equal(await textOf(ui.locator('[data-filter-count]')), '1');
      assert.equal(await closedTextOf('riesgo'), 'Bajo (1)', 'The closed control must agree with the list');
      await ui.locator('[data-filter-reset]').click();
      assert.deepEqual(await optionsOf('anio'), ['Todos', '2026 (2)', '2025 (3)', '2024 (1)']);
      assert.equal(await closedTextOf('riesgo'), 'Todos');

      // A static filter page holds only its own rows: it cannot count the other values of its dimension under more filters.
      await open(ui, '/incidentes/anio/2025/');
      assert.deepEqual(await optionsOf('riesgo'), ['Todos', 'x Crítico (0)', 'Alto (1)', 'Medio (2)', 'x Bajo (0)']);
      assert.deepEqual(await optionsOf('anio'), ['Todos', '2026 (2)', '2025 (3)', '2024 (1)']);
      await pick('riesgo', 'alto');
      assert.deepEqual(await optionsOf('anio'), ['Todos', '2026', '2025', '2024']);

      // The control names the open page also when the address writes its value with hyphens.
      await open(ui, '/incidentes/dato/por-confirmar/');
      assert.equal(await closedTextOf('dato'), 'Alcance por confirmar (1)');
      assert.equal(await textOf(ui.locator('[data-filter-count]')), '1');

      await open(ui, '/entidades/');
      await pick('tipo', 'publica');
      assert.deepEqual(await optionsOf('riesgo'), ['Todos', 'Crítico (1)', 'x Alto (0)', 'x Medio (0)', 'Bajo (1)']);
      assert.deepEqual(await optionsOf('sector'), [
        'Todos',
        'Gobierno central (1)',
        'Gobierno local (1)',
        'x Salud (0)',
        'x Telecomunicaciones (0)',
      ]);
      await ui.locator('[data-filter-reset]').click();
      await ui.locator('[data-filter-search]').fill('clinica');
      assert.deepEqual(await optionsOf('tipo'), [
        'Todos',
        'x Pública (0)',
        'Privada en Panamá (1)',
        'x Multinacional (0)',
      ]);
      await uiContext.close();
    });

    await t.test(
      'the search understands plurals and everyday words, and the arrow keys walk through the results',
      async () => {
        const uiContext = await browser.newContext();
        uiContext.setDefaultTimeout(5_000);
        const ui = await uiContext.newPage();
        await open(ui, '/');
        const searchInput = ui.locator('[data-search-input]');
        const entityHits = ui.locator('[data-search-entities-list] a');
        const incidentHits = ui.locator('[data-search-incidents-list] a');
        const focusedHref = () =>
          ui.evaluate(() => document.activeElement?.getAttribute('href') ?? document.activeElement?.id);

        await searchInput.fill('clínicas');
        await entityHits.first().waitFor();
        assert.deepEqual(await hrefsOf(entityHits), ['/entidad/clinica-bahia-azul/']);
        assert.doesNotMatch(
          await textOf(entityHits.first()),
          /[·•|]/,
          'A result reads as text, without separator characters',
        );
        for (const query of ['hackeo', 'hackearon', 'ciberataques']) {
          await searchInput.fill(query);
          assert.deepEqual(
            await hrefsOf(incidentHits),
            ['/incidente/2025-11-globex-datos-acceso/', '/incidente/2025-02-clinica-bahia-azul-ransomware/'],
            query,
          );
        }

        await searchInput.fill('tramites');
        const hits = [...(await hrefsOf(entityHits)), ...(await hrefsOf(incidentHits))];
        assert.equal(hits.length, 3);
        const backgroundOf = (hit) => hit.evaluate((element) => getComputedStyle(element).backgroundColor);
        assert.notEqual(
          await backgroundOf(entityHits.first()),
          await backgroundOf(incidentHits.first()),
          'Enter opens the first result, so it must stand out',
        );
        for (const href of [...hits, hits.at(-1)]) {
          await ui.keyboard.press('ArrowDown');
          assert.equal(await focusedHref(), href);
        }
        for (const href of [hits[1], hits[0], 'buscador-esclusas']) {
          await ui.keyboard.press('ArrowUp');
          assert.equal(await focusedHref(), href);
        }
        assert.equal(
          await ui.locator('[data-search-panel]').isVisible(),
          true,
          'Going back to the field keeps the results',
        );
        await ui.keyboard.press('ArrowDown');
        await ui.keyboard.press('ArrowDown');
        await Promise.all([ui.waitForURL(`**${hits[1]}`), ui.keyboard.press('Enter')]);

        await open(ui, '/entidades/');
        await ui.locator('[data-filter-search]').fill('municipios');
        assert.deepEqual(await hrefsOf(ui.locator('[data-entity-row]:not([hidden]) th a')), [
          '/entidad/municipio-rio-claro/',
        ]);
        await uiContext.close();

        // The "/" shortcut needs a keyboard, so touch screens do not advertise it.
        const touchContext = await browser.newContext({
          viewport: { width: 375, height: 812 },
          hasTouch: true,
          isMobile: true,
        });
        const touch = await touchContext.newPage();
        await open(touch, '/');
        assert.equal(await touch.locator('[data-search-kbd]').isVisible(), false);
        await touchContext.close();
      },
    );

    await t.test('the entity directory stripes only visible rows and announces every sort change', async () => {
      const uiContext = await browser.newContext();
      const ui = await uiContext.newPage();
      for (const [width, target] of [
        [1280, 'cell'],
        [375, 'row'],
      ]) {
        await ui.setViewportSize({ width, height: 900 });
        await open(ui, '/entidades/');
        const entityForm = ui.locator('[data-entity-filters]');
        const entitySort = entityForm.locator('[data-filter-sort]');
        const visibleBackgrounds = () =>
          ui
            .locator('[data-entity-row]:not([hidden])')
            .evaluateAll(
              (rows, kind) => rows.map((row) => getComputedStyle(kind === 'cell' ? row.cells[0] : row).backgroundColor),
              target,
            );
        const [band, plain] = await visibleBackgrounds();
        assert.notEqual(band, plain, `${width}px: expected alternating rows`);
        await entityForm.locator('[data-filter-select="riesgo"]').selectOption('alto');
        assert.deepEqual(await visibleBackgrounds(), [band], `${width}px: a lone visible row takes the first stripe`);
        await entityForm.locator('[data-filter-select="riesgo"]').selectOption('');
        await entityForm.locator('[data-filter-select="tipo"]').selectOption('publica');
        assert.deepEqual(await visibleBackgrounds(), [band, plain], `${width}px: filtered rows must keep alternating`);
        await ui.locator('[data-entity-row]:not([hidden])').first().hover();
        assert.notEqual((await visibleBackgrounds())[0], band, `${width}px: hover must still highlight a striped row`);

        await entitySort.selectOption('nombre-asc');
        const byName = await textOf(entityForm.locator('[data-filter-status]'));
        await entitySort.selectOption('antiguo');
        const oldest = await textOf(entityForm.locator('[data-filter-status]'));
        assert.deepEqual(
          [byName, oldest],
          ['2 entidades visibles. Orden: Nombre (A-Z).', '2 entidades visibles. Orden: Menos recientes.'],
        );
      }
      await uiContext.close();
    });

    await t.test(
      'the home search returns focus on Escape and renders a pre-filled query once the index loads',
      async () => {
        const uiContext = await browser.newContext();
        const ui = await uiContext.newPage();

        // Escape inside the results returns focus to the input without reopening the panel.
        await open(ui, '/');
        const searchInput = ui.locator('[data-search-input]');
        const searchPanel = ui.locator('[data-search-panel]');
        await searchInput.fill('tramites');
        await searchPanel.waitFor({ state: 'visible' });
        await ui.locator('[data-search-entities-list] a').first().focus();
        await ui.keyboard.press('Escape');
        assert.equal(await searchPanel.isVisible(), false, 'Escape must close the results');
        assert.equal(
          await ui.evaluate(() => document.activeElement?.id),
          'buscador-esclusas',
          'Escape must return focus to the search input',
        );
        assert.equal(await searchInput.inputValue(), 'tramites', 'Escape from the results keeps the query');
        await uiContext.close();

        // Home search with a pre-filled query (as after a form restore) and a slow index.
        const slowContext = await browser.newContext();
        let releaseIndex;
        const indexGate = new Promise((done) => {
          releaseIndex = done;
        });
        await slowContext.route('**/datos/incidentes.json', async (route) => {
          await indexGate;
          await route.continue();
        });
        const slow = await slowContext.newPage();
        await open(slow, '/');
        const slowInput = slow.locator('[data-search-input]');
        const slowPanel = slow.locator('[data-search-panel]');
        const indexLoaded = slow.waitForResponse('**/datos/incidentes.json');
        await slowInput.evaluate((input) => {
          input.value = 'clinica';
        });
        await slowInput.focus();
        assert.equal(await slowPanel.isVisible(), false, 'The panel must not open empty while the index loads');
        // Leaving the field before the index arrives must not open the panel behind the reader.
        await slowInput.blur();
        releaseIndex();
        await (await indexLoaded).finished();
        await slow.waitForTimeout(200);
        assert.equal(
          await slowPanel.isVisible(),
          false,
          'The panel must stay closed when the input lost focus during the load',
        );
        await slowInput.focus();
        await slowPanel.waitFor({ state: 'visible' });
        assert.deepEqual(await hrefsOf(slow.locator('[data-search-entities-list] a')), [
          '/entidad/clinica-bahia-azul/',
        ]);

        // The same slow load, keeping focus: results appear without typing again.
        let releaseSecond;
        const secondGate = new Promise((done) => {
          releaseSecond = done;
        });
        await slowContext.unroute('**/datos/incidentes.json');
        await slowContext.route('**/datos/incidentes.json', async (route) => {
          await secondGate;
          await route.continue();
        });
        await open(slow, '/');
        await slowInput.evaluate((input) => {
          input.value = 'clinica';
        });
        await slowInput.focus();
        assert.equal(await slowPanel.isVisible(), false, 'The panel must not open empty while the index loads');
        releaseSecond();
        await slowPanel.waitFor({ state: 'visible' });
        assert.deepEqual(await hrefsOf(slow.locator('[data-search-entities-list] a')), [
          '/entidad/clinica-bahia-azul/',
        ]);
        await slowContext.close();
      },
    );

    await t.test('axe finds no WCAG 2.1 A or AA violation on any route or open search dropdown', async () => {
      // axe is injected through the browser protocol, so it runs under the strict CSP: no bypassCSP context.
      const context = await browser.newContext();
      const axePage = await context.newPage();
      const results = [];
      const recordAxe = (route, report) => {
        results.push({
          route,
          violations: report.violations.map(({ id, impact, help, nodes }) => ({
            id,
            impact,
            help,
            targets: nodes.map((node) => node.target.join(' ')),
          })),
          passes: report.passes.length,
          incomplete: report.incomplete.map(({ id, nodes }) => ({
            id,
            targets: nodes.map((node) => node.target.join(' ')),
          })),
          inapplicable: report.inapplicable.length,
        });
      };
      for (const route of [...oracle.routes, '/ruta-inexistente/']) {
        const response = await axePage.goto(`${baseUrl}${route}`, { waitUntil: 'load' });
        assert.equal(response.status(), route === '/ruta-inexistente/' ? 404 : 200, route);
        recordAxe(route, await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());
      }
      // Also run axe on / with live search results open, and on /entidades/ with a base-select picker open.
      await open(axePage, '/');
      await axePage.locator('[data-search-input]').fill('tramites');
      await axePage.locator('[data-search-panel]').waitFor({ state: 'visible' });
      recordAxe('/?search=tramites', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());

      await open(axePage, '/entidades/');
      const axeRiskSelect = axePage.locator('[data-entity-filters] [data-filter-select="riesgo"]');
      await axeRiskSelect.click();
      recordAxe('/entidades/?picker=riesgo', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());
      await axePage.keyboard.press('Escape');
      await axePage.locator('[data-entity-filters] [data-filter-search]').fill('clinica');
      recordAxe('/entidades/?q=clinica', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());

      await open(axePage, '/incidentes/?orden=riesgo');
      recordAxe('/incidentes/?orden=riesgo', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());

      // Mobile viewport (375x812): compact single-row header with zero-JS native popover menu.
      const mobileContext = await browser.newContext({
        javaScriptEnabled: false,
        viewport: { width: 375, height: 812 },
      });
      const mobileNoJs = await mobileContext.newPage();
      await open(mobileNoJs, '/incidentes/');
      const headerBox = await mobileNoJs.locator('.site-header').boundingBox();
      assert.ok(
        headerBox && headerBox.height <= 64,
        `Expected compact single-row mobile header, got ${headerBox?.height}px`,
      );
      assert.equal(
        await mobileNoJs.locator('#site-menu').isVisible(),
        false,
        'Mobile popover menu should start closed',
      );
      const menuTrigger = mobileNoJs.locator('.mobile-menu-trigger');
      assert.equal(await menuTrigger.isVisible(), true, 'Mobile menu trigger should be visible');
      await menuTrigger.click();
      const mobileLinks = await hrefsOf(mobileNoJs.locator('#site-menu a'));
      for (const section of MAIN_SECTIONS) {
        assert.ok(mobileLinks.includes(section), `Mobile menu should expose ${section} without JavaScript`);
      }
      assert.equal(
        await mobileNoJs.locator('#site-menu a').first().isVisible(),
        true,
        'Mobile menu links should become visible',
      );
      await mobileNoJs.keyboard.press('Escape');
      // Mobile popover menu must dismiss on Escape without JavaScript.
      await mobileNoJs.locator('#site-menu').waitFor({ state: 'hidden' });
      // Zero-JS hides the progressive citation copy button on /datos/ and the header theme toggle.
      assert.equal(await themeSwitch(mobileNoJs).count(), 0, 'Header theme toggle stays hidden without JavaScript');
      await open(mobileNoJs, '/datos/');
      assert.equal(
        await mobileNoJs.locator('[data-copy-wrap]').isVisible(),
        false,
        '/datos/: copy button stays hidden without JavaScript',
      );
      // Mobile entity directory hides thead completely (display: none) to avoid shifted column headers.
      await open(mobileNoJs, '/entidades/');
      const mobileTheadDisplay = await mobileNoJs
        .locator('.directory thead')
        .evaluate((el) => getComputedStyle(el).display);
      assert.equal(mobileTheadDisplay, 'none', 'Stacked mobile .directory must hide thead with display: none');
      await mobileContext.close();

      await axePage.setViewportSize({ width: 375, height: 812 });
      await open(axePage, '/incidentes/');
      const mobileToggleBox = await themeSwitch(axePage).boundingBox();
      const mobileMenuBox = await axePage.locator('.mobile-menu-trigger').boundingBox();
      assert.ok(mobileToggleBox && mobileMenuBox, 'Mobile header must display both theme toggle and menu trigger');
      assert.ok(
        mobileToggleBox.x + mobileToggleBox.width <= mobileMenuBox.x,
        `Theme toggle must appear to the left of Menú on mobile (toggle right=${mobileToggleBox.x + mobileToggleBox.width}, menu left=${mobileMenuBox.x})`,
      );
      recordAxe('/incidentes/?mobile=closed', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());
      await axePage.locator('.mobile-menu-trigger').click();
      await axePage.locator('#site-menu').waitFor({ state: 'visible' });
      const mobileOverflow = await axePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(mobileOverflow, false, 'Open mobile menu must not cause horizontal overflow at 375px');
      recordAxe('/incidentes/?mobile=open', await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze());
      await axePage.keyboard.press('Escape');

      // Dark color scheme WCAG AA contrast audit across core views.
      const darkContext = await browser.newContext({ colorScheme: 'dark' });
      const darkPage = await darkContext.newPage();
      for (const route of [
        '/',
        '/entidades/',
        '/incidentes/',
        '/incidente/2024-06-autoridad-tramites-expedientes/',
        '/datos/',
        '/criterios/',
      ]) {
        await open(darkPage, route);
        recordAxe(`${route}?scheme=dark`, await new AxeBuilder({ page: darkPage }).withTags(WCAG_TAGS).analyze());
      }
      await darkContext.close();
      await context.close();

      writeArtifact(
        'axe.json',
        {
          tags: WCAG_TAGS,
          browser: `chromium ${browser.version()}`,
          bypassCSP: false,
          routes: results,
        },
        baseUrl,
      );

      for (const result of results) {
        assert.ok(result.passes > 0, `${result.route}: expected axe to evaluate rules`);
        assert.deepEqual(result.violations, [], `${result.route}: ${JSON.stringify(result.violations, null, 2)}`);
      }
    });
  } finally {
    await browser?.close();
    stopped = await run(ASTRO_BIN, ['preview', 'stop'], dir);
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(stopped.status, 0, `Expected the preview server to stop:\n${stopped.output}`);
  if (baseUrl) await assert.rejects(fetch(baseUrl), 'Expected the preview server to be down after the test');
});
