import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildBreadcrumbJsonLd,
  buildDatasetJsonLd,
  buildHomeJsonLd,
  buildIncidentJsonLd,
  buildSitemapLastmodMap,
  DEFAULT_OG_IMAGE_ALT,
  DEFAULT_OG_IMAGE_HEIGHT,
  DEFAULT_OG_IMAGE_PATH,
  DEFAULT_OG_IMAGE_WIDTH,
  serializeJsonLd,
} from '../src/lib/seo.ts';
import { readSitemapLastmodMap } from '../src/lib/sitemap-lastmod.ts';

const SITE = new URL('https://esclusas.org');

const ENTIDAD_A = {
  id: 'entidad-alpha',
  nombre: 'Autoridad Alpha',
  siglas: 'AA',
  tipo: 'publica',
  sector: 'gobierno central',
  grupo_sector: 'gobierno',
};

const ENTIDAD_B = {
  id: 'entidad-beta',
  nombre: 'Empresa Beta',
  tipo: 'privada_panama',
  sector: 'finanzas',
};

const ENTIDAD_VACIA = {
  id: 'entidad-sin-incidentes',
  nombre: 'Entidad Sin Incidentes',
  tipo: 'multinacional',
  sector: 'tecnologia',
};

const INCIDENTE_1 = {
  id: '2025-05-alpha-portal',
  url: 'https://esclusas.org/incidente/2025-05-alpha-portal/',
  entidad: ENTIDAD_A,
  estado: 'confirmado',
  tipo_incidente: 'filtracion',
  fecha_publicacion: '2025-05-10',
  riesgo: 'critico',
  titulo: 'Filtración en portal de trámites </script><script>alert(1)</script>',
  resumen: 'Resumen con línea\nsegunda y etiqueta <script>mal</script> & texto.',
  hechos: 'Hechos documentados.',
  datos_expuestos: ['cedula', 'contacto'],
  respuesta_entidad: 'Sin respuesta.',
  recomendaciones: 'Cambiar claves.',
  fuentes: [
    {
      titulo: 'Reporte público',
      url: 'https://example.org/reporte-alpha',
      medio: 'Medio Ejemplo',
      fecha: '2025-05-10',
      tipo: 'prensa',
    },
  ],
  fecha_revision: '2025-06-01',
};

const INCIDENTE_2 = {
  id: '2026-02-alpha-correo',
  url: 'https://esclusas.org/incidente/2026-02-alpha-correo/',
  entidad: ENTIDAD_A,
  estado: 'confirmado',
  tipo_incidente: 'acceso_no_autorizado',
  fecha_publicacion: '2026-02-14',
  riesgo: 'alto',
  titulo: 'Acceso no autorizado a correo interno',
  resumen: 'Segundo incidente en la misma entidad.',
  hechos: 'Hechos documentados.',
  datos_expuestos: ['credenciales', 'contacto'],
  respuesta_entidad: 'Respuesta institucional.',
  recomendaciones: 'Activar segundo factor.',
  fuentes: [
    {
      titulo: 'Aviso oficial',
      url: 'https://example.org/aviso-alpha',
      medio: 'Autoridad Alpha',
      fecha: '2026-02-14',
      tipo: 'oficial',
    },
  ],
  fecha_revision: '2026-03-20',
};

const INCIDENTE_3 = {
  id: '2026-01-beta-clientes',
  url: 'https://esclusas.org/incidente/2026-01-beta-clientes/',
  entidad: ENTIDAD_B,
  estado: 'reportado_sin_confirmar',
  tipo_incidente: 'ransomware',
  fecha_publicacion: '2026-01-08',
  riesgo: 'alto',
  titulo: 'Incidente en plataforma de clientes',
  resumen: 'Reporte público sobre Empresa Beta.',
  hechos: 'Hechos documentados.',
  datos_expuestos: ['financieros'],
  respuesta_entidad: 'Sin respuesta.',
  recomendaciones: 'Vigilar movimientos bancarios.',
  fuentes: [
    {
      titulo: 'Nota de prensa',
      url: 'https://example.org/nota-beta',
      medio: 'Prensa Ejemplo',
      fecha: '2026-01-08',
      tipo: 'prensa',
    },
  ],
  fecha_revision: '2026-02-10',
};

describe('SEO helpers: JSON-LD serialization, Schema.org builders, and sitemap lastmod', () => {
  it('escapes HTML-significant characters and line separators in serializeJsonLd while preserving JSON.parse round-trip', () => {
    const payload = {
      '@context': 'https://schema.org',
      '@type': 'Report',
      headline: 'Prueba </script><script>alert("xss")</script> <!-- & \u2028\u2029',
    };
    const serialized = serializeJsonLd(payload);
    assert.doesNotMatch(serialized, /[<>&\u2028\u2029]/);
    assert.ok(serialized.includes('\\u003c/script\\u003e'));
    assert.deepEqual(JSON.parse(serialized), payload);
  });

  it('builds Organization and WebSite JSON-LD for the home page with self-hosted OG image and no em/en dashes', () => {
    const schemas = buildHomeJsonLd(SITE);
    assert.equal(schemas.length, 2);
    const [org, website] = schemas;

    assert.equal(org['@context'], 'https://schema.org');
    assert.equal(org['@type'], 'Organization');
    assert.equal(org['@id'], 'https://esclusas.org/#organization');
    assert.equal(org.name, 'Esclusas');
    assert.equal(org.url, 'https://esclusas.org/');
    assert.deepEqual(org.logo, {
      '@type': 'ImageObject',
      url: `https://esclusas.org${DEFAULT_OG_IMAGE_PATH}`,
      width: DEFAULT_OG_IMAGE_WIDTH,
      height: DEFAULT_OG_IMAGE_HEIGHT,
    });
    assert.equal('email' in org, false, 'Organization JSON-LD must not embed email addresses');

    assert.equal(website['@context'], 'https://schema.org');
    assert.equal(website['@type'], 'WebSite');
    assert.equal(website['@id'], 'https://esclusas.org/#website');
    assert.equal(website.name, 'Esclusas');
    assert.equal(website.url, 'https://esclusas.org/');
    assert.equal(website.inLanguage, 'es-PA');
    assert.deepEqual(website.publisher, { '@id': 'https://esclusas.org/#organization' });

    const serialized = JSON.stringify(schemas);
    assert.doesNotMatch(serialized, /[«»\u2014\u2013]/);
    assert.doesNotMatch(DEFAULT_OG_IMAGE_ALT, /[«»\u2014\u2013]/);
  });

  it('builds Dataset JSON-LD for /datos/ with distributions and optional dateModified', () => {
    const withDate = buildDatasetJsonLd({ site: SITE, actualizado: '2026-03-20' });
    assert.equal(withDate['@context'], 'https://schema.org');
    assert.equal(withDate['@type'], 'Dataset');
    assert.equal(withDate.url, 'https://esclusas.org/datos/');
    assert.equal(withDate.license, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(withDate.isAccessibleForFree, true);
    assert.equal(withDate.inLanguage, 'es-PA');
    assert.equal(withDate.dateModified, '2026-03-20');
    assert.deepEqual(withDate.spatialCoverage, { '@type': 'Country', name: 'Panamá' });
    assert.deepEqual(withDate.distribution, [
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/json',
        contentUrl: 'https://esclusas.org/datos/incidentes.json',
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'text/csv',
        contentUrl: 'https://esclusas.org/datos/incidentes.csv',
      },
      {
        '@type': 'DataDownload',
        encodingFormat: 'application/rss+xml',
        contentUrl: 'https://esclusas.org/rss.xml',
      },
    ]);

    const withoutDate = buildDatasetJsonLd({ site: SITE, actualizado: null });
    assert.equal('dateModified' in withoutDate, false);
  });

  it('builds Report JSON-LD for an incident record and escapes script sequences when serialized', () => {
    const report = buildIncidentJsonLd(INCIDENTE_1, SITE);
    assert.equal(report['@context'], 'https://schema.org');
    assert.equal(report['@type'], 'Report');
    assert.equal(report.headline, INCIDENTE_1.titulo);
    assert.equal(report.description, 'Resumen con línea segunda y etiqueta <script>mal</script> & texto.');
    assert.equal(report.url, 'https://esclusas.org/incidente/2025-05-alpha-portal/');
    assert.deepEqual(report.mainEntityOfPage, {
      '@type': 'WebPage',
      '@id': 'https://esclusas.org/incidente/2025-05-alpha-portal/',
    });
    assert.equal(report.datePublished, '2025-05-10');
    assert.equal(report.dateModified, '2025-06-01');
    assert.equal(report.inLanguage, 'es-PA');
    assert.equal(report.image, 'https://esclusas.org/og-image.png');
    assert.equal(report.license, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(report.isAccessibleForFree, true);
    assert.deepEqual(report.about, {
      '@type': 'Organization',
      name: 'Autoridad Alpha',
      alternateName: 'AA',
      url: 'https://esclusas.org/entidad/entidad-alpha/',
    });
    assert.deepEqual(report.citation, ['https://example.org/reporte-alpha']);

    const serialized = serializeJsonLd(report);
    assert.doesNotMatch(serialized, /[<>]/);
    assert.equal(JSON.parse(serialized).headline, INCIDENTE_1.titulo);

    const withoutAcronym = buildIncidentJsonLd(INCIDENTE_3, SITE);
    assert.equal('alternateName' in withoutAcronym.about, false);
  });

  it('builds BreadcrumbList JSON-LD with 1-based positions and canonical URLs', () => {
    const crumbs = buildBreadcrumbJsonLd(
      [
        { label: 'Inicio', href: '/' },
        { label: 'Incidentes', href: '/incidentes/' },
        { label: 'Autoridad Alpha', href: '/entidad/entidad-alpha/' },
        { label: 'May 2025' },
      ],
      SITE,
      '/incidente/2025-05-alpha-portal/',
    );
    assert.equal(crumbs['@context'], 'https://schema.org');
    assert.equal(crumbs['@type'], 'BreadcrumbList');
    assert.deepEqual(crumbs.itemListElement, [
      { '@type': 'ListItem', position: 1, name: 'Inicio', item: 'https://esclusas.org/' },
      { '@type': 'ListItem', position: 2, name: 'Incidentes', item: 'https://esclusas.org/incidentes/' },
      {
        '@type': 'ListItem',
        position: 3,
        name: 'Autoridad Alpha',
        item: 'https://esclusas.org/entidad/entidad-alpha/',
      },
      {
        '@type': 'ListItem',
        position: 4,
        name: 'May 2025',
        item: 'https://esclusas.org/incidente/2025-05-alpha-portal/',
      },
    ]);
  });

  it('maps sitemap lastmod dates strictly from catalog fecha_revision without inventing dates for static or empty pages', () => {
    const plainIncidents = [INCIDENTE_1, INCIDENTE_2, INCIDENTE_3].map(({ entidad, url: _url, ...rest }) => ({
      ...rest,
      entidad_id: entidad.id,
    }));
    const mapA = buildSitemapLastmodMap([ENTIDAD_A, ENTIDAD_B, ENTIDAD_VACIA], plainIncidents, SITE);
    const mapB = buildSitemapLastmodMap([ENTIDAD_VACIA, ENTIDAD_B, ENTIDAD_A], plainIncidents.toReversed(), SITE);
    assert.deepEqual([...mapA.entries()].sort(), [...mapB.entries()].sort(), 'Map must be order-independent');

    // Catalog-wide listing pages use the latest revision across all incidents.
    for (const path of ['/', '/incidentes/', '/entidades/', '/datos/', '/sectores/']) {
      assert.equal(mapA.get(`https://esclusas.org${path}`), '2026-03-20', path);
    }
    // Static editorial pages omit lastmod.
    assert.equal(mapA.has('https://esclusas.org/criterios/'), false);
    assert.equal(mapA.has('https://esclusas.org/declaracion/'), false);
    assert.equal(mapA.has('https://esclusas.org/que-hacer/'), false);
    // Sector pages use their own incidents; an entity without grupo_sector belongs to "otros".
    assert.equal(mapA.get('https://esclusas.org/sectores/gobierno/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/sectores/otros/'), '2026-02-10');
    assert.equal(mapA.has('https://esclusas.org/sectores/salud/'), false);
    // A year with too few incidents has no annual report.
    assert.equal(mapA.has('https://esclusas.org/informe/2026/'), false);
    const busyYear = Array.from({ length: 5 }, (_, index) => ({
      ...plainIncidents[1],
      id: `2026-02-n${index}`,
      fecha_revision: `2026-04-0${index + 1}`,
    }));
    assert.equal(
      buildSitemapLastmodMap([ENTIDAD_A], busyYear, SITE).get('https://esclusas.org/informe/2026/'),
      '2026-04-05',
    );
    // Incident pages use their exact fecha_revision.
    assert.equal(mapA.get('https://esclusas.org/incidente/2025-05-alpha-portal/'), '2025-06-01');
    assert.equal(mapA.get('https://esclusas.org/incidente/2026-02-alpha-correo/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/incidente/2026-01-beta-clientes/'), '2026-02-10');
    // Entity pages use the latest fecha_revision among their incidents; entities without incidents omit lastmod.
    assert.equal(mapA.get('https://esclusas.org/entidad/entidad-alpha/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/entidad/entidad-beta/'), '2026-02-10');
    assert.equal(mapA.has('https://esclusas.org/entidad/entidad-sin-incidentes/'), false);
    // Filter pages use the latest fecha_revision of their matching incidents.
    assert.equal(mapA.get('https://esclusas.org/incidentes/anio/2025/'), '2025-06-01');
    assert.equal(mapA.get('https://esclusas.org/incidentes/anio/2026/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/incidentes/riesgo/critico/'), '2025-06-01');
    assert.equal(mapA.get('https://esclusas.org/incidentes/riesgo/alto/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/incidentes/tipo-entidad/publica/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/incidentes/tipo-entidad/privada-panama/'), '2026-02-10');
    assert.equal(mapA.get('https://esclusas.org/incidentes/dato/cedula/'), '2025-06-01');
    assert.equal(mapA.get('https://esclusas.org/incidentes/dato/contacto/'), '2026-03-20');
    assert.equal(mapA.get('https://esclusas.org/incidentes/dato/financieros/'), '2026-02-10');

    // Empty catalog produces an empty map.
    assert.equal(buildSitemapLastmodMap([ENTIDAD_VACIA], [], SITE).size, 0);
  });

  it('reads YAML records from disk for sitemap lastmod and skips malformed files cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esclusas-seo-sitemap-'));
    try {
      mkdirSync(join(dir, 'src/content/entidades'), { recursive: true });
      mkdirSync(join(dir, 'src/content/incidentes'), { recursive: true });
      writeFileSync(
        join(dir, 'src/content/entidades/css.yaml'),
        'id: css\nnombre: Caja de Seguro Social\ntipo: publica\nsector: salud\n',
      );
      writeFileSync(
        join(dir, 'src/content/incidentes/2026-03-css-prueba.yaml'),
        [
          'id: 2026-03-css-prueba',
          'entidad_id: css',
          'fecha_publicacion: 2026-03-10',
          'riesgo: alto',
          'datos_expuestos:',
          '  - cedula',
          'fecha_revision: 2026-03-18',
          '',
        ].join('\n'),
      );
      writeFileSync(join(dir, 'src/content/incidentes/broken.yaml'), ':::not valid yaml[[[\n');

      const map = readSitemapLastmodMap(dir, SITE);
      assert.equal(map.get('https://esclusas.org/'), '2026-03-18');
      assert.equal(map.get('https://esclusas.org/incidente/2026-03-css-prueba/'), '2026-03-18');
      assert.equal(map.get('https://esclusas.org/entidad/css/'), '2026-03-18');
      assert.equal(map.get('https://esclusas.org/incidentes/dato/cedula/'), '2026-03-18');
      assert.equal(map.has('https://esclusas.org/criterios/'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
