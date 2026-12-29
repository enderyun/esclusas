/**
 * Totals behind the charts of the home page, for catalogs that the end-to-end fixtures do not cover.
 *
 * Ways it could fail:
 * - a year without incidents disappears, so 2020 and 2023 look consecutive;
 * - an empty catalog throws, or invents a year;
 * - "otros" beside a specific category counts as "only otros", or gets a bar of its own;
 * - an incident of unknown scope gets a bar of its own, or counts as "only otros";
 * - the order of the catalog changes the result.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { summarizeIncidents } from '../src/lib/stats.ts';

const incident = (fecha_publicacion, riesgo, tipo, datos_expuestos, estado = 'confirmado') => ({
  fecha_publicacion,
  riesgo,
  estado,
  datos_expuestos,
  entidad: { tipo },
});

const CATALOG = [
  incident('2023-05-01', 'medio', 'publica', ['otros']),
  incident('2023-02-01', 'critico', 'publica', ['salud', 'contacto', 'otros']),
  incident('2023-01-01', 'medio', 'multinacional', ['contacto'], 'reportado_sin_confirmar'),
  incident('2020-12-31', 'bajo', 'publica', ['otros']),
  incident('2020-06-01', 'medio', 'publica', ['por_confirmar']),
];

describe('summarizeIncidents', () => {
  it('keeps the years without incidents between the first and the last one', () => {
    const { years } = summarizeIncidents(CATALOG);
    assert.deepEqual(years.map(({ value, count }) => [value, count]), [['2020', 2], ['2021', 0], ['2022', 0], ['2023', 3]]);
    assert.deepEqual(years.at(-1).risks, [{ value: 'critico', count: 1 }, { value: 'medio', count: 2 }]);
    assert.deepEqual(years[1].risks, []);
  });

  it('counts each incident once in each of its specific categories', () => {
    const summary = summarizeIncidents(CATALOG);
    assert.deepEqual(summary.exposedData, [
      { value: 'contacto', count: 2, risks: [{ value: 'critico', count: 1 }, { value: 'medio', count: 1 }] },
      { value: 'salud', count: 1, risks: [{ value: 'critico', count: 1 }] },
    ]);
    assert.deepEqual(summary.undrawnData, [{ value: 'otros', count: 2 }, { value: 'por_confirmar', count: 1 }]);
    assert.deepEqual(summary.entityTypes, [
      { value: 'publica', count: 4, risks: [{ value: 'critico', count: 1 }, { value: 'medio', count: 2 }, { value: 'bajo', count: 1 }] },
      { value: 'multinacional', count: 1, risks: [{ value: 'medio', count: 1 }] },
    ]);
    assert.deepEqual(summary.statuses, [{ value: 'confirmado', count: 4 }, { value: 'reportado_sin_confirmar', count: 1 }]);
    assert.deepEqual(summary.risks, [{ value: 'critico', count: 1 }, { value: 'medio', count: 3 }, { value: 'bajo', count: 1 }]);
  });

  it('does not depend on the order of the catalog', () => {
    assert.deepEqual(summarizeIncidents(CATALOG.toReversed()), summarizeIncidents(CATALOG));
  });

  it('summarizes an empty catalog without inventing a year', () => {
    assert.deepEqual(summarizeIncidents([]), {
      statuses: [],
      risks: [],
      years: [],
      entityTypes: [],
      exposedData: [],
      undrawnData: [],
    });
  });
});
