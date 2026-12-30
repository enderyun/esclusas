/**
 * Letter to the entity of an incident. Ways it could fail:
 * - it quotes a decree that was not in force, or a law that may not reach the entity;
 * - it asks an entity about a report that was refuted;
 * - it loses one of the five points of article 37 of the Decreto Ejecutivo 285 de 2021.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildRequestLetter, hasRequestLetter } from '../src/lib/request-letter.ts';

const incidente = (overrides = {}, tipo = 'publica') => ({
  titulo: 'Filtración de expedientes',
  estado: 'confirmado',
  fecha_publicacion: '2026-03-15',
  entidad: { nombre: 'Autoridad Ficticia', tipo },
  ...overrides,
});

it('offers the letter only when the decree reaches the incident', () => {
  assert.equal(hasRequestLetter(incidente()), true);
  assert.equal(hasRequestLetter(incidente({}, 'privada_panama')), true);
  assert.equal(hasRequestLetter(incidente({ estado: 'reportado_sin_confirmar' })), true);
  assert.equal(hasRequestLetter(incidente({ fecha_publicacion: '2021-05-28' })), true);
  assert.equal(hasRequestLetter(incidente({ fecha_publicacion: '2021-05-27' })), false);
  assert.equal(hasRequestLetter(incidente({ estado: 'desmentido' })), false);
  assert.equal(hasRequestLetter(incidente({}, 'multinacional')), false);
});

it('names the entity and the incident, and asks for the five points of article 37', () => {
  const letter = buildRequestLetter(incidente());
  for (const text of [
    'en Autoridad Ficticia:',
    'el 15 de marzo de 2026: "Filtración de expedientes"',
    'artículos 24 y 25',
    'artículo 37',
  ]) {
    assert.ok(letter.includes(text), `Expected "${text}"`);
  }
  assert.equal(letter.split('artículo 37')[1].match(/^\d\. /gm).length, 5);
});
