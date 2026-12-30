import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const ASTRO_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'astro');
const VALIDATE_SCRIPT = join(REPO_ROOT, 'scripts', 'validate.ts');
const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'content');

const TODAY = '2026-12-15';

// ---------------------------------------------------------------------------
// Shared pure modules
// ---------------------------------------------------------------------------

describe('normalize: shared text normalizers', () => {
  let normalizeText;
  let normalizeForHygiene;
  before(async () => {
    ({ normalizeText, normalizeForHygiene } = await import('../src/lib/normalize.ts'));
  });

  it('normalizeText strips diacritics, collapses whitespace, and lowercases', () => {
    assert.equal(normalizeText('  Autoridad   Marítima\tde\nPanamá '), 'autoridad maritima de panama');
    assert.equal(normalizeText('Autoridad Mari\u0301tima'), normalizeText('AUTORIDAD MARITIMA'));
    assert.equal(normalizeText('Niñez'), 'ninez');
  });

  it('normalizeForHygiene folds compatibility forms, zero-width characters, and typographic dashes', () => {
    assert.equal(normalizeForHygiene('8\u2013123\u20144567'), '8-123-4567');
    assert.equal(normalizeForHygiene('8\u2010123\u22124567'), '8-123-4567');
    assert.equal(normalizeForHygiene('8-\u200B123-\u20604567'), '8-123-4567');
    assert.equal(normalizeForHygiene('\uFF18-\uFF11\uFF12\uFF13'), '8-123');
    assert.equal(normalizeForHygiene('juan\uFF20example.org'), 'juan@example.org');
  });

  it('normalizeForHygiene keeps the number of lines so findings map back to the source', () => {
    const source = 'uno\u2013dos\n\u200Btres\r\ncuatro\n';
    assert.equal(normalizeForHygiene(source).split('\n').length, source.split('\n').length);
  });
});

describe('blocked-domains: suffix matcher over the prohibited list', () => {
  let findBlockedDomain;
  before(async () => {
    ({ findBlockedDomain } = await import('../src/lib/blocked-domains.ts'));
  });

  it('blocks leak forums, paste sites, file hosts, Telegram, onion services, and breach searchers', () => {
    for (const host of [
      'breachforums.st',
      'www.breachforums.hn',
      'raidforums.com',
      'leakbase.io',
      'xss.is',
      'exploit.in',
      'cracked.io',
      'nulled.to',
      'doxbin.org',
      'ddosecrets.com',
      'abcdefghijklmnop.onion',
      'pastebin.com',
      'sub.pastebin.com',
      'rentry.co',
      'justpaste.it',
      'ghostbin.co',
      'paste.ee',
      'mega.nz',
      'anonfiles.com',
      'gofile.io',
      'mediafire.com',
      'drive.google.com',
      'www.dropbox.com',
      't.me',
      'telegram.me',
      'dehashed.com',
      'intelx.io',
      'snusbase.com',
      'leakcheck.io',
      'BreachForums.ST',
      'pastebin.com.',
    ]) {
      assert.ok(findBlockedDomain(host), `expected ${host} to be blocked`);
    }
  });

  it('matches only on label boundaries and leaves ordinary hosts alone', () => {
    for (const host of [
      'example.org',
      'css.gob.pa',
      'web.archive.org',
      'notpastebin.com',
      'format.me',
      'google.com',
      'docs.google.com',
      'onion.example.org',
      'breachforums-analisis.example.org',
    ]) {
      assert.equal(findBlockedDomain(host), undefined, `expected ${host} to be allowed`);
    }
  });
});

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const validEntidad = () => ({
  id: 'entidad-de-prueba',
  nombre: 'Entidad de Prueba',
  siglas: 'EDP',
  nombres_anteriores: ['Antigua Entidad de Prueba'],
  tipo: 'publica',
  sector: 'gobierno central',
});

const validFuente = () => ({
  titulo: 'Comunicado oficial',
  url: 'https://example.org/comunicado',
  url_archivo: 'https://web.archive.org/web/20260315000000/https://example.org/comunicado',
  medio: 'Medio de prueba',
  fecha: '2026-03-15',
  tipo: 'oficial',
});

const validIncidente = () => ({
  id: '2026-03-entidad-de-prueba',
  entidad_id: 'entidad-de-prueba',
  estado: 'confirmado',
  tipo_incidente: 'filtracion',
  fecha_publicacion: '2026-03-15',
  fecha_incidente: '2026-03-10',
  riesgo: 'alto',
  personas_afectadas: 1200,
  titulo: 'Incidente de prueba',
  resumen: 'Resumen de prueba.',
  hechos: 'Primera línea.\nSegunda línea.',
  datos_expuestos: ['cedula', 'contacto'],
  datos_expuestos_detalle: 'Detalle de prueba.',
  alcance_panama: 'Alcance de prueba.',
  respuesta_entidad: 'Sin respuesta oficial documentada.',
  recomendaciones: '- Cambiar contraseñas.\n- Vigilar movimientos.',
  fuentes: [validFuente()],
  fecha_revision: '2026-03-16',
  correcciones: [{ fecha: '2026-03-16', descripcion: 'Se corrigió la cifra.' }],
});

function withChange(factory, change) {
  const value = factory();
  change(value);
  return value;
}

function issuesOf(schema, value) {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues;
}

function assertRejectedAt(schema, value, path, label) {
  const paths = issuesOf(schema, value).map((issue) => issue.path.join('.'));
  assert.ok(paths.includes(path), `${label}: expected an issue at "${path}", got ${JSON.stringify(paths)}`);
}

describe('schemas: strict per-record data contract', () => {
  let entidadSchema;
  let incidenteSchema;
  before(async () => {
    ({ entidadSchema, incidenteSchema } = await import('../src/lib/schemas.ts'));
  });

  it('accepts the valid baseline records', () => {
    assert.deepEqual(issuesOf(entidadSchema, validEntidad()), []);
    assert.deepEqual(issuesOf(incidenteSchema, validIncidente()), []);
  });

  it('rejects unknown keys at every object level instead of dropping them', () => {
    const cases = [
      [entidadSchema, withChange(validEntidad, (v) => (v.sigla = 'EDP')), '', 'sigla'],
      [incidenteSchema, withChange(validIncidente, (v) => (v.fecha_incidnte = '2026-03-10')), '', 'fecha_incidnte'],
      [incidenteSchema, withChange(validIncidente, (v) => (v.correciones = [])), '', 'correciones'],
      [incidenteSchema, withChange(validIncidente, (v) => (v.fuentes[0].url_archvo = 'x')), 'fuentes.0', 'url_archvo'],
      [incidenteSchema, withChange(validIncidente, (v) => (v.correcciones[0].nota = 'x')), 'correcciones.0', 'nota'],
    ];
    for (const [schema, value, path, key] of cases) {
      const issue = issuesOf(schema, value).find((candidate) => candidate.code === 'unrecognized_keys');
      assert.ok(issue, `expected "${key}" to be rejected as an unrecognized key`);
      assert.equal(issue.path.join('.'), path);
      assert.deepEqual(issue.keys, [key]);
    }
  });

  it('trims required and optional text and rejects whitespace-only values', () => {
    const parsed = incidenteSchema.parse(
      withChange(validIncidente, (v) => {
        v.hechos = '  Relato de prueba.\n';
        v.alcance_panama = ' Alcance. ';
        v.fuentes[0].medio = 'Medio \n';
      }),
    );
    assert.equal(parsed.hechos, 'Relato de prueba.');
    assert.equal(parsed.alcance_panama, 'Alcance.');
    assert.equal(parsed.fuentes[0].medio, 'Medio');

    for (const field of ['titulo', 'resumen', 'hechos', 'respuesta_entidad', 'recomendaciones']) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v[field] = ' \n ')),
        field,
        field,
      );
    }
    for (const field of ['datos_expuestos_detalle', 'alcance_panama', 'personas_afectadas']) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v[field] = '   ')),
        field,
        field,
      );
    }
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.fuentes[0].titulo = ' ')),
      'fuentes.0.titulo',
      'fuente titulo',
    );
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.correcciones[0].descripcion = ' ')),
      'correcciones.0.descripcion',
      'descripcion',
    );
    for (const field of ['nombre', 'siglas', 'sector']) {
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v[field] = '  ')),
        field,
        field,
      );
    }
    assertRejectedAt(
      entidadSchema,
      withChange(validEntidad, (v) => (v.nombres_anteriores = ['  '])),
      'nombres_anteriores.0',
      'nombres_anteriores',
    );
  });

  it('rejects text that is not NFC or carries control, zero-width, or bidi characters', () => {
    const badTexts = {
      'decomposed accent': 'Panama\u0301',
      'bell control character': 'uno\u0007dos',
      'tab character': 'uno\tdos',
      'carriage return': 'uno\rdos',
      'C1 control character': 'uno\u0085dos',
      'zero-width space': 'uno\u200Bdos',
      'right-to-left mark': 'uno\u200Fdos',
      'bidi override': 'uno\u202Edos',
      'bidi isolate': 'uno\u2066dos',
      'byte order mark': 'uno\uFEFFdos',
    };
    for (const [label, text] of Object.entries(badTexts)) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.hechos = text)),
        'hechos',
        label,
      );
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v.nombre = text)),
        'nombre',
        label,
      );
    }
    assert.deepEqual(
      issuesOf(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.hechos = 'Panamá.\nSegunda línea.')),
      ),
      [],
    );
  });

  it('rejects spreadsheet formula triggers at the start of short fields only', () => {
    for (const trigger of ['=', '+', '-', '@']) {
      const text = `${trigger}SUMA(A1)`;
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.titulo = text)),
        'titulo',
        `titulo ${trigger}`,
      );
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.fuentes[0].titulo = text)),
        'fuentes.0.titulo',
        `fuente titulo ${trigger}`,
      );
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.fuentes[0].medio = text)),
        'fuentes.0.medio',
        `medio ${trigger}`,
      );
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v.nombre = text)),
        'nombre',
        `nombre ${trigger}`,
      );
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v.siglas = text)),
        'siglas',
        `siglas ${trigger}`,
      );
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v.sector = text)),
        'sector',
        `sector ${trigger}`,
      );
    }
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.titulo = '  =SUMA(A1)')),
      'titulo',
      'trigger after leading spaces',
    );

    const allowed = withChange(validIncidente, (v) => {
      v.personas_afectadas = '+12000 pacientes';
      v.hechos = '- Primer hecho.\n- Segundo hecho.';
      v.recomendaciones = '- Cambiar contraseñas.';
    });
    assert.deepEqual(issuesOf(incidenteSchema, allowed), []);
  });

  it('accepts personas_afectadas as text or as a non-negative integer only', () => {
    for (const value of [0, 340, '+12000 pacientes', 'Más de 5000']) {
      assert.deepEqual(
        issuesOf(
          incidenteSchema,
          withChange(validIncidente, (v) => (v.personas_afectadas = value)),
        ),
        [],
      );
    }
    for (const value of [-1, 1.5, '', true]) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.personas_afectadas = value)),
        'personas_afectadas',
        String(value),
      );
    }
  });

  it('requires slugs, an incident id that starts with YYYY-MM-, and real calendar dates', () => {
    for (const id of ['Entidad', 'entidad_de_prueba', 'entidad--prueba', '-entidad', 'entidad ']) {
      assertRejectedAt(
        entidadSchema,
        withChange(validEntidad, (v) => (v.id = id)),
        'id',
        id,
      );
    }
    for (const id of [
      'entidad-de-prueba',
      '26-03-entidad',
      '2026-13-entidad',
      '2026-00-entidad',
      '2026-3-entidad',
      '2026-03',
      '2026-03-Entidad',
    ]) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.id = id)),
        'id',
        id,
      );
    }
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.entidad_id = 'Entidad De Prueba')),
      'entidad_id',
      'entidad_id slug',
    );
    for (const date of ['2026-02-30', '2026-02-29', '2026-99-99', '15-03-2026', '2026-3-5', 20260315]) {
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.fecha_publicacion = date)),
        'fecha_publicacion',
        String(date),
      );
      assertRejectedAt(
        incidenteSchema,
        withChange(validIncidente, (v) => (v.fuentes[0].fecha = date)),
        'fuentes.0.fecha',
        String(date),
      );
    }
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.datos_expuestos = [])),
      'datos_expuestos',
      'empty datos_expuestos',
    );
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.datos_expuestos = ['cedula', 'por_confirmar'])),
      'datos_expuestos',
      'por_confirmar beside a known category',
    );
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.fuentes = [])),
      'fuentes',
      'empty fuentes',
    );
    assertRejectedAt(
      incidenteSchema,
      withChange(validIncidente, (v) => (v.riesgo = 'extremo')),
      'riesgo',
      'unknown riesgo',
    );
  });

  it('accepts only canonical public http(s) source URLs', () => {
    const sourceWith = (url) =>
      withChange(validIncidente, (v) => {
        v.fuentes[0].url = url;
        delete v.fuentes[0].url_archivo;
      });
    for (const url of [
      'https://example.org/',
      'http://example.org/comunicado?id=7#seccion',
      'https://example.org/%C3%A1rea',
      'https://prensa.entidad.gob.pa/doc.pdf',
      'https://xn--espaa-rta.example/',
    ]) {
      assert.deepEqual(issuesOf(incidenteSchema, sourceWith(url)), [], `expected ${url} to be accepted`);
    }
    for (const url of [
      'javascript:alert(1)',
      'ftp://example.org/a',
      'https:example.org/a',
      'https://user:pass@example.org/a',
      'https://user@example.org/a',
      'https://localhost/a',
      'https://app.localhost/a',
      'https://127.0.0.1/a',
      'https://[::1]/a',
      'https://intranet/a',
      'https://example.org:8443/a',
      'https://example.org:443/a',
      'https://example.org./a',
      'https://example.org',
      'https://EXAMPLE.org/a',
      'https://example.org/a b',
      ' https://example.org/a',
      'https://example.org/área',
      'https://example.org/\u202Ea',
      'https://example.org/a\u200Bb',
      'https://example.org/a\nb',
      '',
    ]) {
      assertRejectedAt(incidenteSchema, sourceWith(url), 'fuentes.0.url', JSON.stringify(url));
    }
  });

  it('rejects blocked leak, paste, file-host, Telegram, and onion domains as sources', () => {
    for (const url of [
      'https://breachforums.st/Thread-1',
      'https://www.raidforums.com/Thread-1',
      'https://pastebin.com/raw/abc',
      'https://mega.nz/file/abc',
      'https://t.me/canal',
      'http://abcdefghijklmnop.onion/',
      'https://dehashed.com/search',
    ]) {
      const value = withChange(validIncidente, (v) => {
        v.fuentes[0].url = url;
        delete v.fuentes[0].url_archivo;
      });
      assertRejectedAt(incidenteSchema, value, 'fuentes.0.url', url);
    }
  });

  it('accepts url_archivo only as an https snapshot on an approved archive host', () => {
    const archiveWith = (urlArchivo, url = 'https://example.org/comunicado') =>
      withChange(validIncidente, (v) => {
        v.fuentes[0].url = url;
        v.fuentes[0].url_archivo = urlArchivo;
      });
    for (const urlArchivo of [
      'https://web.archive.org/web/20260315120000/https://example.org/comunicado',
      'https://web.archive.org/web/20260315120000/http://example.org/otra-ruta',
      'https://archive.ph/AbCdE',
      'https://archive.today/AbCdE',
      'https://archive.is/AbCdE',
      'https://perma.cc/ABCD-1234',
      'https://ghostarchive.org/archive/AbCdE',
    ]) {
      assert.deepEqual(issuesOf(incidenteSchema, archiveWith(urlArchivo)), [], `expected ${urlArchivo} to be accepted`);
    }
    const rejected = {
      'plain http': 'http://web.archive.org/web/20260315120000/https://example.org/comunicado',
      'host outside the archive list': 'https://example.net/copia-del-comunicado',
      'subdomain of an archive host': 'https://www.perma.cc/ABCD-1234',
      'Wayback 8-digit timestamp': 'https://web.archive.org/web/20260315/https://example.org/comunicado',
      'Wayback id_ modifier': 'https://web.archive.org/web/20260315120000id_/https://example.org/comunicado',
      'Wayback wildcard timestamp': 'https://web.archive.org/web/*/https://example.org/comunicado',
      'Wayback without a snapshot path': 'https://web.archive.org/',
      'Wayback save endpoint': 'https://web.archive.org/save/https://example.org/comunicado',
      'Wayback snapshot of another host': 'https://web.archive.org/web/20260315120000/https://otro.example/comunicado',
      'Wayback snapshot of a subdomain':
        'https://web.archive.org/web/20260315120000/https://www.example.org/comunicado',
      'Wayback snapshot of a leak forum': 'https://web.archive.org/web/20260315120000/https://breachforums.st/Thread-1',
      'archive.ph snapshot of a leak forum': 'https://archive.ph/2026.03.15-120000/https://breachforums.st/Thread-1',
      'archive host with credentials': 'https://user:pass@archive.ph/AbCdE',
    };
    for (const [label, urlArchivo] of Object.entries(rejected)) {
      assertRejectedAt(incidenteSchema, archiveWith(urlArchivo), 'fuentes.0.url_archivo', label);
    }
    // The embedded host is checked against the blocked list even when it matches `url`.
    const forum = archiveWith(
      'https://web.archive.org/web/20260315120000/https://breachforums.st/Thread-1',
      'https://breachforums.st/Thread-1',
    );
    assertRejectedAt(incidenteSchema, forum, 'fuentes.0.url', 'blocked url');
    assertRejectedAt(incidenteSchema, forum, 'fuentes.0.url_archivo', 'blocked embedded url');
  });

  it('rejects unparseable Wayback targets, bare archive homepages, impossible timestamps, and uppercase/percent-encoded blocked archive URLs', () => {
    const archiveWith = (urlArchivo) =>
      withChange(validIncidente, (v) => {
        v.fuentes[0].url = 'https://example.org/comunicado';
        v.fuentes[0].url_archivo = urlArchivo;
      });
    for (const [label, urlArchivo] of Object.entries({
      'Wayback unparseable port': 'https://web.archive.org/web/20260315120000/https://evil.example:99999/leak',
      'Wayback empty host': 'https://web.archive.org/web/20260315120000/https://:80/foo',
      'Wayback embedded port': 'https://web.archive.org/web/20260315120000/https://example.org:8443/comunicado',
      'Wayback impossible date': 'https://web.archive.org/web/99999999999999/https://example.org/comunicado',
      'bare archive.ph homepage': 'https://archive.ph/',
      'archive.ph uppercase scheme blocked host': 'https://archive.ph/2026.03.15-000000/HTTPS://pastebin.com/raw/abc',
      'archive.ph uppercase scheme + percent-encoded blocked host':
        'https://archive.ph/2026.03.15-000000/HTTPS://%70astebin.com/raw/abc',
      'Wayback embedded uppercase + percent-encoded blocked host':
        'https://web.archive.org/web/20260315120000/https://example.org/a?next=HTTPS://%70astebin.com/raw/abc',
      'two-level ccTLD blocked host': 'https://archive.ph/2026.03.15-000000/https://breachforums.co.uk/thread-1',
    })) {
      assertRejectedAt(incidenteSchema, archiveWith(urlArchivo), 'fuentes.0.url_archivo', label);
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-record rules
// ---------------------------------------------------------------------------

const entityRecord = (stem, overrides = {}) => ({
  file: `src/content/entidades/${stem}.yaml`,
  stem,
  data: { id: stem, nombre: `Entidad ${stem}`, tipo: 'publica', sector: 'salud', ...overrides },
});

const incidentRecord = (stem, overrides = {}) => ({
  file: `src/content/incidentes/${stem}.yaml`,
  stem,
  data: {
    id: stem,
    entidad_id: 'alfa',
    fecha_publicacion: '2026-03-15',
    fecha_incidente: '2026-03-10',
    fecha_revision: '2026-03-20',
    fuentes: [{ url: 'https://example.org/a', fecha: '2026-03-15' }],
    ...overrides,
  },
});

describe('rules: cross-record catalog checks', () => {
  let checkCatalog;
  before(async () => {
    ({ checkCatalog } = await import('../src/lib/rules.ts'));
  });

  const rulesFor = (entidades, incidentes, today = TODAY) =>
    checkCatalog(entidades, incidentes, { today }).map((issue) => issue.rule);

  it('returns no issues for a coherent catalog', () => {
    const entidades = [entityRecord('alfa'), entityRecord('beta', { tipo: 'multinacional' })];
    const incidentes = [
      incidentRecord('2026-03-alfa-uno', {
        correcciones: [
          { fecha: '2026-03-15' },
          { fecha: '2026-03-18' },
          { fecha: '2026-03-18' },
          { fecha: '2026-03-20' },
        ],
      }),
      incidentRecord('2026-03-beta-uno', { entidad_id: 'beta', alcance_panama: 'Clientes en Panamá.' }),
      incidentRecord('2026-12-alfa-hoy', {
        fecha_incidente: undefined,
        fecha_publicacion: TODAY,
        fecha_revision: TODAY,
        fuentes: [{ url: 'https://example.org/b', fecha: TODAY }],
      }),
    ];
    assert.deepEqual(checkCatalog(entidades, incidentes, { today: TODAY }), []);
  });

  it('reports the file, rule, and field of every issue', () => {
    const issues = checkCatalog(
      [entityRecord('alfa')],
      [incidentRecord('2026-03-alfa-uno', { fecha_revision: '2026-03-01' })],
      { today: TODAY },
    );
    assert.equal(issues.length, 1);
    assert.equal(issues[0].file, 'src/content/incidentes/2026-03-alfa-uno.yaml');
    assert.equal(issues[0].rule, 'date-coherence');
    assert.deepEqual(issues[0].path, ['fecha_revision']);
    assert.match(issues[0].message, /fecha_revision/);
  });

  it('requires the filename stem to equal the YAML id in both collections', () => {
    assert.deepEqual(rulesFor([entityRecord('alfa', { id: 'otra' })], []), ['id-matches-filename']);
    assert.deepEqual(
      rulesFor([entityRecord('alfa')], [incidentRecord('2026-03-alfa-uno', { id: '2026-03-alfa-dos' })]),
      ['id-matches-filename'],
    );
  });

  it('requires entidad_id to reference an existing entity', () => {
    const issues = checkCatalog(
      [entityRecord('alfa')],
      [incidentRecord('2026-03-x', { entidad_id: 'entidad-inexistente' })],
      { today: TODAY },
    );
    assert.deepEqual(
      issues.map((issue) => issue.rule),
      ['entidad-exists'],
    );
    assert.match(issues[0].message, /entidad-inexistente/);
  });

  it('requires a non-empty alcance_panama only for multinational entities', () => {
    const entidades = [entityRecord('alfa'), entityRecord('beta', { tipo: 'multinacional' })];
    assert.deepEqual(rulesFor(entidades, [incidentRecord('2026-03-beta', { entidad_id: 'beta' })]), [
      'alcance-panama-required',
    ]);
    assert.deepEqual(
      rulesFor(entidades, [incidentRecord('2026-03-beta', { entidad_id: 'beta', alcance_panama: '  ' })]),
      ['alcance-panama-required'],
    );
    assert.deepEqual(rulesFor(entidades, [incidentRecord('2026-03-alfa')]), []);
  });

  it('keeps nombre, siglas, and nombres_anteriores unique across entities after normalization', () => {
    const collisions = [
      [{ nombre: 'Autoridad Marítima' }, { nombre: 'autoridad  maritima' }],
      [
        { nombre: 'Acme', siglas: 'ACM' },
        { nombre: 'Otra', siglas: 'acm' },
      ],
      [{ nombre: 'Acme' }, { nombre: 'Otra', siglas: 'ACME' }],
      [{ nombre: 'Instituto Nuevo', nombres_anteriores: ['Instituto Viejo'] }, { nombre: 'Instituto  viejo' }],
      [
        { nombre: 'Uno', nombres_anteriores: ['Dirección Antigua'] },
        { nombre: 'Dos', nombres_anteriores: ['Direccion antigua'] },
      ],
    ];
    for (const [first, second] of collisions) {
      const issues = checkCatalog([entityRecord('alfa', first), entityRecord('beta', second)], [], { today: TODAY });
      assert.deepEqual(
        issues.map((issue) => issue.rule),
        ['entity-name-unique'],
        JSON.stringify([first, second]),
      );
      assert.equal(issues[0].file, 'src/content/entidades/beta.yaml');
    }
    const distinct = [
      entityRecord('alfa', { nombre: 'Autoridad Marítima', siglas: 'AMP' }),
      entityRecord('beta', {
        nombre: 'Autoridad Portuaria',
        siglas: 'APP',
        nombres_anteriores: ['Dirección de Puertos'],
      }),
    ];
    assert.deepEqual(rulesFor(distinct, []), []);
  });

  it('enforces fecha_incidente <= fecha_publicacion <= fecha_revision <= today', () => {
    const entidades = [entityRecord('alfa')];
    const broken = [
      { fecha_incidente: '2026-03-16' },
      { fecha_publicacion: '2026-03-21' },
      { fecha_revision: '2026-12-16' },
      { fecha_publicacion: '2027-01-01', fecha_revision: '2027-01-02', fecha_incidente: undefined },
    ];
    for (const overrides of broken) {
      const rules = rulesFor(entidades, [incidentRecord('2026-03-alfa', overrides)]);
      assert.ok(rules.length > 0 && rules.every((rule) => rule === 'date-coherence'), JSON.stringify(overrides));
    }
  });

  it('rejects source dates in the future but allows sources older than the publication', () => {
    const entidades = [entityRecord('alfa')];
    assert.deepEqual(
      rulesFor(entidades, [
        incidentRecord('2026-03-alfa', { fuentes: [{ url: 'https://example.org/a', fecha: '2026-12-16' }] }),
      ]),
      ['date-coherence'],
    );
    assert.deepEqual(
      rulesFor(entidades, [
        incidentRecord('2026-03-alfa', { fuentes: [{ url: 'https://example.org/a', fecha: '2025-01-01' }] }),
      ]),
      [],
    );
  });

  it('keeps developments in order, reviewed, and tied to a source of the record', () => {
    const entidades = [entityRecord('alfa')];
    const fuente = 'https://example.org/a';
    const rulesOf = (overrides) =>
      checkCatalog(entidades, [incidentRecord('2026-03-alfa', { fuentes: [{ url: fuente }], ...overrides })], {
        today: TODAY,
      }).map((issue) => issue.rule);
    const base = incidentRecord('2026-03-alfa').data;
    const { fecha_publicacion: start, fecha_revision: end } = base;
    assert.deepEqual(
      rulesOf({
        eventos: [
          { fecha: start, fuente },
          { fecha: end, fuente },
        ],
        seguimiento: { ultima_novedad: end },
      }),
      [],
    );
    assert.deepEqual(rulesOf({ eventos: [{ fecha: start, fuente: 'https://example.org/otra' }] }), [
      'event-source-exists',
    ]);
    assert.deepEqual(
      rulesOf({
        eventos: [
          { fecha: end, fuente },
          { fecha: '2020-01-01', fuente },
        ],
      }),
      ['date-coherence'],
    );
    assert.deepEqual(rulesOf({ eventos: [{ fecha: '2099-01-01', fuente }] }), ['date-coherence']);
    assert.deepEqual(rulesOf({ seguimiento: { ultima_novedad: '2099-01-01' } }), ['date-coherence']);
  });

  it('keeps corrections inside [fecha_publicacion, fecha_revision] and in non-decreasing order', () => {
    const entidades = [entityRecord('alfa')];
    const broken = [
      [{ fecha: '2026-03-14' }],
      [{ fecha: '2026-03-21' }],
      [{ fecha: '2026-03-19' }, { fecha: '2026-03-17' }],
    ];
    for (const correcciones of broken) {
      const issues = checkCatalog(entidades, [incidentRecord('2026-03-alfa', { correcciones })], { today: TODAY });
      assert.deepEqual(
        issues.map((issue) => issue.rule),
        ['date-coherence'],
        JSON.stringify(correcciones),
      );
      assert.equal(issues[0].path[0], 'correcciones');
    }
  });

  it('rejects a source URL repeated inside one incident but allows it across incidents', () => {
    const entidades = [entityRecord('alfa')];
    const source = { url: 'https://example.org/a', fecha: '2026-03-15' };
    const issues = checkCatalog(entidades, [incidentRecord('2026-03-alfa', { fuentes: [source, { ...source }] })], {
      today: TODAY,
    });
    assert.deepEqual(
      issues.map((issue) => issue.rule),
      ['source-url-unique'],
    );
    assert.deepEqual(issues[0].path, ['fuentes', 1, 'url']);
    assert.deepEqual(rulesFor(entidades, [incidentRecord('2026-03-alfa-uno'), incidentRecord('2026-03-alfa-dos')]), []);
  });
});

// ---------------------------------------------------------------------------
// Hygiene scanner
// ---------------------------------------------------------------------------

// Synthetic samples only. None of these identifiers belongs to a real person.
const CEDULA_POSITIVES = [
  'titular 8-123-4567 afectado',
  '4-712-1234',
  '10-12-345',
  '13-1234-12345',
  'PE-12-3456',
  'E-8-102017',
  'N-19-1234',
  '8AV-12-345',
  '1PI-123-456',
  '8\u2013123\u20134567',
  '8-\u200B123-4567',
  'cédula 8 123 4567',
  'CIP: 8.123.4567',
  'pe-12-3456',
];

const CEDULA_EXTRA_POSITIVES = [
  'cédula No. 81234567',
  'Cédula de identidad personal: 8 123 4567',
  'cedula 8.123.456',
  '<td>8-123-4567</td>',
  '\uFF18-\uFF11\uFF12\uFF13-\uFF14\uFF15\uFF16\uFF17',
  'cédula del afectado PE 12 3456',
];

const CEDULA_NEGATIVES = [
  'fecha_publicacion: 2026-03-15',
  'id: 2026-03-css-prueba',
  'llame al 507-6123-4567',
  'tel. 6123-4567 o 800-1234',
  'Ley 81 de 2019',
  'Resolución ANTAI-PDP-038-2023',
  'RUC 155612345-2-2017 DV 45',
  'https://web.archive.org/web/20260315120000/https://example.org/a',
  'el 15-03-2026 se publicó',
  'más de 1.500.000 registros',
  'COVID-19',
  'ISO-27001-2022',
  'pasos 1-2-3',
  'se expusieron números de cédula y de teléfono',
  'cédula, nombre y 3 campos más',
  'versión v1-22-333',
];

const CEDULA_EXTRA_NEGATIVES = [
  'datos_expuestos:\n  - cedula\nfecha_revision: 2026-03-16',
  'datos_expuestos:\n  - cedula\npersonas_afectadas: 150000',
  'Se expusieron nombres, números de cédula y direcciones de 250.000 pacientes.',
  'La base contenía números de cédula de 1.200.000 personas.',
  'La base contenía cédulas de 1 200 000 personas.',
  'La exposición incluyó datos de cédula (2026-03-15).',
  'Registros afectados por cédula: 250.000 personas.',
  'Base de datos de cédula: 1.200.000 personas.',
  'El Municipio de Río Claro publicó la resolución el 2026-03-09.',
  'La participación fue de 12 345 678 usuarios.',
  'https://rioclaro.example.org/resoluciones/2026-014',
];

const CEDULA_KNOWN_TRADEOFFS = ['el 8-12-2026 se publicó', 'expediente 12-345-2025'];

describe('hygiene: text scanner for leaked personal data', () => {
  let scanText;
  let loadAllowlist;
  let MAX_YAML_BYTES;
  before(async () => {
    ({ scanText, loadAllowlist, MAX_YAML_BYTES } = await import('../src/lib/hygiene.ts'));
  });

  const FILE = 'src/content/incidentes/2026-03-prueba.yaml';
  const rulesIn = (content, allowlist = [], file = FILE) =>
    scanText(file, content, allowlist).map((finding) => finding.rule);

  it('detects every positive cedula sample', () => {
    for (const sample of [...CEDULA_POSITIVES, ...CEDULA_EXTRA_POSITIVES]) {
      assert.ok(rulesIn(sample).includes('cedula'), `expected a cedula finding in ${JSON.stringify(sample)}`);
    }
  });

  it('reports one finding per cedula even when the structural and contextual rules overlap', () => {
    assert.deepEqual(rulesIn('cédula 8-123-4567'), ['cedula']);
    assert.deepEqual(rulesIn('CIP: 8.123.4567'), ['cedula']);
  });

  it('does not flag dates, slugs, phones, RUC, resolutions, archive URLs, or formatted numbers', () => {
    for (const sample of [...CEDULA_NEGATIVES, ...CEDULA_EXTRA_NEGATIVES]) {
      assert.deepEqual(scanText(FILE, sample, []), [], `unexpected finding in ${JSON.stringify(sample)}`);
    }
  });

  it('flags the documented trade-offs unless they are allowlisted for that file', () => {
    assert.deepEqual(rulesIn('el 8-12-2026 se publicó'), ['cedula']);
    assert.deepEqual(rulesIn('expediente 12-345-2025'), ['cedula']);
    const allowlist = [
      { path: FILE, literal: '8-12-2026', reason: 'Publication date quoted from the source' },
      { path: FILE, literal: '12-345-2025', reason: 'Court file number' },
    ];
    for (const sample of CEDULA_KNOWN_TRADEOFFS) {
      assert.deepEqual(scanText(FILE, sample, allowlist), []);
      assert.deepEqual(rulesIn(sample, allowlist, 'src/content/incidentes/otro.yaml'), ['cedula']);
    }
    assert.deepEqual(rulesIn('titular 8-123-4567', allowlist), ['cedula']);
  });

  it('reports the file, the 1-based line, and the matched text of each finding', () => {
    const content = 'linea uno\nlinea \u2013 dos\ntitular 8-123-4567\nlinea cuatro\notro 4-712-1234\n';
    const findings = scanText(FILE, content, []);
    assert.deepEqual(
      findings.map(({ file, line, rule, match }) => ({ file, line, rule, match })),
      [
        { file: FILE, line: 3, rule: 'cedula', match: '8-123-4567' },
        { file: FILE, line: 5, rule: 'cedula', match: '4-712-1234' },
      ],
    );
    assert.ok(findings.every((finding) => finding.message.length > 0));
  });

  it('flags every email address, including obfuscated width and zero-width variants', () => {
    for (const sample of [
      'escriba a juan.perez@gmail.com',
      'protecciondedatos@css.gob.pa',
      'María <maria@entidad.example>',
      'juan.perez\uFF20gmail.com',
      'juan.perez\u200B@gmail.com',
      'mailto:prensa@entidad.gob.pa',
    ]) {
      assert.deepEqual(rulesIn(sample), ['email'], JSON.stringify(sample));
    }
    for (const sample of [
      'https://medium.com/@usuario/post',
      "import cloudflare from '@astrojs/cloudflare';",
      '@media (min-width: 40em)',
      'precio @ 3 por unidad',
    ]) {
      assert.deepEqual(rulesIn(sample), [], JSON.stringify(sample));
    }
  });

  it('allows an email only through an exact allowlist entry for the same file', () => {
    const content = 'Contacto institucional: protecciondedatos@css.gob.pa';
    const entry = { path: FILE, literal: 'protecciondedatos@css.gob.pa', reason: 'Published institutional mailbox' };
    assert.deepEqual(scanText(FILE, content, [entry]), []);
    assert.deepEqual(rulesIn(content, [{ ...entry, path: 'src/pages/otra.astro' }]), ['email']);
    assert.deepEqual(rulesIn(content, [{ ...entry, literal: 'datos@css.gob.pa' }]), ['email']);
    assert.deepEqual(rulesIn('otro.buzon@css.gob.pa', [entry]), ['email']);
  });

  it('never allows consumer email providers, even when they are allowlisted', () => {
    for (const address of [
      'juan.perez@gmail.com',
      'juan@googlemail.com',
      'juan@hotmail.com',
      'juan@hotmail.es',
      'juan@outlook.com',
      'juan@outlook.es',
      'juan@live.com',
      'juan@yahoo.com',
      'juan@yahoo.com.mx',
      'juan@icloud.com',
      'juan@proton.me',
      'juan@protonmail.com',
      'juan@mail.com',
      'juan@mail.gmail.com',
      'JUAN@GMAIL.COM',
    ]) {
      const allowlist = [
        { path: FILE, literal: address, reason: 'Attempted exception' },
        { path: FILE, literal: address.toLowerCase(), reason: 'Attempted exception' },
      ];
      assert.deepEqual(rulesIn(`contacto ${address}`, allowlist), ['email'], address);
    }
  });

  it('flags blocked domains anywhere in prose, with or without a scheme', () => {
    for (const sample of [
      'Ver https://breachforums.st/Thread-123',
      'http://abcdefghijklmnop.onion/',
      'copia en https://www.pastebin.com/raw/abc',
      'canal https://t.me/filtraciones',
      'disponible en breachforums.st/Thread-123',
      'descarga: mega.nz/file/abc',
      'https://web.archive.org/web/20260315120000/https://raidforums.com/Thread-1',
      'HTTPS://BREACHFORUMS.ST/Thread-1',
    ]) {
      assert.deepEqual(rulesIn(sample), ['blocked-domain'], JSON.stringify(sample));
    }
    for (const sample of [
      'https://example.org/a',
      'https://notpastebin.com/x',
      'https://format.me/x',
      'https://docs.google.com/document/d/abc',
      'const total = entry.data.fuentes.length;',
    ]) {
      assert.deepEqual(rulesIn(sample), [], JSON.stringify(sample));
    }
  });

  it('flags hash dump traces: long hex strings and bcrypt prefixes', () => {
    const hex32 = '0123456789abcdef'.repeat(2);
    for (const sample of [
      hex32,
      hex32.toUpperCase(),
      '0123456789abcdef0123'.repeat(2),
      hex32.repeat(2),
      hex32.repeat(4),
      `hash:${hex32};`,
    ]) {
      assert.deepEqual(rulesIn(sample), ['hex-string'], `${sample.length} characters`);
    }
    for (const sample of [hex32.slice(1), '20260315120000', 'deadbeef', '123e4567-e89b-12d3-a456-426614174000']) {
      assert.deepEqual(rulesIn(sample), [], sample);
    }
    for (const prefix of ['$2a$', '$2b$', '$2y$']) {
      assert.deepEqual(rulesIn(`clave ${prefix}12$abcdefghijklmnopqrstuv`), ['bcrypt-hash'], prefix);
    }
    assert.deepEqual(rulesIn('cuesta $2 por registro'), []);
  });

  it('caps the size of YAML files only', () => {
    const oversized = `# ${'z'.repeat(MAX_YAML_BYTES)}\n`;
    assert.deepEqual(rulesIn(oversized), ['file-size']);
    assert.deepEqual(rulesIn(oversized, [], 'src/pages/criterios.astro'), []);
    const multibyte = 'ñ'.repeat(Math.floor(MAX_YAML_BYTES / 2) + 1);
    assert.deepEqual(rulesIn(multibyte), ['file-size'], 'the cap counts UTF-8 bytes, not characters');
    assert.deepEqual(rulesIn(`# ${'z'.repeat(1024)}\n`), []);
  });

  it('loadAllowlist parses path|literal|reason lines and rejects malformed entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esclusas-allowlist-'));
    try {
      const file = join(dir, 'allowlist.txt');
      writeFileSync(
        file,
        [
          '# comment',
          '',
          'src/pages/criterios.astro|buzon@entidad.example|Institutional mailbox',
          '  src/content/incidentes/2026-03-x.yaml | 8-12-2026 | Date quoted from the source | with a pipe  ',
        ].join('\n'),
      );
      assert.deepEqual(loadAllowlist(file), [
        { path: 'src/pages/criterios.astro', literal: 'buzon@entidad.example', reason: 'Institutional mailbox' },
        {
          path: 'src/content/incidentes/2026-03-x.yaml',
          literal: '8-12-2026',
          reason: 'Date quoted from the source | with a pipe',
        },
      ]);

      for (const badLine of [
        'src/pages/criterios.astro|buzon@entidad.example',
        'src/pages/criterios.astro|buzon@entidad.example|  ',
        '|literal|reason',
        'path||reason',
      ]) {
        writeFileSync(file, `# header\n${badLine}\n`);
        assert.throws(() => loadAllowlist(file), /allowlist\.txt:2/, badLine);
      }
      assert.throws(() => loadAllowlist(join(dir, 'missing.txt')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// YAML loader (driven through the Astro Loader interface with a minimal context)
// ---------------------------------------------------------------------------

function createLoaderHarness() {
  const root = mkdtempSync(join(tmpdir(), 'esclusas-loader-'));
  const base = join(root, 'src/content/entidades');
  mkdirSync(base, { recursive: true });
  const entries = new Map();
  const parsedIds = [];
  const logged = [];
  const handlers = {};
  const context = {
    config: { root: pathToFileURL(`${root}/`) },
    store: {
      get: (id) => entries.get(id),
      set: (entry) => entries.set(entry.id, entry),
      delete: (id) => entries.delete(id),
      keys: () => [...entries.keys()],
    },
    parseData: async ({ id, data }) => {
      parsedIds.push(id);
      return data;
    },
    generateDigest: (data) =>
      createHash('sha256')
        .update(typeof data === 'string' ? data : JSON.stringify(data))
        .digest('hex'),
    watcher: { add() {}, on: (event, handler) => (handlers[event] = handler) },
    logger: { error: (message) => logged.push(String(message)), warn() {}, info() {} },
  };
  return { root, base, entries, parsedIds, logged, handlers, context };
}

describe('yaml-loader: strict YAML 1.2 collection loader', () => {
  let yamlCoreLoader;
  before(async () => {
    ({ yamlCoreLoader } = await import('../src/lib/yaml-loader.ts'));
  });

  const load = (harness) => yamlCoreLoader({ base: './src/content/entidades' }).load(harness.context);

  it('loads flat .yaml files as exact strings and ignores .gitkeep', async () => {
    const harness = createLoaderHarness();
    try {
      writeFileSync(join(harness.base, '.gitkeep'), '');
      writeFileSync(join(harness.base, 'alfa.yaml'), 'id: alfa\nfecha: 2026-02-30\nactivo: NO\n');
      await load(harness);
      assert.deepEqual([...harness.entries.keys()], ['alfa']);
      assert.deepEqual(harness.entries.get('alfa').data, { id: 'alfa', fecha: '2026-02-30', activo: 'NO' });
      assert.equal(harness.entries.get('alfa').filePath, 'src/content/entidades/alfa.yaml');
    } finally {
      rmSync(harness.root, { recursive: true, force: true });
    }
  });

  it('fails on files that are not .yaml and on subdirectories, naming them', async () => {
    const strays = {
      'minsa.yml': (base) => writeFileSync(join(base, 'minsa.yml'), 'id: minsa\n'),
      'mef.json': (base) => writeFileSync(join(base, 'mef.json'), '{"id":"mef"}\n'),
      'LEEME.md': (base) => writeFileSync(join(base, 'LEEME.md'), 'notas\n'),
      anidado: (base) => {
        mkdirSync(join(base, 'anidado'));
        writeFileSync(join(base, 'anidado', 'beta.yaml'), 'id: beta\n');
      },
    };
    for (const [name, create] of Object.entries(strays)) {
      const harness = createLoaderHarness();
      try {
        writeFileSync(join(harness.base, 'alfa.yaml'), 'id: alfa\n');
        create(harness.base);
        await assert.rejects(load(harness), (error) => {
          assert.ok(error.message.includes(`src/content/entidades/${name}`), error.message);
          return true;
        });
      } finally {
        rmSync(harness.root, { recursive: true, force: true });
      }
    }
  });

  it('names the file in YAML syntax, duplicate-key, and non-mapping errors', async () => {
    const broken = {
      'unterminated string': 'id: alfa\nnombre: "sin cerrar\n',
      'duplicate key': 'id: alfa\nid: beta\n',
      'two documents': 'id: alfa\n---\nid: beta\n',
      'top-level list': '- id: alfa\n',
      'empty file': '',
    };
    for (const [label, raw] of Object.entries(broken)) {
      const harness = createLoaderHarness();
      try {
        writeFileSync(join(harness.base, 'alfa.yaml'), raw);
        await assert.rejects(load(harness), (error) => {
          assert.ok(error.message.includes('src/content/entidades/alfa.yaml'), `${label}: ${error.message}`);
          return true;
        });
      } finally {
        rmSync(harness.root, { recursive: true, force: true });
      }
    }
  });

  it('revalidates unchanged files on every load and drops records whose file was removed', async () => {
    const harness = createLoaderHarness();
    try {
      writeFileSync(join(harness.base, 'alfa.yaml'), 'id: alfa\n');
      writeFileSync(join(harness.base, 'beta.yaml'), 'id: beta\n');
      await load(harness);
      await load(harness);
      assert.deepEqual(harness.parsedIds, ['alfa', 'beta', 'alfa', 'beta']);

      rmSync(join(harness.base, 'beta.yaml'));
      await load(harness);
      assert.deepEqual([...harness.entries.keys()], ['alfa']);
    } finally {
      rmSync(harness.root, { recursive: true, force: true });
    }
  });

  it('applies watcher changes and logs invalid edits instead of rejecting', async () => {
    const harness = createLoaderHarness();
    try {
      const file = join(harness.base, 'alfa.yaml');
      writeFileSync(file, 'id: alfa\nnombre: Uno\n');
      await load(harness);

      writeFileSync(file, 'id: alfa\nnombre: Dos\n');
      await harness.handlers.change(file);
      assert.equal(harness.entries.get('alfa').data.nombre, 'Dos');
      assert.deepEqual(harness.logged, []);

      writeFileSync(file, 'id: alfa\nnombre: "sin cerrar\n');
      await harness.handlers.change(file);
      assert.equal(harness.logged.length, 1);
      assert.ok(harness.logged[0].includes('src/content/entidades/alfa.yaml'), harness.logged[0]);

      rmSync(file);
      await harness.handlers.unlink(file);
      assert.deepEqual([...harness.entries.keys()], []);
    } finally {
      rmSync(harness.root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// End to end: `node scripts/validate.ts` and `astro build` over scratch workspaces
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

const runValidate = (cwd) => run(process.execPath, [VALIDATE_SCRIPT], cwd);
const runAstroBuild = (cwd, { force = true } = {}) => run(ASTRO_BIN, force ? ['build', '--force'] : ['build'], cwd);

// A real node_modules directory with one symlink per package keeps Astro's
// content cache (node_modules/.astro) private to each scratch workspace.
function linkNodeModules(dir) {
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(REPO_ROOT, 'node_modules'))) {
    if (name === '.astro' || name === '.vite') continue;
    symlinkSync(join(REPO_ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
}

function createWorkspace({ build = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-validate-'));
  const entries = build
    ? ['package.json', 'tsconfig.json', 'astro.config.mjs', 'cloudflare.config.ts', 'public', 'src', 'config']
    : ['src', 'config'];
  for (const entry of entries) {
    cpSync(join(REPO_ROOT, entry), join(dir, entry), { recursive: true });
  }
  rmSync(join(dir, 'src/content'), { recursive: true, force: true });
  cpSync(FIXTURES_DIR, join(dir, 'src/content'), { recursive: true });
  if (build) linkNodeModules(dir);
  return dir;
}

function editYaml(dir, relPath, mutate) {
  const path = join(dir, relPath);
  const data = parseYaml(readFileSync(path, 'utf-8'), { schema: 'core' });
  mutate(data);
  writeFileSync(path, stringifyYaml(data, { schema: 'core', lineWidth: 0 }));
}

const lineCount = (dir, relPath) => readFileSync(join(dir, relPath), 'utf-8').trimEnd().split('\n').length;
const lineOfText = (dir, relPath, text) =>
  readFileSync(join(dir, relPath), 'utf-8')
    .split('\n')
    .findIndex((line) => line.includes(text)) + 1;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errorLine = (file, rule, line = '\\d+') => new RegExp(`^${escapeRegExp(file)}:${line}: \\[${rule}\\] `, 'm');

const ENTITY = 'src/content/entidades/municipio-rio-claro.yaml';
const INCIDENT = 'src/content/incidentes/2026-03-municipio-rio-claro-exposicion.yaml';
const MULTINATIONAL_INCIDENT = 'src/content/incidentes/2025-11-globex-datos-acceso.yaml';

// Every case starts from the valid fixtures and introduces exactly one problem.
// `build` marks the cases that must also fail `astro build` with output that names `file`.
const FAILURE_CASES = [
  {
    name: 'misspelled optional key',
    file: INCIDENT,
    rule: 'schema',
    build: true,
    apply: (dir) => appendFileSync(join(dir, INCIDENT), 'fecha_incidnte: 2026-03-01\n'),
    line: (dir) => lineCount(dir, INCIDENT),
  },
  {
    name: 'whitespace-only title',
    file: INCIDENT,
    rule: 'schema',
    build: true,
    apply: (dir) => editYaml(dir, INCIDENT, (data) => (data.titulo = '   ')),
    line: (dir) => lineOfText(dir, INCIDENT, 'titulo:'),
  },
  {
    name: 'source URL with credentials',
    file: INCIDENT,
    rule: 'schema',
    build: true,
    apply: (dir) =>
      editYaml(
        dir,
        INCIDENT,
        (data) => (data.fuentes[0].url = 'https://usuario:clave@rioclaro.example.org/resoluciones/2026-014'),
      ),
    line: (dir) => lineOfText(dir, INCIDENT, 'url: https://usuario'),
  },
  {
    name: 'Wayback snapshot with an 8-digit timestamp',
    file: INCIDENT,
    rule: 'schema',
    apply: (dir) =>
      editYaml(
        dir,
        INCIDENT,
        (data) =>
          (data.fuentes[0].url_archivo =
            'https://web.archive.org/web/20260309/https://rioclaro.example.org/resoluciones/2026-014'),
      ),
    line: (dir) => lineOfText(dir, INCIDENT, 'url_archivo:'),
  },
  {
    name: 'source hosted on a leak forum',
    file: INCIDENT,
    rule: 'schema',
    apply: (dir) =>
      editYaml(dir, INCIDENT, (data) => {
        data.fuentes[0].url = 'https://breachforums.st/Thread-1';
        delete data.fuentes[0].url_archivo;
      }),
  },
  {
    name: 'incident id without the YYYY-MM- prefix',
    file: 'src/content/incidentes/municipio-rio-claro-exposicion.yaml',
    rule: 'schema',
    apply: (dir) => {
      editYaml(dir, INCIDENT, (data) => (data.id = 'municipio-rio-claro-exposicion'));
      renameSync(join(dir, INCIDENT), join(dir, 'src/content/incidentes/municipio-rio-claro-exposicion.yaml'));
    },
  },
  {
    name: 'incident dated after its publication',
    file: INCIDENT,
    rule: 'date-coherence',
    build: true,
    apply: (dir) => editYaml(dir, INCIDENT, (data) => (data.fecha_incidente = '2026-03-10')),
    line: (dir) => lineOfText(dir, INCIDENT, 'fecha_incidente:'),
  },
  {
    name: 'review date in the future',
    file: INCIDENT,
    rule: 'date-coherence',
    apply: (dir) => editYaml(dir, INCIDENT, (data) => (data.fecha_revision = '2999-01-01')),
  },
  {
    name: 'source URL repeated inside one incident',
    file: INCIDENT,
    rule: 'source-url-unique',
    apply: (dir) => editYaml(dir, INCIDENT, (data) => data.fuentes.push({ ...data.fuentes[0] })),
  },
  {
    name: 'dangling entidad_id',
    file: INCIDENT,
    rule: 'entidad-exists',
    apply: (dir) => editYaml(dir, INCIDENT, (data) => (data.entidad_id = 'entidad-inexistente')),
    line: (dir) => lineOfText(dir, INCIDENT, 'entidad_id:'),
  },
  {
    name: 'multinational incident without alcance_panama',
    file: MULTINATIONAL_INCIDENT,
    rule: 'alcance-panama-required',
    apply: (dir) => editYaml(dir, MULTINATIONAL_INCIDENT, (data) => delete data.alcance_panama),
  },
  {
    name: 'filename that differs from the YAML id',
    file: 'src/content/entidades/otro-nombre.yaml',
    rule: 'id-matches-filename',
    apply: (dir) =>
      cpSync(
        join(dir, 'src/content/entidades/clinica-bahia-azul.yaml'),
        join(dir, 'src/content/entidades/otro-nombre.yaml'),
      ),
  },
  {
    name: 'entity names that differ only by accents',
    file: 'src/content/entidades/municipio-rio-claro-duplicado.yaml',
    rule: 'entity-name-unique',
    apply: (dir) =>
      writeFileSync(
        join(dir, 'src/content/entidades/municipio-rio-claro-duplicado.yaml'),
        'id: municipio-rio-claro-duplicado\nnombre: MUNICIPIO DE RIO CLARO (entidad ficticia)\ntipo: publica\nsector: gobierno local\n',
      ),
    line: () => 2,
  },
  {
    name: 'record saved with a .yml extension',
    file: 'src/content/entidades/minsa.yml',
    rule: 'content-layout',
    build: true,
    apply: (dir) =>
      writeFileSync(
        join(dir, 'src/content/entidades/minsa.yml'),
        'id: minsa\nnombre: Entidad\ntipo: publica\nsector: salud\n',
      ),
  },
  {
    name: 'subdirectory inside a collection',
    file: 'src/content/incidentes/archivo-2026',
    rule: 'content-layout',
    build: true,
    apply: (dir) => {
      mkdirSync(join(dir, 'src/content/incidentes/archivo-2026'));
      cpSync(
        join(dir, INCIDENT),
        join(dir, 'src/content/incidentes/archivo-2026/2026-03-municipio-rio-claro-exposicion.yaml'),
      );
    },
  },
  {
    name: 'file outside the known collections',
    file: 'src/content/notas.md',
    rule: 'content-layout',
    apply: (dir) => writeFileSync(join(dir, 'src/content/notas.md'), 'notas\n'),
  },
  {
    name: 'YAML syntax error',
    file: ENTITY,
    rule: 'yaml',
    build: true,
    apply: (dir) =>
      writeFileSync(
        join(dir, ENTITY),
        'id: municipio-rio-claro\nnombre: "sin cerrar\ntipo: publica\nsector: gobierno local\n',
      ),
  },
  {
    name: 'duplicate YAML key',
    file: ENTITY,
    rule: 'yaml',
    apply: (dir) => appendFileSync(join(dir, ENTITY), 'tipo: publica\n'),
    line: (dir) => lineCount(dir, ENTITY),
  },
  {
    name: 'cedula in a YAML comment',
    file: INCIDENT,
    rule: 'cedula',
    apply: (dir) => appendFileSync(join(dir, INCIDENT), '# titular 8-123-4567\n'),
    line: (dir) => lineCount(dir, INCIDENT),
  },
  {
    name: 'personal email in prose',
    file: INCIDENT,
    rule: 'email',
    apply: (dir) => editYaml(dir, INCIDENT, (data) => (data.hechos += 'Contacto del afectado: juan.perez@gmail.com\n')),
    line: (dir) => lineOfText(dir, INCIDENT, 'juan.perez'),
  },
  {
    name: 'link to a paste site in prose',
    file: INCIDENT,
    rule: 'blocked-domain',
    apply: (dir) =>
      editYaml(dir, INCIDENT, (data) => (data.hechos += 'La muestra se publicó en https://pastebin.com/raw/abc\n')),
  },
  {
    name: 'hash dump trace',
    file: INCIDENT,
    rule: 'hex-string',
    apply: (dir) => appendFileSync(join(dir, INCIDENT), `# ${'0123456789abcdef'.repeat(2)}\n`),
  },
  {
    name: 'bcrypt hash prefix',
    file: INCIDENT,
    rule: 'bcrypt-hash',
    apply: (dir) => appendFileSync(join(dir, INCIDENT), '# $2b$12$abcdefghijklmnopqrstuv\n'),
  },
  {
    name: 'oversized YAML file',
    file: INCIDENT,
    rule: 'file-size',
    apply: (dir) => appendFileSync(join(dir, INCIDENT), `# ${'z'.repeat(80 * 1024)}\n`),
  },
  {
    name: 'cedula in a page',
    file: 'src/pages/prueba.astro',
    rule: 'cedula',
    apply: (dir) =>
      writeFileSync(
        join(dir, 'src/pages/prueba.astro'),
        '---\n---\n<html lang="es-PA"><body>\n<p>Cédula: 8 123 4567</p>\n</body></html>\n',
      ),
    line: () => 4,
  },
  {
    name: 'page that imports astro:content directly',
    file: 'src/pages/directo.astro',
    rule: 'astro-content-import',
    apply: (dir) =>
      writeFileSync(
        join(dir, 'src/pages/directo.astro'),
        "---\nimport { getCollection } from 'astro:content';\nconst incidentes = await getCollection('incidentes');\n---\n<p>{incidentes.length}</p>\n",
      ),
    line: () => 2,
  },
  {
    name: 'page that dynamically imports astro:content with backticks',
    file: 'src/pages/directo-dinamico.astro',
    rule: 'astro-content-import',
    apply: (dir) =>
      writeFileSync(
        join(dir, 'src/pages/directo-dinamico.astro'),
        "---\nconst { getCollection } = await import(`astro:content`);\nconst incidentes = await getCollection('incidentes');\n---\n<p>{incidentes.length}</p>\n",
      ),
    line: () => 2,
  },
  {
    name: 'Wayback snapshot with unparseable archived URL',
    file: INCIDENT,
    rule: 'schema',
    build: true,
    apply: (dir) =>
      editYaml(
        dir,
        INCIDENT,
        (data) =>
          (data.fuentes[0].url_archivo = 'https://web.archive.org/web/20260309180000/https://evil.example:99999/leak'),
      ),
  },
  {
    name: 'archive.ph snapshot with uppercase scheme and percent-encoded blocked host',
    file: INCIDENT,
    rule: 'schema',
    build: true,
    apply: (dir) =>
      editYaml(
        dir,
        INCIDENT,
        (data) => (data.fuentes[0].url_archivo = 'https://archive.ph/2026.03.15-000000/HTTPS://%70astebin.com/raw/abc'),
      ),
  },
];

// These tests run one at a time: concurrent `astro build` processes race for
// the workerd inspector port and fail with EADDRINUSE.
describe('validate CLI and astro build enforce the same data contract', () => {
  it('accepts the synthetic fixtures: validate exits 0, the build succeeds, and the catalog is memoized', async () => {
    const dir = createWorkspace({ build: true });
    try {
      writeFileSync(
        join(dir, 'src/pages/memo-probe.astro'),
        "---\nimport { loadValidatedCatalog } from '../lib/catalog';\nconst first = await loadValidatedCatalog();\nconst second = await loadValidatedCatalog();\n---\n<p>{first === second ? 'same-catalog' : 'different-catalog'}</p>\n",
      );

      const validation = await runValidate(dir);
      assert.equal(validation.status, 0, `Expected the fixtures to validate:\n${validation.output}`);
      assert.match(validation.stdout, /4 entidades, 6 incidentes/);
      assert.match(validation.stdout, /3 of 6 incidentes .*url_archivo/);
      assert.equal(validation.stderr, '');

      const build = await runAstroBuild(dir);
      assert.equal(build.status, 0, `Expected the fixtures to build:\n${build.output}`);
      const assets = join(dir, '.cloudflare/output/v1/workers/default/assets');
      const indexHtml = readFileSync(join(assets, 'index.html'), 'utf-8');
      assert.match(
        indexHtml,
        /Ver todas<\/span><span class="visually-hidden"[^>]*> las entidades<\/span>\s*<span class="section-link-total"[^>]*>\(4\)<\/span>/,
      );
      assert.match(
        indexHtml,
        /Ver todos<\/span><span class="visually-hidden"[^>]*> los incidentes<\/span>\s*<span class="section-link-total"[^>]*>\(6\)<\/span>/,
      );
      assert.match(readFileSync(join(assets, 'memo-probe/index.html'), 'utf-8'), /same-catalog/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const failure of FAILURE_CASES) {
    it(`validate rejects: ${failure.name}`, async () => {
      const dir = createWorkspace();
      try {
        failure.apply(dir);
        const validation = await runValidate(dir);
        assert.equal(validation.status, 1, `Expected exit code 1:\n${validation.output}`);
        const line = failure.line ? String(failure.line(dir)) : undefined;
        assert.match(validation.stderr, errorLine(failure.file, failure.rule, line));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    if (!failure.build) continue;
    it(`astro build rejects: ${failure.name}`, async () => {
      const dir = createWorkspace({ build: true });
      try {
        failure.apply(dir);
        const build = await runAstroBuild(dir);
        assert.notEqual(build.status, 0, `Expected astro build to fail:\n${build.output}`);
        assert.ok(
          build.output.includes(failure.file),
          `Expected the build output to name ${failure.file}:\n${build.output}`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('validate prints every error in one run, sorted by file and line', async () => {
    const dir = createWorkspace();
    try {
      appendFileSync(join(dir, INCIDENT), '# titular 8-123-4567\n# otro 4-712-1234\n');
      appendFileSync(join(dir, MULTINATIONAL_INCIDENT), 'correciones: []\n');
      writeFileSync(join(dir, 'src/content/entidades/minsa.yml'), 'id: minsa\n');

      const validation = await runValidate(dir);
      assert.equal(validation.status, 1);
      const reported = validation.stderr
        .split('\n')
        .map((line) => /^(\S+):(\d+): \[([a-z-]+)\] /.exec(line))
        .filter(Boolean)
        .map(([, file, line, rule]) => `${file}:${line}:${rule}`);
      const last = lineCount(dir, INCIDENT);
      assert.deepEqual(reported, [
        'src/content/entidades/minsa.yml:1:content-layout',
        `${MULTINATIONAL_INCIDENT}:${lineCount(dir, MULTINATIONAL_INCIDENT)}:schema`,
        `${INCIDENT}:${last - 1}:cedula`,
        `${INCIDENT}:${last}:cedula`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validate honors allowlist entries for institutional mailboxes but never for consumer providers', async () => {
    const dir = createWorkspace();
    try {
      const page = 'src/pages/contacto.astro';
      const allowlist = join(dir, 'config/hygiene-allowlist.txt');
      writeFileSync(join(dir, page), '---\n---\n<p>Escriba a protecciondedatos@entidad.example</p>\n');

      const withoutEntry = await runValidate(dir);
      assert.equal(withoutEntry.status, 1);
      assert.match(withoutEntry.stderr, errorLine(page, 'email', '3'));

      appendFileSync(allowlist, `${page}|protecciondedatos@entidad.example|Published institutional mailbox\n`);
      const withEntry = await runValidate(dir);
      assert.equal(withEntry.status, 0, withEntry.output);

      writeFileSync(join(dir, page), '---\n---\n<p>Escriba a alguien@gmail.com</p>\n');
      appendFileSync(allowlist, `${page}|alguien@gmail.com|Attempted exception\n`);
      const consumer = await runValidate(dir);
      assert.equal(consumer.status, 1);
      assert.match(consumer.stderr, errorLine(page, 'email', '3'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a rule tightened in an imported module fails the next build without --force', async () => {
    const dir = createWorkspace({ build: true });
    try {
      const first = await runAstroBuild(dir, { force: false });
      assert.equal(first.status, 0, `Expected the first build to succeed:\n${first.output}`);

      // Tighten a rule without touching any YAML file or src/content.config.ts.
      const schemasPath = join(dir, 'src/lib/schemas.ts');
      const original = readFileSync(schemasPath, 'utf-8');
      const tightened = original.replace("'critico', ", '');
      assert.notEqual(tightened, original, 'Expected to remove a risk level from the scratch copy of schemas.ts');
      writeFileSync(schemasPath, tightened);

      const second = await runAstroBuild(dir, { force: false });
      assert.notEqual(second.status, 0, `Expected the stale content store to be revalidated:\n${second.output}`);
      assert.match(second.output, /riesgo/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
