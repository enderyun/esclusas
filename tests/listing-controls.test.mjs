import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEntitySearchHaystack,
  compareEntityItems,
  compareIncidentItems,
  ENTITY_SORT_OPTIONS,
  INCIDENT_SORT_OPTIONS,
  isFlatIncidentSort,
  matchesSearchQuery,
} from '../src/lib/listing.ts';

const ENTITIES = [
  { name: 'Autoridad Nacional de Trámites', lastDate: '2026-05-18', incidents: 2, risk: 'critico' },
  { name: 'Clínica Bahía Azul', lastDate: '2025-02-20', incidents: 1, risk: 'alto' },
  { name: 'Globex Datos Internacional', lastDate: '2025-11-04', incidents: 1, risk: 'medio' },
  { name: 'Municipio de Río Claro', lastDate: '2026-03-09', incidents: 1, risk: 'bajo' },
  { name: 'Entidad Sin Registros', lastDate: '', incidents: 0, risk: 'sin_riesgo_activo' },
];

const INCIDENTS = [
  { id: '2026-05-autoridad-rumor', date: '2026-05-18', risk: 'bajo', entityName: 'Autoridad Nacional de Trámites' },
  { id: '2026-03-municipio-exposicion', date: '2026-03-09', risk: 'bajo', entityName: 'Municipio de Río Claro' },
  { id: '2025-11-globex-acceso', date: '2025-11-04', risk: 'medio', entityName: 'Globex Datos Internacional' },
  { id: '2025-02-clinica-ransomware', date: '2025-02-20', risk: 'alto', entityName: 'Clínica Bahía Azul' },
  {
    id: '2024-06-autoridad-expedientes',
    date: '2024-06-12',
    risk: 'critico',
    entityName: 'Autoridad Nacional de Trámites',
  },
];

describe('listing sort options', () => {
  it('exposes the expected entity and incident sort keys', () => {
    assert.deepEqual(
      ENTITY_SORT_OPTIONS.map((option) => option.value),
      ['reciente', 'antiguo', 'nombre-asc', 'nombre-desc', 'incidentes', 'riesgo'],
    );
    assert.deepEqual(
      INCIDENT_SORT_OPTIONS.map((option) => option.value),
      ['reciente', 'antiguo', 'riesgo', 'nombre-asc', 'nombre-desc'],
    );
  });

  it('labels the oldest-first sort in agreement with its noun: feminine entities, masculine incidents', () => {
    const labelOf = (options) => options.find((option) => option.value === 'antiguo')?.label;
    assert.equal(labelOf(ENTITY_SORT_OPTIONS), 'Menos recientes');
    assert.equal(labelOf(INCIDENT_SORT_OPTIONS), 'Más antiguos');
  });
});

describe('compareEntityItems', () => {
  const namesFor = (sort) => [...ENTITIES].sort((a, b) => compareEntityItems(a, b, sort)).map((item) => item.name);

  it('sorts alphabetically ascending and descending using Spanish collation', () => {
    assert.deepEqual(namesFor('nombre-asc'), [
      'Autoridad Nacional de Trámites',
      'Clínica Bahía Azul',
      'Entidad Sin Registros',
      'Globex Datos Internacional',
      'Municipio de Río Claro',
    ]);
    assert.deepEqual(namesFor('nombre-desc'), [
      'Municipio de Río Claro',
      'Globex Datos Internacional',
      'Entidad Sin Registros',
      'Clínica Bahía Azul',
      'Autoridad Nacional de Trámites',
    ]);
  });

  it('sorts by latest incident date descending and ascending while keeping undated entities last', () => {
    assert.deepEqual(namesFor('reciente'), [
      'Autoridad Nacional de Trámites',
      'Municipio de Río Claro',
      'Globex Datos Internacional',
      'Clínica Bahía Azul',
      'Entidad Sin Registros',
    ]);
    assert.deepEqual(namesFor('antiguo'), [
      'Clínica Bahía Azul',
      'Globex Datos Internacional',
      'Municipio de Río Claro',
      'Autoridad Nacional de Trámites',
      'Entidad Sin Registros',
    ]);
  });

  it('sorts by incident count descending with recent date and name tie-breaks', () => {
    assert.deepEqual(namesFor('incidentes'), [
      'Autoridad Nacional de Trámites',
      'Municipio de Río Claro',
      'Globex Datos Internacional',
      'Clínica Bahía Azul',
      'Entidad Sin Registros',
    ]);
  });

  it('sorts by top risk severity descending with sin_riesgo_activo last', () => {
    assert.deepEqual(namesFor('riesgo'), [
      'Autoridad Nacional de Trámites',
      'Clínica Bahía Azul',
      'Globex Datos Internacional',
      'Municipio de Río Claro',
      'Entidad Sin Registros',
    ]);
  });
});

describe('compareIncidentItems', () => {
  const idsFor = (sort) => [...INCIDENTS].sort((a, b) => compareIncidentItems(a, b, sort)).map((item) => item.id);

  it('preserves newest-first default ordering and supports oldest-first', () => {
    assert.deepEqual(idsFor('reciente'), [
      '2026-05-autoridad-rumor',
      '2026-03-municipio-exposicion',
      '2025-11-globex-acceso',
      '2025-02-clinica-ransomware',
      '2024-06-autoridad-expedientes',
    ]);
    assert.deepEqual(idsFor('antiguo'), [
      '2024-06-autoridad-expedientes',
      '2025-02-clinica-ransomware',
      '2025-11-globex-acceso',
      '2026-03-municipio-exposicion',
      '2026-05-autoridad-rumor',
    ]);
  });

  it('sorts incidents by severity descending with newest date tie-break', () => {
    assert.deepEqual(idsFor('riesgo'), [
      '2024-06-autoridad-expedientes',
      '2025-02-clinica-ransomware',
      '2025-11-globex-acceso',
      '2026-05-autoridad-rumor',
      '2026-03-municipio-exposicion',
    ]);
  });

  it('sorts incidents by entity name ascending and descending with newest date tie-break', () => {
    assert.deepEqual(idsFor('nombre-asc'), [
      '2026-05-autoridad-rumor',
      '2024-06-autoridad-expedientes',
      '2025-02-clinica-ransomware',
      '2025-11-globex-acceso',
      '2026-03-municipio-exposicion',
    ]);
    assert.deepEqual(idsFor('nombre-desc'), [
      '2026-03-municipio-exposicion',
      '2025-11-globex-acceso',
      '2025-02-clinica-ransomware',
      '2026-05-autoridad-rumor',
      '2024-06-autoridad-expedientes',
    ]);
  });

  it('flags non-chronological incident sorts as flat', () => {
    assert.equal(isFlatIncidentSort('reciente'), false);
    assert.equal(isFlatIncidentSort('antiguo'), false);
    assert.equal(isFlatIncidentSort('riesgo'), true);
    assert.equal(isFlatIncidentSort('nombre-asc'), true);
    assert.equal(isFlatIncidentSort('nombre-desc'), true);
  });
});

describe('entity inline search matching', () => {
  it('matches names, siglas, former names, sector, and entity type without accent sensitivity', () => {
    const haystack = buildEntitySearchHaystack({
      nombre: 'Autoridad Nacional de Trámites Ficticios',
      siglas: 'ANTF',
      nombres_anteriores: ['Dirección General de Trámites Ficticios'],
      sector: 'gobierno central',
      tipoLabel: 'pública',
    });

    assert.equal(matchesSearchQuery(haystack, ''), true);
    assert.equal(matchesSearchQuery(haystack, '   '), true);
    assert.equal(matchesSearchQuery(haystack, 'tramites'), true);
    assert.equal(matchesSearchQuery(haystack, 'antf'), true);
    assert.equal(matchesSearchQuery(haystack, 'direccion general'), true);
    assert.equal(matchesSearchQuery(haystack, 'gobierno publica'), true);
    assert.equal(matchesSearchQuery(haystack, 'tramites salud'), false);
  });
});
