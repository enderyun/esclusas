/**
 * Open data exports: pure tests for src/lib/export.ts, then one end-to-end run
 * that builds the synthetic fixtures, serves them with `astro preview`
 * (workerd), and compares the live responses against an oracle that reads the
 * YAML sources on its own, without importing the export module.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import { dirname, join, resolve } from 'node:path';
import { before, describe, it, test } from 'node:test';
import rss from '@astrojs/rss';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const ASTRO_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'astro');
const VALIDATE_SCRIPT = join(REPO_ROOT, 'scripts', 'validate.ts');
const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'content');
const ARTIFACT_FILE = join(REPO_ROOT, 'test-results', 'open-data-exports.json');
const ASSETS_DIR = '.cloudflare/output/v1/workers/default/assets';

const SITE = 'https://esclusas.org';
const BOM = String.fromCharCode(0xfeff);
const CSV_HEADER =
  'id,url,entidad_id,entidad_nombre,entidad_siglas,entidad_tipo,entidad_sector,estado,tipo_incidente,' +
  'fecha_publicacion,fecha_incidente,riesgo,personas_afectadas,titulo,resumen,datos_expuestos,alcance_panama,' +
  'fuentes_total,fuente_principal_url,fecha_revision,correcciones_total,' +
  'entidad_grupo_sector,eventos_total,seguimiento_investigacion,seguimiento_sancion,seguimiento_aviso_afectados,' +
  'seguimiento_ultima_novedad';
const CSV_COLUMNS = CSV_HEADER.split(',');
const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];
const RSS_ELEMENTS = [
  'channel',
  'description',
  'guid',
  'item',
  'language',
  'lastBuildDate',
  'link',
  'pubDate',
  'rss',
  'title',
];

// ---------------------------------------------------------------------------
// Independent readers for the published formats
// ---------------------------------------------------------------------------

/**
 * Strict RFC 4180 reader: records end with CRLF, and a quote inside a quoted
 * field is doubled. Returns one array per record with `{ value, quoted }` cells.
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let i = 0;
  while (i < text.length) {
    let value = '';
    const quoted = text[i] === '"';
    if (quoted) {
      i++;
      for (;;) {
        if (i >= text.length) throw new Error('Unterminated quoted field');
        if (text[i] === '"' && text[i + 1] === '"') {
          value += '"';
          i += 2;
        } else if (text[i] === '"') {
          i++;
          break;
        } else {
          value += text[i++];
        }
      }
    } else {
      while (i < text.length && text[i] !== ',' && text[i] !== '\r') {
        if (text[i] === '"' || text[i] === '\n')
          throw new Error(`Quote or line feed in an unquoted field at offset ${i}`);
        value += text[i++];
      }
    }
    row.push({ value, quoted });
    if (text[i] === ',') {
      i++;
    } else if (text.startsWith('\r\n', i)) {
      rows.push(row);
      row = [];
      i += 2;
    } else {
      throw new Error(`Expected "," or CRLF at offset ${i}`);
    }
  }
  if (row.length > 0) throw new Error('The last record does not end with CRLF');
  return rows;
}

/** Parses a CSV export and returns its records as `{ column: { value, quoted } }` objects. */
function readCsv(text) {
  assert.ok(text.startsWith(BOM), 'Expected the CSV to start with a byte order mark');
  const [header, ...records] = parseCsv(text.slice(BOM.length));
  assert.equal(header.map((cell) => cell.value).join(','), CSV_HEADER);
  return records.map((record) => {
    assert.equal(record.length, CSV_COLUMNS.length, 'Expected one cell per column');
    return Object.fromEntries(CSV_COLUMNS.map((column, index) => [column, record[index]]));
  });
}

/**
 * Minimal XML well-formedness check: an XML declaration, one root element,
 * balanced tags, quoted attributes, and text without a raw "<", a bare "&",
 * or "]]>". Returns the element names in document order.
 *
 * Hand-written because Node has no XML parser and a test does not justify a
 * new dependency. Comments, CDATA, and DOCTYPE are rejected: the feed must
 * not contain them.
 */
function assertWellFormedXml(xml) {
  const name = String.raw`[A-Za-z_][\w.:-]*`;
  const token = new RegExp(String.raw`<\?xml [^?<>]*\?>|<(/?)(${name})((?:\s+${name}="[^"<]*")*)\s*(/?)>|([^<]+)`, 'y');
  const open = [];
  const elements = [];
  let roots = 0;
  let index = 0;
  while (index < xml.length) {
    token.lastIndex = index;
    const match = token.exec(xml);
    assert.ok(match, `Malformed XML at offset ${index}: ${JSON.stringify(xml.slice(index, index + 40))}`);
    const [whole, closing, element, , selfClosing, text] = match;
    if (text !== undefined) {
      assert.ok(open.length > 0 || text.trim() === '', `Text outside the root element at offset ${index}`);
      assert.ok(!/&(?!(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text), `Bare "&" at offset ${index}`);
      assert.ok(!text.includes(']]>'), `"]]>" in text at offset ${index}`);
    } else if (element === undefined) {
      assert.equal(index, 0, 'The XML declaration must open the document');
    } else if (closing) {
      assert.equal(open.pop(), element, `Unbalanced </${element}> at offset ${index}`);
    } else {
      if (open.length === 0) roots++;
      elements.push(element);
      if (!selfClosing) open.push(element);
    }
    index += whole.length;
  }
  assert.deepEqual(open, [], 'Unclosed elements');
  assert.equal(roots, 1, 'Expected exactly one root element');
  return elements;
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Decodes one level of XML (or HTML) character references. */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (reference, body) => {
    if (body[0] !== '#') return ENTITIES[body] ?? reference;
    return String.fromCodePoint(body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : Number(body.slice(1)));
  });
}

/** The items of a feed, with the still-encoded text of each child element. */
function rssItems(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => {
    const field = (element) => new RegExp(`<${element}(?: [^>]*)?>([\\s\\S]*?)</${element}>`).exec(body)?.[1];
    return {
      title: field('title'),
      link: field('link'),
      guid: field('guid'),
      permaLink: /<guid isPermaLink="true">/.test(body),
      pubDate: field('pubDate'),
      description: field('description'),
    };
  });
}

// ---------------------------------------------------------------------------
// Pure export module
// ---------------------------------------------------------------------------

const sampleEntidad = (overrides = {}) => ({
  id: 'autoridad-ficticia',
  nombre: 'Autoridad Ficticia de Datos',
  siglas: 'AFD',
  nombres_anteriores: ['Dirección Ficticia de Datos'],
  tipo: 'publica',
  sector: 'gobierno central',
  ...overrides,
});

const sampleIncidente = (overrides = {}) => ({
  id: '2026-03-autoridad-ficticia-filtracion',
  entidad_id: 'autoridad-ficticia',
  estado: 'confirmado',
  tipo_incidente: 'filtracion',
  fecha_publicacion: '2026-03-15',
  fecha_incidente: '2026-03-10',
  riesgo: 'critico',
  personas_afectadas: 15000,
  titulo: 'Filtración de expedientes',
  resumen: 'Una base de datos quedó expuesta.',
  hechos: 'Primera línea de los hechos.\nSegunda línea de los hechos.',
  datos_expuestos: ['cedula', 'contacto'],
  datos_expuestos_detalle: 'Nombres completos y teléfonos.',
  respuesta_entidad: 'La entidad publicó un comunicado oficial.',
  recomendaciones: 'Cambie sus claves de acceso.',
  fuentes: [
    {
      titulo: 'Comunicado oficial',
      url: 'https://autoridad.example.org/comunicado',
      url_archivo: 'https://web.archive.org/web/20260315120000/https://autoridad.example.org/comunicado',
      medio: 'Autoridad Ficticia de Datos',
      fecha: '2026-03-15',
      tipo: 'oficial',
    },
    {
      titulo: 'Nota de prensa',
      url: 'https://diario.example.net/nota',
      medio: 'Diario de Prueba',
      fecha: '2026-03-16',
      tipo: 'prensa',
    },
  ],
  fecha_revision: '2026-03-20',
  correcciones: [{ fecha: '2026-03-20', descripcion: 'Se corrigió la cifra de personas afectadas.' }],
  ...overrides,
});

function omit(record, ...keys) {
  const copy = { ...record };
  for (const key of keys) delete copy[key];
  return copy;
}

/** An incident published and reviewed on `fecha`, without optional dates. */
const datedIncidente = (id, fecha, overrides = {}) =>
  omit(
    sampleIncidente({ id, fecha_publicacion: fecha, fecha_revision: fecha, ...overrides }),
    'fecha_incidente',
    'correcciones',
  );

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('export: pure builders for the open data files', () => {
  let buildJsonExport;
  let buildCsvExport;
  let buildRssData;
  let buildUpdatesRssData;
  before(async () => {
    ({ buildJsonExport, buildCsvExport, buildRssData, buildUpdatesRssData } = await import('../src/lib/export.ts'));
  });

  const builders = () => [buildJsonExport, buildCsvExport, buildRssData, buildUpdatesRssData];
  const csvRows = (entidades, incidentes) => readCsv(buildCsvExport(entidades, incidentes, { site: SITE }));
  const renderFeed = async (entidades, incidentes) =>
    (await rss(buildRssData(entidades, incidentes, { site: SITE }))).text();

  describe('every builder', () => {
    it('leaves its inputs untouched', () => {
      const entidades = deepFreeze([sampleEntidad()]);
      const incidentes = deepFreeze([
        datedIncidente('2024-01-viejo', '2024-01-10'),
        datedIncidente('2026-03-nuevo', '2026-03-15'),
      ]);
      // Sorting in place would throw on the frozen array and reorder a catalog that other pages share.
      for (const build of builders()) build(entidades, incidentes, { site: SITE });
      assert.deepEqual(
        incidentes.map((incidente) => incidente.id),
        ['2024-01-viejo', '2026-03-nuevo'],
      );
    });

    it('never reads the clock: the output is identical at any build time', (t) => {
      const entidades = [sampleEntidad()];
      const incidentes = [sampleIncidente(), datedIncidente('2025-11-otro', '2025-11-04')];
      const snapshot = () =>
        JSON.stringify(
          [[], incidentes].map((list) => builders().map((build) => build(entidades, list, { site: SITE }))),
        );

      t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2020, 0, 1) });
      const early = snapshot();
      t.mock.timers.setTime(Date.UTC(2031, 5, 15, 23, 59, 59));
      assert.equal(snapshot(), early);
    });

    it('fails loudly instead of exporting a dangling entity or a relative url', () => {
      for (const build of builders()) {
        assert.throws(() => build([], [sampleIncidente()], { site: SITE }), /autoridad-ficticia/);
        assert.throws(() => build([sampleEntidad()], [sampleIncidente()], { site: undefined }), /site/);
      }
    });
  });

  describe('buildJsonExport', () => {
    const ENVELOPE = {
      esquema: 'esclusas/incidentes@1',
      licencia: 'CC-BY-4.0',
      atribucion: 'Esclusas (https://esclusas.org)',
    };

    it('exports an empty catalog with total 0, no incidents, and a null actualizado', () => {
      const expected = { ...ENVELOPE, actualizado: null, total: 0, incidentes: [] };
      assert.deepEqual(buildJsonExport([], [], { site: SITE }), expected);
      assert.deepEqual(buildJsonExport([sampleEntidad()], [], { site: SITE }), expected);
    });

    it('replaces entidad_id with the entity, adds the canonical url, and keeps every other field', () => {
      const entidad = sampleEntidad();
      const incidente = sampleIncidente();
      const { entidad_id: _entidadId, ...fields } = incidente;
      const exported = buildJsonExport([entidad], [incidente], { site: SITE });
      assert.deepEqual(exported, {
        ...ENVELOPE,
        actualizado: '2026-03-20',
        total: 1,
        incidentes: [
          { ...fields, url: 'https://esclusas.org/incidente/2026-03-autoridad-ficticia-filtracion/', entidad },
        ],
      });
      assert.ok(!JSON.stringify(exported).includes('entidad_id'));
    });

    it('omits absent optional fields instead of writing null', () => {
      const entidad = omit(sampleEntidad(), 'siglas', 'nombres_anteriores');
      const absent = ['fecha_incidente', 'personas_afectadas', 'datos_expuestos_detalle', 'correcciones'];
      const json = JSON.stringify(buildJsonExport([entidad], [omit(sampleIncidente(), ...absent)], { site: SITE }));
      for (const text of ['null', 'siglas', 'nombres_anteriores', ...absent]) {
        assert.ok(!json.includes(text), `Unexpected "${text}" in ${json}`);
      }
    });

    it('builds the same url for a site with or without a trailing slash, as a string or a URL', () => {
      for (const site of ['https://esclusas.org', 'https://esclusas.org/', new URL('https://esclusas.org')]) {
        const [exported] = buildJsonExport([sampleEntidad()], [sampleIncidente()], { site }).incidentes;
        assert.equal(exported.url, 'https://esclusas.org/incidente/2026-03-autoridad-ficticia-filtracion/');
      }
    });

    it('orders incidents by fecha_publicacion descending, then id ascending, whatever the input order', () => {
      const incidentes = [
        datedIncidente('2026-03-b', '2026-03-15'),
        datedIncidente('2025-01-z', '2025-01-02'),
        datedIncidente('2026-03-a', '2026-03-15'),
        datedIncidente('2026-03-c', '2026-03-16'),
      ];
      const serialize = (list) => JSON.stringify(buildJsonExport([sampleEntidad()], list, { site: SITE }));
      assert.deepEqual(
        JSON.parse(serialize(incidentes)).incidentes.map((incidente) => incidente.id),
        ['2026-03-c', '2026-03-a', '2026-03-b', '2025-01-z'],
      );
      assert.equal(serialize(incidentes.toReversed()), serialize(incidentes));
    });

    it('reports the latest fecha_revision as actualizado, not the latest publication', () => {
      const incidentes = [
        datedIncidente('2026-03-nuevo', '2026-03-15', { fecha_revision: '2026-03-16' }),
        datedIncidente('2024-01-viejo', '2024-01-10', { fecha_revision: '2026-05-01' }),
      ];
      assert.equal(buildJsonExport([sampleEntidad()], incidentes, { site: SITE }).actualizado, '2026-05-01');
    });
  });

  describe('buildCsvExport', () => {
    it('exports an empty catalog as the byte order mark, the header, and one CRLF', () => {
      assert.equal(buildCsvExport([], [], { site: SITE }), `${BOM}${CSV_HEADER}\r\n`);
    });

    it('writes quoted text, bare numbers, "|"-joined categories, and CRLF line ends', () => {
      assert.equal(
        buildCsvExport([sampleEntidad()], [sampleIncidente()], { site: SITE }),
        `${BOM}${CSV_HEADER}\r\n` +
          '"2026-03-autoridad-ficticia-filtracion",' +
          '"https://esclusas.org/incidente/2026-03-autoridad-ficticia-filtracion/",' +
          '"autoridad-ficticia","Autoridad Ficticia de Datos","AFD","publica","gobierno central",' +
          '"confirmado","filtracion","2026-03-15","2026-03-10","critico",15000,' +
          '"Filtración de expedientes","Una base de datos quedó expuesta.","cedula|contacto",,' +
          '2,"https://autoridad.example.org/comunicado","2026-03-20",1,,0,,,,\r\n',
      );
    });

    it('leaves absent optional values empty, counts zero corrections, and keeps a numeric zero', () => {
      const entidad = omit(sampleEntidad(), 'siglas');
      const incidente = omit(sampleIncidente(), 'fecha_incidente', 'personas_afectadas', 'correcciones');
      const [row] = csvRows([entidad], [incidente]);
      for (const column of ['entidad_siglas', 'fecha_incidente', 'personas_afectadas', 'alcance_panama']) {
        assert.deepEqual(row[column], { value: '', quoted: false }, column);
      }
      assert.deepEqual(row.correcciones_total, { value: '0', quoted: false });

      const [zero] = csvRows([entidad], [{ ...incidente, personas_afectadas: 0 }]);
      assert.deepEqual(zero.personas_afectadas, { value: '0', quoted: false });
    });

    it('keeps long prose out of the CSV', () => {
      const incidente = sampleIncidente();
      const csv = buildCsvExport([sampleEntidad()], [incidente], { site: SITE });
      for (const field of ['hechos', 'respuesta_entidad', 'recomendaciones', 'datos_expuestos_detalle']) {
        assert.ok(!csv.includes(incidente[field].split('\n')[0]), `Unexpected ${field} in the CSV`);
      }
    });

    it('round-trips quotes, commas, and line breaks through an RFC 4180 parser', () => {
      const nombre = 'Autoridad "Ficticia", S.A.';
      const titulo = 'Comillas "dobles", comas, y punto y coma;';
      const resumen = 'Dijo "no hay brecha", pero\nla hubo; costo: 1,5 millones.\r\nFin "".';
      const rows = csvRows(
        [sampleEntidad({ nombre })],
        [sampleIncidente({ titulo, resumen }), datedIncidente('2025-01-otro', '2025-01-02')],
      );
      assert.deepEqual(
        rows.map((row) => row.id.value),
        ['2026-03-autoridad-ficticia-filtracion', '2025-01-otro'],
      );
      assert.deepEqual(rows[0].entidad_nombre, { value: nombre, quoted: true });
      assert.deepEqual(rows[0].titulo, { value: titulo, quoted: true });
      assert.deepEqual(rows[0].resumen, { value: resumen, quoted: true });
    });

    it('prefixes an apostrophe to text cells that start with = + - @ tab or carriage return', () => {
      for (const trigger of FORMULA_TRIGGERS) {
        const payload = `${trigger}cmd|' /C calc'!A0`;
        const entidad = sampleEntidad({ nombre: payload, siglas: payload, sector: payload });
        const incidente = sampleIncidente({
          titulo: payload,
          resumen: payload,
          alcance_panama: payload,
          personas_afectadas: payload,
        });
        const [row] = csvRows([entidad], [incidente]);
        for (const column of [
          'entidad_nombre',
          'entidad_siglas',
          'entidad_sector',
          'titulo',
          'resumen',
          'alcance_panama',
          'personas_afectadas',
        ]) {
          assert.deepEqual(
            row[column],
            { value: `'${payload}`, quoted: true },
            `${JSON.stringify(trigger)} in ${column}`,
          );
        }
      }
    });

    it('neutralizes "+15.000" as text but writes a numeric personas_afectadas unchanged', () => {
      const [text] = csvRows([sampleEntidad()], [sampleIncidente({ personas_afectadas: '+15.000' })]);
      assert.deepEqual(text.personas_afectadas, { value: "'+15.000", quoted: true });
      const [number] = csvRows([sampleEntidad()], [sampleIncidente({ personas_afectadas: 15000 })]);
      assert.deepEqual(number.personas_afectadas, { value: '15000', quoted: false });
    });

    it('leaves a trigger character alone when it is not the first character', () => {
      const resumen = 'a=b+c-d@e';
      const [row] = csvRows([sampleEntidad()], [sampleIncidente({ resumen })]);
      assert.deepEqual(row.resumen, { value: resumen, quoted: true });
    });
  });

  describe('buildUpdatesRssData', () => {
    const evento = (fecha, descripcion = 'La fiscalía abre una investigación.') => ({
      fecha,
      descripcion,
      fuente: 'https://diario.example.net/nota',
    });

    it('merges developments and corrections, newest first, with a stable link to each one', () => {
      const incidente = sampleIncidente({
        eventos: [evento('2026-03-16'), evento('2026-03-18', 'Primera <b>'), evento('2026-03-18', 'Segunda')],
      });
      const { items } = buildUpdatesRssData([sampleEntidad()], [incidente], { site: SITE });
      assert.deepEqual(
        items.map(({ link }) => link.split('#')[1]),
        ['correccion-2026-03-20', 'evento-2026-03-18', 'evento-2026-03-18-2', 'evento-2026-03-16'],
      );
      assert.equal(items[0].title, 'Corrección en AFD: Filtración de expedientes');
      assert.equal(items[1].title, 'Novedad en AFD: Filtración de expedientes');
      assert.equal(items[1].description, 'Primera &lt;b&gt;');
      assert.equal(items[1].pubDate.toISOString(), '2026-03-18T17:00:00.000Z');
    });

    it('keeps the 50 newest entries and is empty for a catalog without updates', () => {
      const eventos = Array.from({ length: 60 }, (_, index) =>
        evento(new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10)),
      );
      const incidente = omit(sampleIncidente({ eventos }), 'correcciones');
      const { items } = buildUpdatesRssData([sampleEntidad()], [incidente], { site: SITE });
      assert.equal(items.length, 50);
      assert.ok(items[0].link.endsWith('#evento-2026-03-01'));
      assert.deepEqual(
        buildUpdatesRssData([sampleEntidad()], [omit(sampleIncidente(), 'correcciones')], { site: SITE }).items,
        [],
      );
    });
  });

  describe('buildRssData', () => {
    const itemIds = (data) => data.items.map((item) => item.link.replace(`${SITE}/incidente/`, '').replace(/\/$/, ''));

    it('renders an empty catalog as a channel in es-PA without items or lastBuildDate', async () => {
      const data = buildRssData([], [], { site: SITE });
      assert.deepEqual(data.items, []);

      const xml = await renderFeed([], []);
      assert.deepEqual([...new Set(assertWellFormedXml(xml))].sort(), [
        'channel',
        'description',
        'language',
        'link',
        'rss',
        'title',
      ]);
      assert.match(xml, /<rss version="2\.0">/);
      assert.match(xml, /<link>https:\/\/esclusas\.org\/<\/link>/);
      assert.match(xml, /<language>es-PA<\/language>/);
    });

    it('keeps only the 30 newest incidents, in export order, cutting inside a date tie by id', () => {
      const pad = (value) => String(value).padStart(2, '0');
      // n00 and n01 share 2025-01-01, n02 and n03 share 2025-01-02, and so on; n34 stands alone.
      const incidentes = Array.from({ length: 35 }, (_, index) =>
        datedIncidente(`2025-01-n${pad(index)}`, `2025-01-${pad(1 + Math.floor(index / 2))}`),
      );
      const expected = ['2025-01-n34'];
      for (let even = 32; even >= 4; even -= 2) expected.push(`2025-01-n${pad(even)}`, `2025-01-n${pad(even + 1)}`);

      const data = buildRssData([sampleEntidad()], incidentes.toReversed(), { site: SITE });
      assert.equal(data.items.length, 30);
      assert.deepEqual(itemIds(data), expected.slice(0, 30));
      assert.equal(itemIds(data).at(-1), '2025-01-n04');
    });

    it('titles an item with the siglas, or the nombre when the entity has none, and links its canonical page', () => {
      const [withSiglas] = buildRssData([sampleEntidad()], [sampleIncidente()], { site: SITE }).items;
      assert.equal(withSiglas.title, 'AFD: Filtración de expedientes');
      assert.equal(withSiglas.link, 'https://esclusas.org/incidente/2026-03-autoridad-ficticia-filtracion/');

      const [withoutSiglas] = buildRssData([omit(sampleEntidad(), 'siglas')], [sampleIncidente()], {
        site: SITE,
      }).items;
      assert.equal(withoutSiglas.title, 'Autoridad Ficticia de Datos: Filtración de expedientes');
    });

    it('dates each item at noon in Panama, so UTC keeps the calendar day', () => {
      for (const fecha of ['2026-03-15', '2025-12-31', '2026-01-01']) {
        const [item] = buildRssData([sampleEntidad()], [datedIncidente('2026-01-fecha', fecha)], { site: SITE }).items;
        assert.equal(item.pubDate.toISOString(), `${fecha}T17:00:00.000Z`);
      }
    });

    it('stamps lastBuildDate with the latest fecha_revision at noon -0500', () => {
      const incidentes = [
        datedIncidente('2026-03-nuevo', '2026-03-15', { fecha_revision: '2026-03-16' }),
        datedIncidente('2024-01-viejo', '2024-01-10', { fecha_revision: '2026-03-20' }),
      ];
      const { customData } = buildRssData([sampleEntidad()], incidentes, { site: SITE });
      assert.ok(
        customData.includes('<lastBuildDate>Fri, 20 Mar 2026 12:00:00 -0500</lastBuildDate>'),
        `Unexpected channel data: ${customData}`,
      );
    });

    it('describes an item with its summary, status, and risk in Spanish', () => {
      const incidente = sampleIncidente({ estado: 'reportado_sin_confirmar', riesgo: 'critico' });
      const [item] = buildRssData([sampleEntidad()], [incidente], { site: SITE }).items;
      for (const text of ['Una base de datos quedó expuesta.', 'reportado sin confirmar', 'crítico']) {
        assert.ok(item.description.includes(text), `Expected "${text}" in ${item.description}`);
      }
    });

    it('renders hostile text as inert, well-formed XML with a permalink guid', async () => {
      const titulo = 'Aviso <script>alert("x")</script> & ]]> fin';
      const resumen = 'Resumen con <img src=x onerror=alert(1)> & "comillas".';
      const xml = await renderFeed([sampleEntidad()], [sampleIncidente({ titulo, resumen })]);

      assert.deepEqual([...new Set(assertWellFormedXml(xml))].sort(), RSS_ELEMENTS);
      const [item] = rssItems(xml);
      assert.equal(decodeEntities(item.title), `AFD: ${titulo}`);
      // Feed readers render <description> as HTML, so the summary must still be escaped after one XML decode.
      const html = decodeEntities(item.description);
      assert.ok(!html.includes('<'), `Expected no markup in the description: ${html}`);
      assert.ok(decodeEntities(html).includes(resumen));
      assert.ok(item.permaLink);
      assert.equal(item.guid, 'https://esclusas.org/incidente/2026-03-autoridad-ficticia-filtracion/');
      assert.equal(item.link, item.guid);
    });
  });
});

// ---------------------------------------------------------------------------
// End to end: astro build + astro preview (workerd) against an independent oracle
// ---------------------------------------------------------------------------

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

/**
 * Runs the command behind `bun run validate:dist` with `cwd` as the repository
 * root. It calls Node directly, as the script does.
 */
function runValidateDist(cwd) {
  const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8'));
  const [command, script, ...args] = (scripts['validate:dist'] ?? '').split(' ');
  assert.equal(command, 'node', 'Expected package.json to define validate:dist as a node command');
  return run(process.execPath, [join(REPO_ROOT, script), ...args], cwd);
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

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Synthetic records added to the fixtures inside the scratch workspace only.
// This one carries markup, quotes, line breaks, and spreadsheet formulas in
// every field where the data contract allows them.
const HOSTILE_INCIDENT = {
  id: '2026-06-clinica-bahia-azul-aviso-hostil',
  entidad_id: 'clinica-bahia-azul',
  estado: 'reportado_sin_confirmar',
  tipo_incidente: 'otro',
  fecha_publicacion: '2026-06-01',
  riesgo: 'critico',
  personas_afectadas: '-5 (cifra en disputa)',
  titulo: 'Aviso con <script>alert("x")</script> & "comillas" y ]]> en el título',
  resumen:
    '=HYPERLINK("https://example.org/","clic"), con comas, "comillas" y <b>etiquetas</b> & más.\nSegunda línea del resumen.',
  hechos: 'Texto con <script>alert(1)</script> en los hechos.\nSegunda línea de los hechos.',
  datos_expuestos: ['otros'],
  alcance_panama: '@SUM(1+1) afecta a personas en Panamá',
  respuesta_entidad: 'Sin respuesta oficial documentada.',
  recomendaciones: 'Ninguna por ahora.',
  fuentes: [
    {
      titulo: 'Aviso sintético con caracteres especiales',
      url: 'https://clinica-bahia-azul.example.com/avisos/caracteres-especiales',
      medio: 'Clínica Bahía Azul',
      fecha: '2026-06-01',
      tipo: 'oficial',
    },
  ],
  fecha_revision: '2026-06-02',
};

// Thirty old records push the catalog past the feed limit. Most of them share
// their date with a sibling, so the feed is cut inside a date tie.
const FILLER_INCIDENTS = Array.from({ length: 30 }, (_, index) => {
  const number = String(index + 1).padStart(2, '0');
  const fecha = `2023-01-${10 + Math.floor(index / 2)}`;
  return {
    id: `2023-01-municipio-rio-claro-relleno-${number}`,
    entidad_id: 'municipio-rio-claro',
    estado: 'confirmado',
    tipo_incidente: 'otro',
    fecha_publicacion: fecha,
    riesgo: 'bajo',
    titulo: `Incidente sintético de relleno ${number}`,
    resumen: `Registro sintético ${number} que supera el límite del canal RSS.`,
    hechos: 'Registro sintético sin hechos reales.',
    datos_expuestos: ['otros'],
    respuesta_entidad: 'Sin respuesta oficial documentada.',
    recomendaciones: 'Ninguna.',
    fuentes: [
      {
        titulo: `Fuente sintética de relleno ${number}`,
        url: `https://rioclaro.example.org/relleno/${number}`,
        medio: 'Municipio de Río Claro',
        fecha,
        tipo: 'oficial',
      },
    ],
    fecha_revision: '2023-02-01',
  };
});

const EXTRA_INCIDENTS = [HOSTILE_INCIDENT, ...FILLER_INCIDENTS];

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
  rmSync(join(dir, 'src/content'), { recursive: true, force: true });
  cpSync(FIXTURES_DIR, join(dir, 'src/content'), { recursive: true });
  for (const incidente of EXTRA_INCIDENTS) {
    writeFileSync(
      join(dir, 'src/content/incidentes', `${incidente.id}.yaml`),
      stringifyYaml(incidente, { schema: 'core', lineWidth: 0 }),
    );
  }
  // One symlink per package keeps Astro's content cache (node_modules/.astro) private to the workspace.
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(REPO_ROOT, 'node_modules'))) {
    if (name === '.astro' || name === '.vite') continue;
    symlinkSync(join(REPO_ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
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

/** Reads the YAML fixtures directly and derives what every export must contain. */
function loadOracle() {
  const read = (collection) =>
    readdirSync(join(FIXTURES_DIR, collection))
      .filter((file) => file.endsWith('.yaml'))
      .map((file) =>
        trimDeep(parseYaml(readFileSync(join(FIXTURES_DIR, collection, file), 'utf-8'), { schema: 'core' })),
      );

  const entidades = read('entidades');
  const entidadesById = new Map(entidades.map((entidad) => [entidad.id, entidad]));
  const incidentes = [...read('incidentes'), ...EXTRA_INCIDENTS].sort((a, b) => {
    if (a.fecha_publicacion !== b.fecha_publicacion) return a.fecha_publicacion < b.fecha_publicacion ? 1 : -1;
    return a.id < b.id ? -1 : 1;
  });
  return {
    entidades,
    incidentes,
    entidadOf: (incidente) => entidadesById.get(incidente.entidad_id),
    urlOf: (incidente) => `${SITE}/incidente/${incidente.id}/`,
    actualizado: incidentes
      .map((incidente) => incidente.fecha_revision)
      .sort()
      .at(-1),
  };
}

const ESTADO_TEXT = {
  confirmado: 'confirmado',
  reportado_sin_confirmar: 'reportado sin confirmar',
  desmentido: 'desmentido',
};
const RIESGO_TEXT = { critico: 'crítico', alto: 'alto', medio: 'medio', bajo: 'bajo' };

const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

const ROUTES = [
  { path: '/', status: 200, contentType: 'text/html; charset=utf-8', cors: null },
  { path: '/datos/', status: 200, contentType: 'text/html; charset=utf-8', cors: null },
  { path: '/datos/incidentes.json', status: 200, contentType: 'application/json; charset=utf-8', cors: '*' },
  { path: '/datos/incidentes.csv', status: 200, contentType: 'text/csv; charset=utf-8', cors: '*' },
  { path: '/rss.xml', status: 200, contentType: 'application/rss+xml; charset=utf-8', cors: '*' },
  { path: '/actualizaciones.xml', status: 200, contentType: 'application/rss+xml; charset=utf-8', cors: '*' },
  { path: '/ruta-inexistente', status: 404, contentType: 'text/html; charset=utf-8', cors: null },
];

const EXPORT_FILES = ['datos/incidentes.json', 'datos/incidentes.csv', 'rss.xml', 'actualizaciones.xml'];

// One leak per published text format.
const LEAKS = [
  { file: 'index.html', text: '<p>persona.afectada@gmail.com</p>\n', rule: 'email' },
  { file: 'datos/incidentes.json', text: `"${'0123456789abcdef'.repeat(2)}"\n`, rule: 'hex-string' },
  { file: 'datos/incidentes.csv', text: '"8-123-4567"\r\n', rule: 'cedula' },
  { file: 'rss.xml', text: '<!-- breachforums.st/Thread-1 -->\n', rule: 'blocked-domain' },
  { file: 'aviso.txt', text: 'cédula 8-123-4567\n', rule: 'cedula' },
];

// The builds and the preview server share one workspace and run one after the
// other: concurrent Astro processes race for the workerd inspector port.
test('the built site serves the open data exports as static assets on workerd', async (t) => {
  const oracle = loadOracle();
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-export-'));
  const assets = join(dir, ASSETS_DIR);
  let baseUrl;
  let stopped;

  try {
    populateWorkspace(dir);

    const builds = [];
    for (const attempt of [1, 2]) {
      const build = await run(ASTRO_BIN, ['build', '--force'], dir);
      assert.equal(build.status, 0, `Expected build ${attempt} to succeed:\n${build.output}`);
      builds.push(Object.fromEntries(EXPORT_FILES.map((file) => [file, readFileSync(join(assets, file))])));
    }
    const [firstBuild, built] = builds;

    const preview = await run(
      ASTRO_BIN,
      ['preview', '--background', '--host', '127.0.0.1', '--port', String(await freePort())],
      dir,
    );
    assert.equal(preview.status, 0, `Expected the preview server to start:\n${preview.output}`);
    baseUrl = /running at (http:\/\/127\.0\.0\.1:\d+)/.exec(preview.output)?.[1];
    assert.ok(baseUrl, `Expected the preview server to report its URL:\n${preview.output}`);

    const get = (path) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });
    const getBytes = async (path) => Buffer.from(await (await get(path)).arrayBuffer());

    await t.test('two builds write byte-identical JSON, CSV, and RSS files', () => {
      for (const file of EXPORT_FILES) {
        assert.ok(firstBuild[file].equals(built[file]), `${file} changed between two builds of the same sources`);
      }
    });

    await t.test('GET /datos/incidentes.json matches the YAML sources', async () => {
      const bytes = await getBytes('/datos/incidentes.json');
      assert.ok(bytes.equals(built['datos/incidentes.json']), 'Expected workerd to serve the built file unchanged');

      const text = bytes.toString('utf-8');
      const live = JSON.parse(text);
      assert.equal(text, `${JSON.stringify(live, null, 2)}\n`);
      assert.deepEqual(live, {
        esquema: 'esclusas/incidentes@1',
        licencia: 'CC-BY-4.0',
        atribucion: 'Esclusas (https://esclusas.org)',
        actualizado: oracle.actualizado,
        total: oracle.incidentes.length,
        incidentes: oracle.incidentes.map((incidente) => {
          const { entidad_id: _entidadId, ...fields } = incidente;
          return { ...fields, url: oracle.urlOf(incidente), entidad: oracle.entidadOf(incidente) };
        }),
      });
    });

    await t.test('GET /datos/incidentes.csv is RFC 4180 with a BOM, CRLF, and neutralized formulas', async () => {
      const bytes = await getBytes('/datos/incidentes.csv');
      assert.ok(bytes.equals(built['datos/incidentes.csv']), 'Expected workerd to serve the built file unchanged');
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

      const rows = readCsv(bytes.toString('utf-8'));
      assert.deepEqual(
        rows.map((row) => row.id.value),
        oracle.incidentes.map((incidente) => incidente.id),
      );

      const expectedCell = (value) => {
        if (value === undefined) return { value: '', quoted: false };
        if (typeof value === 'number') return { value: String(value), quoted: false };
        return { value: /^[=+\-@\t\r]/.test(value) ? `'${value}` : value, quoted: true };
      };
      for (const [index, incidente] of oracle.incidentes.entries()) {
        const entidad = oracle.entidadOf(incidente);
        const expected = {
          id: incidente.id,
          url: oracle.urlOf(incidente),
          entidad_id: entidad.id,
          entidad_nombre: entidad.nombre,
          entidad_siglas: entidad.siglas,
          entidad_tipo: entidad.tipo,
          entidad_sector: entidad.sector,
          estado: incidente.estado,
          tipo_incidente: incidente.tipo_incidente,
          fecha_publicacion: incidente.fecha_publicacion,
          fecha_incidente: incidente.fecha_incidente,
          riesgo: incidente.riesgo,
          personas_afectadas: incidente.personas_afectadas,
          titulo: incidente.titulo,
          resumen: incidente.resumen,
          datos_expuestos: incidente.datos_expuestos.join('|'),
          alcance_panama: incidente.alcance_panama,
          fuentes_total: incidente.fuentes.length,
          fuente_principal_url: incidente.fuentes[0].url,
          fecha_revision: incidente.fecha_revision,
          correcciones_total: (incidente.correcciones ?? []).length,
          entidad_grupo_sector: entidad.grupo_sector,
          eventos_total: (incidente.eventos ?? []).length,
          seguimiento_investigacion: incidente.seguimiento?.investigacion,
          seguimiento_sancion: incidente.seguimiento?.sancion,
          seguimiento_aviso_afectados: incidente.seguimiento?.aviso_afectados,
          seguimiento_ultima_novedad: incidente.seguimiento?.ultima_novedad,
        };
        assert.deepEqual(Object.keys(expected), CSV_COLUMNS);
        for (const column of CSV_COLUMNS) {
          assert.deepEqual(rows[index][column], expectedCell(expected[column]), `${incidente.id}: ${column}`);
        }
      }

      // Literal expectations for the cells that carry a formula trigger in the sources.
      const rowOf = (id) => rows.find((row) => row.id.value === id);
      const hostile = rowOf(HOSTILE_INCIDENT.id);
      assert.ok(hostile.resumen.value.startsWith(`'=HYPERLINK("https://example.org/","clic")`));
      assert.equal(hostile.alcance_panama.value, "'@SUM(1+1) afecta a personas en Panamá");
      assert.equal(hostile.personas_afectadas.value, "'-5 (cifra en disputa)");
      assert.deepEqual(rowOf('2025-02-clinica-bahia-azul-ransomware').personas_afectadas, {
        value: "'+12000 pacientes (estimación preliminar de la clínica)",
        quoted: true,
      });
      assert.deepEqual(rowOf('2024-06-autoridad-tramites-expedientes').personas_afectadas, {
        value: '150000',
        quoted: false,
      });
      for (const row of rows) {
        for (const column of CSV_COLUMNS) {
          assert.ok(!/^[=+\-@\t\r]/.test(row[column].value), `${row.id.value}: ${column} starts a formula`);
        }
      }
    });

    await t.test('GET /rss.xml is a well-formed feed of the 30 newest incidents', async () => {
      const bytes = await getBytes('/rss.xml');
      assert.ok(bytes.equals(built['rss.xml']), 'Expected workerd to serve the built file unchanged');

      const xml = bytes.toString('utf-8');
      assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
      assert.deepEqual([...new Set(assertWellFormedXml(xml))].sort(), RSS_ELEMENTS);
      assert.match(xml, /<rss version="2\.0">/);
      assert.match(xml, /<link>https:\/\/esclusas\.org\/<\/link>/);
      assert.match(xml, /<language>es-PA<\/language>/);
      assert.equal(
        oracle.actualizado,
        '2026-06-02',
        'The expected lastBuildDate below assumes this latest review date',
      );
      assert.match(xml, /<lastBuildDate>Tue, 02 Jun 2026 12:00:00 -0500<\/lastBuildDate>/);
      assert.ok(xml.includes('&lt;script&gt;'), 'Expected the hostile title to be escaped');

      const items = rssItems(xml);
      const newest = oracle.incidentes.slice(0, 30);
      assert.ok(oracle.incidentes.length > 30, 'Expected more records than the feed keeps');
      assert.equal(items.length, 30);
      assert.deepEqual(
        items.map((item) => item.link),
        newest.map(oracle.urlOf),
      );
      // The feed is cut between two records that share their publication date.
      assert.equal(newest.at(-1).fecha_publicacion, oracle.incidentes[30].fecha_publicacion);

      for (const [index, incidente] of newest.entries()) {
        const item = items[index];
        const entidad = oracle.entidadOf(incidente);
        assert.equal(decodeEntities(item.title), `${entidad.siglas ?? entidad.nombre}: ${incidente.titulo}`);
        assert.ok(item.permaLink, `${incidente.id}: expected <guid isPermaLink="true">`);
        assert.equal(item.guid, item.link);
        assert.equal(item.pubDate, new Date(`${incidente.fecha_publicacion}T17:00:00Z`).toUTCString());

        const html = decodeEntities(item.description);
        assert.ok(!html.includes('<'), `${incidente.id}: unexpected markup in the description`);
        const description = decodeEntities(html);
        for (const text of [incidente.resumen, ESTADO_TEXT[incidente.estado], RIESGO_TEXT[incidente.riesgo]]) {
          assert.ok(description.includes(text), `${incidente.id}: expected "${text}" in the description`);
        }
      }
    });

    await t.test(
      'GET /actualizaciones.xml is a well-formed feed of the developments and corrections, newest first',
      async () => {
        const bytes = await getBytes('/actualizaciones.xml');
        assert.ok(bytes.equals(built['actualizaciones.xml']), 'Expected workerd to serve the built file unchanged');
        const xml = bytes.toString('utf-8');
        assertWellFormedXml(xml);
        const expected = oracle.incidentes.flatMap((incidente) => [
          ...(incidente.eventos ?? []).map((entry) => ({
            ...entry,
            link: `${oracle.urlOf(incidente)}#evento-${entry.fecha}`,
          })),
          ...(incidente.correcciones ?? []).map((entry) => ({
            ...entry,
            link: `${oracle.urlOf(incidente)}#correccion-${entry.fecha}`,
          })),
        ]);
        assert.ok(
          expected.some(({ link }) => link.includes('#evento-')),
          'Expected a fixture with developments',
        );
        const items = rssItems(xml);
        assert.deepEqual(items.map((item) => item.link).sort(), expected.map((entry) => entry.link).sort());
        const dates = items.map((item) => new Date(item.pubDate).getTime());
        assert.deepEqual(
          dates,
          dates.toSorted((a, b) => b - a),
        );

        // Every link lands on an element of the record page.
        for (const { link } of items) {
          const { pathname, hash } = new URL(link);
          const html = await (await get(pathname)).text();
          assert.ok(html.includes(`id="${hash.slice(1)}"`), `Expected the target of ${link}`);
        }
      },
    );

    await t.test('GET /datos/ presents the downloads, the counts, the license, and the field dictionary', async () => {
      const html = await (await get('/datos/')).text();
      assert.match(html, /<html lang="es-PA">/);
      assert.ok(!/\sstyle\s*=/i.test(html), 'Expected no inline style attribute');
      assert.ok(!/<style\b/i.test(html), 'Expected no inline style element');
      let datasetJsonLd;
      for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/^\s*type="application\/ld\+json"\s*$/.test(attrs)) {
          assert.ok(body.trim().length > 0, 'Expected non-empty JSON-LD block');
          assert.doesNotMatch(body, /[<>]/, 'Expected JSON-LD to escape "<" and ">"');
          const parsed = JSON.parse(body);
          assert.equal(parsed['@context'], 'https://schema.org');
          assert.equal(parsed['@type'], 'Dataset');
          datasetJsonLd = parsed;
          continue;
        }
        assert.equal(body.trim(), '', 'Expected no inline script content');
        assert.match(attrs, /\bsrc="\/_astro\/[\w.-]+\.js"/, 'Expected external progressive script under /_astro/');
      }
      assert.ok(datasetJsonLd, 'Expected Dataset JSON-LD on /datos/');
      assert.equal(datasetJsonLd.dateModified, oracle.actualizado);
      // Astro drops a line break between text and an inline element, which glues two words together.
      const glued = /[\p{L}\p{N},.;:]<(?:a|code)\b[^>]*>[^<]*/u.exec(html);
      assert.equal(glued, null, `Expected a space before the inline element in "${glued?.[0]}"`);

      for (const href of ['/datos/incidentes.json', '/datos/incidentes.csv', '/rss.xml', '/actualizaciones.xml']) {
        assert.ok(html.includes(`href="${href}"`), `Expected a link to ${href}`);
      }
      assert.match(
        html,
        new RegExp(`<dt(?:\\s[^>]*)?>Entidades registradas</dt>\\s*<dd(?:\\s[^>]*)?>${oracle.entidades.length}</dd>`),
      );
      assert.match(
        html,
        new RegExp(
          `<dt(?:\\s[^>]*)?>Incidentes documentados</dt>\\s*<dd(?:\\s[^>]*)?>${oracle.incidentes.length}</dd>`,
        ),
      );
      assert.match(
        html,
        new RegExp(`<time\\s+datetime="${oracle.actualizado}"(?:\\s[^>]*)?>`),
        'Expected the date of the latest review',
      );

      assert.ok(html.includes('CC BY 4.0'));
      assert.ok(html.includes('Esclusas y colaboradores'));
      assert.ok(html.includes('href="https://creativecommons.org/licenses/by/4.0/'), 'Expected a link to the license');
      assert.ok(html.includes('Fuente: Esclusas (esclusas.org), CC BY 4.0'));

      // The dictionary documents every field that the exports actually publish.
      const live = JSON.parse(await (await get('/datos/incidentes.json')).text());
      const published = new Set([...Object.keys(live), ...CSV_COLUMNS]);
      for (const incidente of live.incidentes) {
        const nested = [
          incidente,
          incidente.entidad,
          ...incidente.fuentes,
          ...(incidente.correcciones ?? []),
          ...(incidente.eventos ?? []),
          ...(incidente.seguimiento ? [incidente.seguimiento] : []),
        ];
        for (const record of nested) Object.keys(record).forEach((key) => published.add(key));
      }
      const documented = new Set([...html.matchAll(/<code(?:\s[^>]*)?>([^<]+)<\/code>/g)].map(([, code]) => code));
      for (const field of published) assert.ok(documented.has(field), `Expected the dictionary to explain "${field}"`);
    });

    const responses = [];
    await t.test('workerd returns the status, content type, security headers, and CORS of each route', async () => {
      for (const route of ROUTES) {
        const response = await get(route.path);
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(response.status, route.status, route.path);
        assert.equal(response.headers.get('content-type'), route.contentType, route.path);
        assert.equal(response.headers.get('access-control-allow-origin'), route.cors, route.path);
        assert.ok(response.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"), route.path);
        for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
          assert.equal(response.headers.get(header), value, `${route.path}: ${header}`);
        }
        responses.push({ ...route, bytes: bytes.length, sha256: sha256(bytes) });
      }
    });

    await t.test('the default worker stays assets-only', () => {
      const workerDir = join(dir, '.cloudflare/output/v1/workers/default');
      assert.deepEqual(readdirSync(workerDir).sort(), ['assets', 'worker.config.json']);
      const config = JSON.parse(readFileSync(join(workerDir, 'worker.config.json'), 'utf-8'));
      assert.equal(config.entrypoint, undefined);
      assert.equal(config.main, undefined);
      assert.equal(config.assets.runWorkerFirst, false);
      assert.deepEqual(Object.keys(config.env), ['ASSETS']);
      assert.deepEqual(readdirSync(join(assets, 'datos')).sort(), ['incidentes.csv', 'incidentes.json', 'index.html']);
    });

    await t.test('validate:dist accepts the built output and rejects leaked data or a missing build', async () => {
      const clean = await runValidateDist(dir);
      assert.equal(clean.status, 0, `Expected the built fixtures to pass:\n${clean.output}`);
      assert.match(clean.stdout, /^validate: OK \(\d+ built files scanned\)$/m);
      assert.equal(clean.stderr, '');

      // Leaks go into a copy, so the files that workerd serves stay untouched.
      const copy = join(dir, 'dist-check');
      cpSync(join(dir, 'config'), join(copy, 'config'), { recursive: true });
      cpSync(assets, join(copy, ASSETS_DIR), { recursive: true });
      const builtFile = (file) => join(copy, ASSETS_DIR, file);
      const reportOf = (file, rule) =>
        new RegExp(`^${escapeRegExp(`${ASSETS_DIR}/${file}`)}:\\d+: \\[${rule}\\] `, 'm');
      const withLeak = async (file, text) => {
        const original = existsSync(builtFile(file)) ? readFileSync(builtFile(file)) : null;
        appendFileSync(builtFile(file), text);
        const result = await runValidateDist(copy);
        if (original) writeFileSync(builtFile(file), original);
        else rmSync(builtFile(file));
        return result;
      };

      for (const leak of LEAKS) {
        const leaked = await withLeak(leak.file, leak.text);
        assert.equal(leaked.status, 1, `Expected ${leak.rule} in ${leak.file} to fail:\n${leaked.output}`);
        assert.match(leaked.stderr, reportOf(leak.file, leak.rule));
        assert.match(leaked.stderr, /^validate: 1 problem\(s\) found$/m);
      }

      // An allowlist entry names a source file; its literal is accepted in every built file.
      const mailbox = 'protecciondedatos@entidad.example';
      const unlisted = await withLeak('index.html', `<p>${mailbox}</p>\n`);
      assert.equal(unlisted.status, 1, unlisted.output);
      assert.match(unlisted.stderr, reportOf('index.html', 'email'));

      const allowlist = join(copy, 'config/hygiene-allowlist.txt');
      appendFileSync(allowlist, `src/pages/criterios.astro|${mailbox}|Published institutional mailbox\n`);
      const listed = await withLeak('datos/incidentes.json', `"${mailbox}"\n`);
      assert.equal(listed.status, 0, `Expected the allowlisted mailbox to pass:\n${listed.output}`);

      appendFileSync(allowlist, 'src/pages/criterios.astro|persona.afectada@gmail.com|Attempted exception\n');
      const consumer = await withLeak('index.html', '<p>persona.afectada@gmail.com</p>\n');
      assert.equal(consumer.status, 1, consumer.output);
      assert.match(consumer.stderr, reportOf('index.html', 'email'));

      const unbuilt = join(dir, 'no-build');
      cpSync(join(dir, 'config'), join(unbuilt, 'config'), { recursive: true });
      const missing = await runValidateDist(unbuilt);
      assert.equal(missing.status, 1, missing.output);
      assert.ok(
        missing.stderr.includes(ASSETS_DIR),
        `Expected the error to name the missing directory:\n${missing.output}`,
      );

      const typo = await run(process.execPath, [VALIDATE_SCRIPT, '--dits'], dir);
      assert.equal(typo.status, 1, `Expected an unknown argument to fail:\n${typo.output}`);
      assert.ok(typo.stderr.includes('--dits'), typo.output);
    });

    // Repeatable evidence of the run: the same sources always produce the same file.
    mkdirSync(dirname(ARTIFACT_FILE), { recursive: true });
    writeFileSync(
      ARTIFACT_FILE,
      `${JSON.stringify({ entidades: oracle.entidades.length, incidentes: oracle.incidentes.length, responses }, null, 2)}\n`,
    );
  } finally {
    stopped = await run(ASTRO_BIN, ['preview', 'stop'], dir);
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(stopped.status, 0, `Expected the preview server to stop:\n${stopped.output}`);
  await assert.rejects(fetch(baseUrl), 'Expected the preview server to be down after the test');
});
