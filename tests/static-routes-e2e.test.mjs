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
const CONTACT_MAILBOX = 'contacto@esclusas.org';

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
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
  exposicion_configuracion: 'Exposición por mala configuración',
  otro: 'Otro',
};
const TIPO_ENTIDAD_TEXT = { publica: 'Pública', privada_panama: 'Privada de Panamá', multinacional: 'Multinacional' };
const DATO_TEXT = {
  cedula: 'Cédula',
  salud: 'Datos de salud',
  financieros: 'Datos financieros',
  credenciales: 'Credenciales',
  biometricos: 'Datos biométricos',
  contacto: 'Datos de contacto',
  otros: 'Otros datos',
};

const STATIC_ROUTES = ['/', '/incidentes/', '/entidades/', '/manifiesto/', '/criterios/', '/datos/'];
const MAIN_SECTIONS = ['/incidentes/', '/entidades/', '/datos/', '/criterios/', '/manifiesto/'];
const FOOTER_LINKS = ['/datos/', '/manifiesto/', '/criterios/', '/rss.xml'];
const DATA_FILES = ['/datos/incidentes.json', '/datos/incidentes.csv', '/rss.xml'];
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
  for (const entry of ['package.json', 'tsconfig.json', 'astro.config.mjs', 'cloudflare.config.ts', 'public', 'src', 'config']) {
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
      .map((file) => trimDeep(parseYaml(readFileSync(join(FIXTURES_DIR, collection, file), 'utf-8'), { schema: 'core' })));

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
      path: `/incidentes/dato/${dato}/`,
      matches: (incidente) => incidente.datos_expuestos.includes(dato),
    })),
  ];

  return {
    entidades,
    incidentes,
    entidadOf,
    incidentesDe,
    filters,
    routes: [
      ...STATIC_ROUTES,
      ...filters.map((filter) => filter.path),
      ...incidentes.map(incidentPath),
      ...entidades.map(entityPath),
    ],
    reincidentes: entidades.filter(
      (entidad) => incidentesDe(entidad).filter((incidente) => incidente.estado !== 'desmentido').length > 1,
    ),
    actualizado: incidentes.map((incidente) => incidente.fecha_revision).sort().at(-1),
  };
}

/** The enum filter pages exist even when no incident matches them. */
const ENUM_FILTER_ROUTES = [
  ...Object.keys(RIESGO_TEXT).map((riesgo) => `/incidentes/riesgo/${riesgo}/`),
  ...Object.keys(TIPO_ENTIDAD_TEXT).map((tipo) => `/incidentes/tipo-entidad/${filterSlug(tipo)}/`),
  ...Object.keys(DATO_TEXT).map((dato) => `/incidentes/dato/${dato}/`),
];

const sorted = (list) => [...list].sort();
const linesOf = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const sitemapUrls = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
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
      assert.match(home, /<dt>Entidades registradas<\/dt>\s*<dd>0<\/dd>/);
      assert.match(home, /<dt>Incidentes documentados<\/dt>\s*<dd>0<\/dd>/);
      assert.match(home, /<dt>Entidades reincidentes<\/dt>\s*<dd>0<\/dd>/);
      assert.ok(home.includes('Aún no hay incidentes publicados'), 'Expected the home page to explain the empty registry');
      assert.ok(!home.includes('<article'), 'Expected no incident entry on the empty home page');
      assert.ok(!home.includes('/incidentes/anio/'), 'Expected no year filter without incidents');
      for (const route of ENUM_FILTER_ROUTES) assert.ok(home.includes(`href="${route}"`), `Expected a link to ${route}`);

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
    });

    useContent(dir, FIXTURES_DIR);

    await t.test('the validator scans layouts, components, and styles, and needs the allowlist for the contact mailbox', async () => {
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
      ];
      for (const leak of leaks) writeFileSync(join(copy, leak.file), leak.text);
      const leaked = await validate();
      assert.equal(leaked.status, 1, `Expected the planted leaks to fail:\n${leaked.output}`);
      for (const leak of leaks) assert.match(leaked.stderr, reportOf(leak.file, leak.rule));
      assert.match(leaked.stderr, /^validate: 3 problem\(s\) found$/m);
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
        assert.ok(line.startsWith('src/pages/criterios.astro:'), `Expected the mailbox only in criterios.astro: ${line}`);
      }
      appendFileSync(allowlist, '\n');
    });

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
    const assertSecurityHeaders = (response, path) => {
      for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
        assert.equal(response.headers.get(header), value, `${path}: ${header}`);
      }
    };

    const stylesheets = new Set();

    await t.test('every HTML route answers 200 with the full CSP header and no inline code', async () => {
      for (const route of oracle.routes) {
        const { response, text: html } = await probe(route);
        assert.equal(response.status, 200, route);
        assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8', route);
        assert.equal(response.headers.get('access-control-allow-origin'), null, `${route}: unexpected CORS header`);
        assertSecurityHeaders(response, route);

        assert.match(html, /^<!DOCTYPE html><html lang="es-PA">/, route);
        assert.ok(!/http-equiv/i.test(html), `${route}: the CSP must travel as an HTTP header, not as a meta element`);
        assert.ok(!/<(?:script|style)\b/i.test(html), `${route}: unexpected script or style element`);
        assert.ok(!/\sstyle\s*=/i.test(html), `${route}: unexpected inline style attribute`);
        assert.ok(!/\son[a-z]+\s*=/i.test(html), `${route}: unexpected inline event handler`);
        assert.ok(!/(?:src|href|srcset)\s*=\s*["']?\s*data:/i.test(html), `${route}: unexpected data: URI`);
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
    });

    await t.test('the stylesheets under /_astro/ are immutable and load nothing from elsewhere', async () => {
      assert.ok(stylesheets.size > 0, 'Expected at least one stylesheet');
      for (const href of stylesheets) {
        const { response, text: css } = await probe(href);
        assert.equal(response.status, 200, href);
        assert.equal(response.headers.get('content-type'), 'text/css; charset=utf-8', href);
        assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable', href);
        assert.equal(response.headers.get('access-control-allow-origin'), null, `${href}: unexpected CORS header`);
        assertSecurityHeaders(response, href);
        assert.ok(css.length > 0, `${href}: expected a non-empty stylesheet`);
        assert.ok(!/@import/i.test(css), `${href}: unexpected @import`);
        assert.ok(!/url\(/i.test(css), `${href}: unexpected url() reference (fonts, images, or data: URIs)`);
      }
    });

    await t.test('the sitemap lists exactly the public routes, and robots.txt and the favicons are served', async () => {
      const index = await probe('/sitemap-index.xml');
      assert.equal(index.response.status, 200);
      assert.equal(index.response.headers.get('content-type'), 'application/xml');
      assert.deepEqual(sitemapUrls(index.text), [`${SITE}/sitemap-0.xml`]);

      const sitemap = await probe('/sitemap-0.xml');
      assert.equal(sitemap.response.status, 200);
      assert.equal(sitemap.response.headers.get('content-type'), 'application/xml');
      assert.deepEqual(sorted(sitemapUrls(sitemap.text)), sorted(oracle.routes.map((route) => `${SITE}${route}`)));
      assert.ok(!sitemap.text.includes('404'), 'Expected the 404 page to stay out of the sitemap');

      const robots = await probe('/robots.txt');
      assert.equal(robots.response.status, 200);
      assert.equal(robots.response.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.deepEqual(linesOf(robots.text), ['User-agent: *', 'Allow: /', `Sitemap: ${SITE}/sitemap-index.xml`]);

      const svg = await probe('/favicon.svg');
      assert.equal(svg.response.status, 200);
      assert.equal(svg.response.headers.get('content-type'), 'image/svg+xml');
      assert.match(svg.text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      assert.ok(!/<script|\son[a-z]+\s*=|href\s*=|url\(|<style|\sstyle\s*=/i.test(svg.text), 'Expected a self-contained favicon.svg');

      const ico = await probe('/favicon.ico');
      assert.equal(ico.response.status, 200);
      assert.equal(ico.response.headers.get('content-type'), 'image/vnd.microsoft.icon');
      // ICONDIR: reserved 0, type 1 (icon), then the number of images.
      assert.deepEqual([...ico.body.subarray(0, 4)], [0, 0, 1, 0]);
      assert.ok(ico.body.readUInt16LE(4) >= 1, 'Expected at least one image in favicon.ico');

      for (const file of [index, sitemap, robots, svg, ico]) {
        assert.equal(file.response.headers.get('access-control-allow-origin'), null);
      }
    });

    await t.test('a path without its trailing slash redirects, and an unknown path gets the noindex 404 page', async () => {
      for (const route of ['/incidentes/', '/entidades/', incidentPath(oracle.incidentes[0]), oracle.filters[0].path]) {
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
        assert.match(html, /<link rel="stylesheet" href="\/_astro\/[\w.-]+\.css">/, path);
        assert.ok(html.includes('href="/"'), `${path}: expected a way back to the home page`);
      }
    });

    await t.test('CORS stays strictly on the data and feed files', async () => {
      for (const file of DATA_FILES) {
        const { response } = await probe(file);
        assert.equal(response.status, 200, file);
        assert.equal(response.headers.get('access-control-allow-origin'), '*', file);
        assertSecurityHeaders(response, file);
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
      const scripts = readdirSync(assets, { recursive: true }).filter((file) => /\.m?js$/.test(String(file)));
      assert.deepEqual(scripts, [], 'Expected no client-side JavaScript in this block');
    });

    browser = await chromium.launch();

    const hrefsOf = (locator) => locator.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    const textOf = async (locator) => (await locator.innerText()).trim();
    const open = async (page, path) => {
      const response = await page.goto(`${baseUrl}${path}`, { waitUntil: 'load' });
      assert.equal(response.status(), 200, path);
    };
    /** Addresses of the entries that a page lists, in order. */
    const listedIncidents = (page) => hrefsOf(page.locator('main article h3 a'));

    const noScript = await browser.newContext({ javaScriptEnabled: false });
    const page = await noScript.newPage();

    await t.test('without JavaScript, every page renders inside the layout and every internal link answers 200', async () => {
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
        assert.equal(await page.locator('main#contenido').count(), 1, `${route}: expected one main landmark`);
        assert.equal(await page.locator('body a').first().getAttribute('href'), '#contenido', `${route}: expected the skip link first`);
        const navigation = await hrefsOf(page.getByRole('navigation', { name: 'Principal' }).locator('a'));
        for (const section of MAIN_SECTIONS) assert.ok(navigation.includes(section), `${route}: expected ${section} in the main navigation`);
        const footer = page.locator('body > footer');
        const footerLinks = await hrefsOf(footer.locator('a'));
        for (const link of FOOTER_LINKS) assert.ok(footerLinks.includes(link), `${route}: expected ${link} in the footer`);
        const footerText = await textOf(footer);
        for (const license of ['MIT', 'CC BY 4.0']) assert.ok(footerText.includes(license), `${route}: expected ${license} in the footer`);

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
        assert.equal(await meta('meta[property="og:type"]'), route.startsWith('/incidente/') ? 'article' : 'website', route);
        assert.equal(await meta('meta[property="og:description"]'), description, route);
        assert.equal(await meta('meta[property="og:title"]'), title, route);
        assert.equal(await meta('meta[property="og:locale"]'), 'es_PA', route);
        assert.equal(await meta('meta[property="og:site_name"]'), 'Esclusas', route);
        assert.equal(await meta('link[rel="alternate"][type="application/rss+xml"]', 'href'), '/rss.xml', route);
        assert.deepEqual(sorted(await hrefsOf(page.locator('head link[rel="icon"]'))), ['/favicon.ico', '/favicon.svg'], route);
        assert.equal(await page.locator('head meta[name="robots"]').count(), 0, `${route}: a public page must stay indexable`);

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
      for (const file of [...DATA_FILES, '/favicon.ico', '/favicon.svg', ...stylesheets]) {
        assert.ok(linked.has(file), `Expected a link to ${file}`);
      }
      assert.ok(externalLinks > 0, 'Expected the crawl to meet the external source links and leave them alone');
    });

    await t.test('without JavaScript, the home page shows the totals, the latest incidents, and every filter', async () => {
      await open(page, '/');
      const totals = await page.locator('main dl').first().evaluate((list) =>
        Object.fromEntries(
          [...list.querySelectorAll('dt')].map((term) => [term.textContent.trim(), term.nextElementSibling.textContent.trim()]),
        ),
      );
      assert.deepEqual(totals, {
        'Entidades registradas': String(oracle.entidades.length),
        'Incidentes documentados': String(oracle.incidentes.length),
        'Entidades reincidentes': String(oracle.reincidentes.length),
        'Última revisión editorial': '20 de mayo de 2026',
      });
      assert.equal(oracle.actualizado, '2026-05-20', 'The expected date above assumes this latest review date');
      assert.equal(await page.locator(`main dl time[datetime="${oracle.actualizado}"]`).count(), 1);

      assert.deepEqual(await listedIncidents(page), oracle.incidentes.slice(0, HOME_LATEST_LIMIT).map(incidentPath));
      const links = await hrefsOf(page.locator('main a'));
      assert.ok(links.includes('/incidentes/'), 'Expected a link to the complete list');
      const filterLinks = await hrefsOf(page.getByRole('navigation', { name: 'Filtros del registro' }).locator('a'));
      assert.deepEqual(sorted(filterLinks), sorted(oracle.filters.map((filter) => filter.path)));
    });

    await t.test('without JavaScript, /incidentes/ lists every incident newest first and each filter lists its matches', async () => {
      await open(page, '/incidentes/');
      assert.deepEqual(await listedIncidents(page), oracle.incidentes.map(incidentPath));
      const filterNavigation = page.getByRole('navigation', { name: 'Filtros del registro' });
      assert.deepEqual(sorted(await hrefsOf(filterNavigation.locator('a'))), sorted(oracle.filters.map((filter) => filter.path)));

      for (const incidente of oracle.incidentes) {
        const entidad = oracle.entidadOf(incidente);
        const entry = page.locator(`main article:has(h3 a[href="${incidentPath(incidente)}"])`);
        const text = await textOf(entry);
        for (const expected of [incidente.titulo, incidente.resumen, entidad.nombre, RIESGO_TEXT[incidente.riesgo], ESTADO_TEXT[incidente.estado]]) {
          assert.ok(text.includes(expected), `${incidente.id}: expected "${expected}" in its entry`);
        }
        assert.equal(await entry.locator(`time[datetime="${incidente.fecha_publicacion}"]`).count(), 1, incidente.id);
        assert.equal(await entry.locator(`a[href="${entityPath(entidad)}"]`).count(), 1, incidente.id);
      }

      const empty = [];
      for (const filter of oracle.filters) {
        const matches = oracle.incidentes.filter(filter.matches);
        await open(page, filter.path);
        assert.deepEqual(await listedIncidents(page), matches.map(incidentPath), filter.path);
        // The filter navigation marks the page that is open and announces the same count that the page lists.
        const current = page.getByRole('navigation', { name: 'Filtros del registro' }).locator('[aria-current="page"]');
        assert.equal(await current.getAttribute('href'), filter.path);
        const option = await textOf(current.locator('xpath=..'));
        assert.match(option, new RegExp(`\\(${matches.length}\\)$`), `${filter.path}: expected its count in "${option}"`);
        if (matches.length === 0) {
          empty.push(filter.path);
          assert.ok((await textOf(page.locator('main'))).includes('Ningún incidente'), `${filter.path}: expected an empty state`);
        }
      }
      assert.deepEqual(empty, ['/incidentes/dato/biometricos/'], 'The fixtures leave exactly this filter without incidents');
    });

    await t.test('without JavaScript, each incident page shows the complete record', async () => {
      for (const incidente of oracle.incidentes) {
        const route = incidentPath(incidente);
        const entidad = oracle.entidadOf(incidente);
        await open(page, route);
        const main = page.locator('main');
        const text = await textOf(main);
        const lines = linesOf(text);

        assert.equal(await textOf(page.locator('h1')), incidente.titulo);
        assert.ok((await textOf(main.locator(`a[href="${entityPath(entidad)}"]`).first())).includes(entidad.nombre), route);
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
          assert.equal(await main.locator(`a[href="/incidentes/dato/${dato}/"]`).count(), 1, `${route}: link to ${dato}`);
        }

        // Each line of the long texts stays on a line of its own.
        for (const field of ['hechos', 'respuesta_entidad', 'recomendaciones']) {
          for (const line of linesOf(incidente[field])) {
            assert.ok(lines.includes(line), `${route}: expected the ${field} line "${line}"`);
          }
        }

        // Timeline.
        for (const fecha of [incidente.fecha_incidente, incidente.fecha_publicacion, incidente.fecha_revision].filter(Boolean)) {
          assert.ok((await main.locator(`time[datetime="${fecha}"]`).count()) >= 1, `${route}: expected the date ${fecha}`);
        }
        assert.equal(text.includes('Fecha del incidente'), Boolean(incidente.fecha_incidente), `${route}: fecha_incidente`);

        // Sources, in their order, each followed by its archived copy when it has one.
        const external = (await hrefsOf(main.locator('a[href]'))).filter((href) => /^https?:/.test(href));
        assert.deepEqual(
          external,
          incidente.fuentes.flatMap((fuente) => (fuente.url_archivo ? [fuente.url, fuente.url_archivo] : [fuente.url])),
          route,
        );
        for (const fuente of incidente.fuentes) {
          for (const expected of [fuente.titulo, fuente.medio]) assert.ok(text.includes(expected), `${route}: expected "${expected}"`);
          assert.ok((await main.locator(`time[datetime="${fuente.fecha}"]`).count()) >= 1, `${route}: source date ${fuente.fecha}`);
        }

        // Corrections log.
        const headings = await main.locator('h2').allInnerTexts();
        for (const heading of ['Hechos', 'Respuesta de la entidad', 'Recomendaciones', 'Fuentes']) {
          assert.ok(headings.includes(heading), `${route}: expected the section "${heading}"`);
        }
        assert.equal(headings.includes('Correcciones'), Boolean(incidente.correcciones), `${route}: corrections section`);
        for (const correccion of incidente.correcciones ?? []) {
          assert.ok(text.includes(correccion.descripcion), `${route}: expected the correction "${correccion.descripcion}"`);
          assert.ok((await main.locator(`time[datetime="${correccion.fecha}"]`).count()) >= 1, `${route}: correction date`);
        }
      }

      // Literal expectations for values that the page formats.
      await open(page, '/incidente/2024-06-autoridad-tramites-expedientes/');
      const formatted = await textOf(page.locator('main'));
      for (const expected of ['150,000', '28 de mayo de 2024', '12 de junio de 2024', '2 de septiembre de 2024', '1 de julio de 2024']) {
        assert.ok(formatted.includes(expected), `Expected "${expected}" in the formatted record`);
      }
      // Markup inside a record is shown as text, never interpreted.
      await open(page, '/incidente/2025-02-clinica-bahia-azul-ransomware/');
      assert.ok((await textOf(page.locator('main'))).includes('<script>alert("prueba")</script>'));
      assert.equal(await page.locator('script').count(), 0);
    });

    await t.test('without JavaScript, the directory and the entity profiles show each entity and its history', async () => {
      await open(page, '/entidades/');
      assert.deepEqual(await hrefsOf(page.locator('main article h2 a')), oracle.entidades.map(entityPath));

      for (const entidad of oracle.entidades) {
        const count = oracle.incidentesDe(entidad).length;
        const substantiated = oracle.incidentesDe(entidad).filter((incidente) => incidente.estado !== 'desmentido').length;
        const text = await textOf(page.locator(`main article:has(h2 a[href="${entityPath(entidad)}"])`));
        for (const expected of [
          entidad.nombre,
          entidad.sector,
          TIPO_ENTIDAD_TEXT[entidad.tipo],
          count === 1 ? '1 incidente' : `${count} incidentes`,
          ...(entidad.siglas ? [entidad.siglas] : []),
          ...(entidad.nombres_anteriores ?? []),
        ]) {
          assert.ok(text.includes(expected), `${entidad.id}: expected "${expected}" in the directory`);
        }
        assert.equal(text.includes('Reincidente'), substantiated > 1, `${entidad.id}: repeat marker`);
      }
      // A refuted rumor ("desmentido") must never turn an entity into a repeat offender.
      assert.deepEqual(oracle.reincidentes, []);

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
          assert.ok(text.includes(expected), `${route}: expected "${expected}"`);
        }
        // The history reads from the oldest incident to the newest.
        assert.deepEqual(await listedIncidents(page), oracle.incidentesDe(entidad).map(incidentPath).reverse(), route);
      }
    });

    await t.test('without JavaScript, /criterios/ explains every status and risk level and publishes the contact mailbox', async () => {
      await open(page, '/criterios/');
      const main = page.locator('main');
      const text = (await textOf(main)).toLowerCase();
      for (const label of [...Object.values(ESTADO_TEXT), ...Object.values(RIESGO_TEXT), 'Multinacional', 'Cloudflare', 'cookies']) {
        assert.ok(text.includes(label.toLowerCase()), `Expected /criterios/ to explain "${label}"`);
      }
      const mailbox = main.locator(`a[href="mailto:${CONTACT_MAILBOX}"]`);
      assert.equal(await mailbox.count(), 1);
      assert.equal(await textOf(mailbox), CONTACT_MAILBOX);
    });

    await noScript.close();

    await t.test('with JavaScript, no route reports a CSP violation, a console message, a page error, or a failed request', async () => {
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
      strict.on('console', (message) => events.console.push({ url: strict.url(), type: message.type(), text: message.text() }));
      strict.on('pageerror', (error) => events.pageErrors.push({ url: strict.url(), error: String(error) }));
      strict.on('requestfailed', (request) => events.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
      strict.on('response', (response) => {
        if (response.status() >= 400) events.badResponses.push({ url: response.url(), status: response.status() });
      });

      for (const route of oracle.routes) {
        await open(strict, route);
        const rules = await strict.evaluate(() => [...document.styleSheets].reduce((total, sheet) => total + sheet.cssRules.length, 0));
        assert.ok(rules > 0, `${route}: expected the external stylesheet to apply under the CSP`);
      }
      const visited = structuredClone(events);

      // The not-found page: the browser itself logs the 404 of the document, and nothing else.
      const missing = `${baseUrl}/ruta-inexistente/`;
      const notFound = await strict.goto(missing, { waitUntil: 'load' });
      assert.equal(notFound.status(), 404);
      assert.equal(await strict.locator('h1').count(), 1);
      const notFoundEvents = {
        violations: events.violations.slice(visited.violations.length),
        console: events.console.slice(visited.console.length),
        pageErrors: events.pageErrors.slice(visited.pageErrors.length),
        failedRequests: events.failedRequests.slice(visited.failedRequests.length),
        badResponses: events.badResponses.slice(visited.badResponses.length),
      };

      // Control: the same collector reports an inline style that the CSP blocks.
      const beforeControl = events.violations.length;
      await open(strict, '/');
      await strict.evaluate(() => {
        const style = document.createElement('style');
        style.textContent = 'body { outline: 1px solid red; }';
        document.head.append(style);
      });
      for (let attempt = 0; attempt < 200 && events.violations.length === beforeControl; attempt++) {
        await strict.waitForTimeout(25);
      }
      const control = events.violations.slice(beforeControl);
      await context.close();

      writeArtifact('csp-violations.json', {
        csp: CSP,
        browser: `chromium ${browser.version()}`,
        routes: oracle.routes,
        ...visited,
        notFound: { url: '/ruta-inexistente/', ...notFoundEvents },
        control: { injected: 'inline <style> element', reported: control },
      }, baseUrl);

      assert.deepEqual(visited, { violations: [], console: [], pageErrors: [], failedRequests: [], badResponses: [] });
      assert.deepEqual(notFoundEvents.violations, []);
      assert.deepEqual(notFoundEvents.pageErrors, []);
      assert.deepEqual(notFoundEvents.failedRequests, []);
      assert.deepEqual(notFoundEvents.badResponses, [{ url: missing, status: 404 }]);
      assert.deepEqual(notFoundEvents.console.map((message) => message.type), ['error']);
      assert.match(notFoundEvents.console[0].text, /status of 404/);
      assert.deepEqual(
        control.map((violation) => [violation.directive, violation.blockedURI, violation.disposition]),
        [['style-src-elem', 'inline', 'enforce']],
        'Expected the collector to report the inline style of the control',
      );
    });

    await t.test('axe finds no WCAG 2.1 A or AA violation on any route', async () => {
      // axe is injected through the browser protocol, so it runs under the strict CSP: no bypassCSP context.
      const context = await browser.newContext();
      const axePage = await context.newPage();
      const results = [];
      for (const route of [...oracle.routes, '/ruta-inexistente/']) {
        const response = await axePage.goto(`${baseUrl}${route}`, { waitUntil: 'load' });
        assert.equal(response.status(), route === '/ruta-inexistente/' ? 404 : 200, route);
        const { violations, passes, incomplete, inapplicable } = await new AxeBuilder({ page: axePage }).withTags(WCAG_TAGS).analyze();
        results.push({
          route,
          violations: violations.map(({ id, impact, help, nodes }) => ({ id, impact, help, targets: nodes.map((node) => node.target.join(' ')) })),
          passes: passes.length,
          incomplete: incomplete.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target.join(' ')) })),
          inapplicable: inapplicable.length,
        });
      }
      await context.close();

      writeArtifact('axe.json', {
        tags: WCAG_TAGS,
        browser: `chromium ${browser.version()}`,
        bypassCSP: false,
        routes: results,
      }, baseUrl);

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
