import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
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
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const ASTRO_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'astro');

function createScratchWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-verify-'));
  for (const entry of [
    'package.json',
    'tsconfig.json',
    'astro.config.mjs',
    'cloudflare.config.ts',
    'public',
    'src',
  ]) {
    cpSync(join(REPO_ROOT, entry), join(dir, entry), { recursive: true });
  }
  rmSync(join(dir, 'src/content'), { recursive: true, force: true });
  mkdirSync(join(dir, 'src/content/entidades'), { recursive: true });
  mkdirSync(join(dir, 'src/content/incidentes'), { recursive: true });
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

function runAstroBuild(cwd) {
  try {
    const stdout = execFileSync(ASTRO_BIN, ['build', '--force'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HOME: cwd, TMPDIR: cwd, ASTRO_TELEMETRY_DISABLED: '1' },
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    };
  }
}

const VALID_ENTITY_YAML = `id: css
nombre: Caja de Seguro Social
siglas: CSS
tipo: publica
sector: salud
`;

const VALID_MULTINATIONAL_YAML = `id: acme-global
nombre: Acme Global Corp
tipo: multinacional
sector: telecomunicaciones
`;

function makeIncidentYaml(overrides = {}) {
  const fields = {
    id: '2026-03-css-prueba',
    entidad_id: 'css',
    estado: 'confirmado',
    tipo_incidente: 'filtracion',
    fecha_publicacion: '2026-03-15',
    fecha_incidente: '2026-03-10',
    riesgo: 'alto',
    titulo: 'Incidente de prueba de esquema',
    resumen: 'Resumen de prueba para validacion.',
    hechos: '|\n  Relato de prueba en varias lineas.\n  Segunda linea de contexto.',
    datos_expuestos: '\n  - cedula\n  - contacto',
    respuesta_entidad: '|\n  Sin respuesta oficial documentada.',
    recomendaciones: '|\n  Cambiar contrasenas.',
    fuentes: `\n  - titulo: Comunicado oficial\n    url: https://example.org/comunicado\n    url_archivo: https://web.archive.org/web/20260315000000/https://example.org/comunicado\n    medio: Medio de prueba\n    fecha: 2026-03-15\n    tipo: oficial`,
    fecha_revision: '2026-03-16',
    ...overrides,
  };
  return (
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n') + '\n'
  );
}

describe('Esclusas scaffold, static assets output, and YAML catalog validation', () => {
  it('builds a 100% static assets-only default worker with valid YAML (including unquoted ISO dates)', () => {
    const dir = createScratchWorkspace();
    try {
      writeFileSync(join(dir, 'src/content/entidades/css.yaml'), VALID_ENTITY_YAML);
      writeFileSync(
        join(dir, 'src/content/incidentes/2026-03-css-prueba.yaml'),
        makeIncidentYaml(),
      );

      const res = runAstroBuild(dir);
      assert.equal(res.status, 0, `Expected build to succeed:\n${res.stdout}\n${res.stderr}`);

      const defaultWorkerDir = join(dir, '.cloudflare/output/v1/workers/default');
      const entries = readdirSync(defaultWorkerDir).sort();
      assert.deepEqual(entries, ['assets', 'worker.config.json']);

      const workerConfig = JSON.parse(
        readFileSync(join(defaultWorkerDir, 'worker.config.json'), 'utf-8'),
      );
      assert.equal(workerConfig.entrypoint, undefined);
      assert.equal(workerConfig.assets.runWorkerFirst, false);
      assert.equal(workerConfig.assets.notFoundHandling, '404-page');
      assert.deepEqual(Object.keys(workerConfig.env), ['ASSETS']);

      const indexHtml = readFileSync(join(defaultWorkerDir, 'assets/index.html'), 'utf-8');
      // The CSP travels as an HTTP header (public/_headers), never as a meta element.
      assert.doesNotMatch(indexHtml, /http-equiv/i);
      assert.match(indexHtml, /<link rel="stylesheet" href="\/_astro\/[\w.-]+\.css">/);
      assert.doesNotMatch(indexHtml, /<style\b/i);
      assert.match(indexHtml, /<script type="module" src="\/_astro\/[\w.-]+\.js"><\/script>/);
      assert.match(indexHtml, /Ver todas<span class="visually-hidden"[^>]*> las entidades<\/span>\s*<span class="section-link-total"[^>]*>\(1\)<\/span>/);
      assert.match(indexHtml, /Ver todos<span class="visually-hidden"[^>]*> los incidentes<\/span>\s*<span class="section-link-total"[^>]*>\(1\)<\/span>/);

      assert.equal(existsSync(join(defaultWorkerDir, 'assets/404.html')), true);
      const headers = readFileSync(join(defaultWorkerDir, 'assets/_headers'), 'utf-8');
      assert.ok(
        headers.includes(
          "\n  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'\n",
        ),
        `Expected the full CSP header in _headers:\n${headers}`,
      );
      assert.match(headers, /X-Frame-Options:\s*DENY/);
      assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
      assert.match(headers, /Cross-Origin-Opener-Policy:\s*same-origin/);
      assert.match(headers, /Cross-Origin-Resource-Policy:\s*same-origin/);
      assert.match(headers, /!\s*Cross-Origin-Resource-Policy\n\s+Cross-Origin-Resource-Policy:\s*cross-origin/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects dangling entidad_id references with non-zero build exit', () => {
    const dir = createScratchWorkspace();
    try {
      writeFileSync(
        join(dir, 'src/content/incidentes/2026-03-dangling.yaml'),
        makeIncidentYaml({ id: '2026-03-dangling', entidad_id: 'entidad-inexistente' }),
      );

      const res = runAstroBuild(dir);
      assert.notEqual(res.status, 0, 'Expected dangling entidad_id to fail build');
      assert.match(res.stdout + res.stderr, /entidad-inexistente/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects impossible calendar dates, both quoted and unquoted (2026-02-30, 2026-02-29, 2026-99-99)', () => {
    for (const [label, fechaPublicacion, fechaRevision] of [
      ['quoted', '"2026-02-30"', '"2026-99-99"'],
      ['unquoted-feb30', '2026-02-30', '2026-03-16'],
      ['unquoted-non-leap', '2026-02-29', '2026-03-16'],
      ['unquoted-99', '2026-99-99', '2026-03-16'],
    ]) {
      const dir = createScratchWorkspace();
      try {
        writeFileSync(join(dir, 'src/content/entidades/css.yaml'), VALID_ENTITY_YAML);
        writeFileSync(
          join(dir, 'src/content/incidentes/2026-03-bad-date.yaml'),
          makeIncidentYaml({
            id: '2026-03-bad-date',
            fecha_publicacion: fechaPublicacion,
            fecha_revision: fechaRevision,
          }),
        );

        const res = runAstroBuild(dir);
        assert.notEqual(
          res.status,
          0,
          `Expected invalid calendar date (${label}: ${fechaPublicacion}) to fail build`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('rejects non-HTTP(S) source URLs such as javascript:alert(1)', () => {
    const dir = createScratchWorkspace();
    try {
      writeFileSync(join(dir, 'src/content/entidades/css.yaml'), VALID_ENTITY_YAML);
      writeFileSync(
        join(dir, 'src/content/incidentes/2026-03-bad-url.yaml'),
        makeIncidentYaml({
          id: '2026-03-bad-url',
          fuentes: `\n  - titulo: Enlace malicioso\n    url: javascript:alert(1)\n    medio: Ninguno\n    fecha: 2026-03-15\n    tipo: prensa`,
        }),
      );

      const res = runAstroBuild(dir);
      assert.notEqual(res.status, 0, 'Expected javascript: URL to fail build');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects multinational incidents missing alcance_panama', () => {
    const dir = createScratchWorkspace();
    try {
      writeFileSync(join(dir, 'src/content/entidades/acme-global.yaml'), VALID_MULTINATIONAL_YAML);
      writeFileSync(
        join(dir, 'src/content/incidentes/2026-03-acme-sin-alcance.yaml'),
        makeIncidentYaml({
          id: '2026-03-acme-sin-alcance',
          entidad_id: 'acme-global',
          alcance_panama: undefined,
        }),
      );

      const res = runAstroBuild(dir);
      assert.notEqual(res.status, 0, 'Expected multinational without alcance_panama to fail build');
      assert.match(res.stdout + res.stderr, /alcance_panama/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects filename vs YAML id mismatches', () => {
    const dir = createScratchWorkspace();
    try {
      writeFileSync(join(dir, 'src/content/entidades/otro-nombre.yaml'), VALID_ENTITY_YAML);

      const res = runAstroBuild(dir);
      assert.notEqual(res.status, 0, 'Expected filename/id mismatch to fail build');
      assert.match(res.stdout + res.stderr, /does not match YAML id/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
