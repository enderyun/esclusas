/**
 * Search of possible incidents in the feeds. Ways it could fail:
 * - a leak of water, or a hack in another country, is reported as a possible incident;
 * - an article already in the register, or already reported, comes back every week;
 * - the title of an article, which is untrusted text, adds links, mentions, or markup to the issue.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCandidates, isCandidate, parseFeed, selectCandidates } from '../src/lib/candidates.ts';

const item = (title, link = 'https://diario.example.net/nota', published = '2026-06-10T12:00:00Z', summary = '') => ({
  title,
  link,
  summary,
  published: new Date(published),
});
const batch = (items, feed = {}) => [
  { feed: { name: 'Diario', url: 'https://diario.example.net/rss', ...feed }, items },
];
const select = (batches, known = '') => selectCandidates(batches, { since: new Date('2026-06-05T00:00:00Z'), known });

describe('parseFeed', () => {
  it('reads plain text, entities, and CDATA, and skips the items it cannot trust', () => {
    const xml = `<rss><channel><title>Canal</title>
      <item><title>Filtran datos &amp; claves</title><link>https://a.example.org/1?x=1&amp;y=2</link><description>&lt;p&gt;Hola&lt;/p&gt;</description><pubDate>Wed, 10 Jun 2026 07:00:00 -0500</pubDate></item>
      <item><title><![CDATA[Ataque <b>informático</b>]]></title><link><![CDATA[https://a.example.org/2]]></link><pubDate><![CDATA[Wed, 10 Jun 2026 07:00:00 -0500]]></pubDate></item>
      <item><title>Sin fecha</title><link>https://a.example.org/3</link></item>
      <item><title>Enlace peligroso</title><link>javascript:alert(1)</link><pubDate>Wed, 10 Jun 2026 07:00:00 -0500</pubDate></item>
    </channel></rss>`;
    assert.deepEqual(
      parseFeed(xml).map(({ title, link, summary, published }) => [title, link, summary, published.toISOString()]),
      [
        ['Filtran datos & claves', 'https://a.example.org/1?x=1&y=2', 'Hola', '2026-06-10T12:00:00.000Z'],
        ['Ataque informático', 'https://a.example.org/2', '', '2026-06-10T12:00:00.000Z'],
      ],
    );
    assert.deepEqual(parseFeed('<html>no es un canal</html>'), []);
  });
});

describe('isCandidate', () => {
  it('recognizes the headlines of real incidents of the register', () => {
    for (const title of [
      'Minsa confirma acceso no autorizado a datos de vacunación',
      'Investigan supuesto hackeo a la Policía Nacional',
      'CSS sufre ciberataque; grupo publica archivos',
      'Filtran en línea los datos de unos 500 millones de usuarios de Facebook',
      'Imputan a dos personas por la venta de bases de datos del Tribunal Electoral',
      'Ministry of Health confirms data breach',
    ]) {
      assert.equal(isCandidate({ title, summary: '' }), true, title);
    }
  });

  it('leaves out leaks of water and everyday news', () => {
    for (const title of [
      'Filtraciones de agua afectan una escuela en Colón',
      'Capturan a un hombre por robo de un vehículo',
      'La Contraloría publica los datos de inflación de mayo',
      'Nueva venta de boletos para el partido de la selección',
    ]) {
      assert.equal(isCandidate({ title, summary: '' }), false, title);
    }
  });

  it('asks an international feed to mention Panama', () => {
    assert.equal(isCandidate({ title: 'Hackeo a un banco de Chile', summary: '' }, true), false);
    assert.equal(isCandidate({ title: 'Hackeo a un banco', summary: 'Ocurrió en Panamá.' }, true), true);
  });
});

describe('selectCandidates', () => {
  it('keeps the recent, new, and national news, once each and newest first', () => {
    const found = select(
      batch([
        item('Hackeo A', 'https://diario.example.net/a', '2026-06-08T00:00:00Z'),
        item('Hackeo B', 'https://www.diario.example.net/b/?utm_source=rss', '2026-06-09T00:00:00Z'),
        item('Hackeo B', 'https://diario.example.net/b', '2026-06-09T00:00:00Z'),
        item('Hackeo viejo', 'https://diario.example.net/viejo', '2026-01-01T00:00:00Z'),
        item('Hackeo ya registrado', 'https://diario.example.net/conocido?x=1'),
        item('Hackeo en China', 'https://diario.example.net/mundo/china'),
        item('Hackeo con enlace al foro', 'https://breachforums.st/Thread-1'),
      ]),
      '    url: https://diario.example.net/conocido\n',
    );
    assert.deepEqual(
      found.map(({ title }) => title),
      ['Hackeo B', 'Hackeo A'],
    );
  });

  it('never repeats what a previous report lists', () => {
    const batches = batch([item('Hackeo A')]);
    assert.deepEqual(select(batches, formatCandidates(select(batches), [])), []);
  });
});

describe('formatCandidates', () => {
  it('shows an untrusted title as plain text', () => {
    const report = formatCandidates(
      select(batch([item('Hackeo [clic](https://mal.example) @alguien <img src=x> `a`')])),
      ['Canal *caído*'],
    );
    const line = report.split('\n').find((text) => text.startsWith('- [ ]'));
    assert.ok(line.includes('\\[clic\\]\\('));
    assert.ok(line.includes('\\<img'));
    assert.ok(!/@[a-z]/.test(line), line);
    assert.deepEqual(line.match(/https?:\/\/\S+/g), ['https://diario.example.net/nota>']);
    assert.ok(report.includes('Canal \\*caído\\*'));
  });
});
