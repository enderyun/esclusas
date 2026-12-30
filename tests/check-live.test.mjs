/**
 * Post-deploy live check, end to end through `node scripts/check-live.ts`:
 * first against a local mock of the production site, broken one contract at a
 * time, then against the real build of the repository served by
 * `astro preview` (workerd).
 *
 * Each run writes the output of the check against the real build to
 * test-results/live/ (ignored by git).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { parse as parseYaml } from 'yaml';
import { corsOriginFor } from '../src/lib/live-check.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECK_LIVE = join(REPO_ROOT, 'scripts', 'check-live.ts');
const ASTRO_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'astro');
const ARTIFACT_DIR = join(REPO_ROOT, 'test-results', 'live');
const STRICT_ORIGIN = 'https://example.org';

// A faithful deployment serves the policy that public/_headers declares.
const CSP = /^\s+Content-Security-Policy:\s*(.+)$/m.exec(
  readFileSync(join(REPO_ROOT, 'public', '_headers'), 'utf-8'),
)[1];
const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};
const HTML_ROUTES = [
  '/',
  '/entidades/',
  '/incidentes/',
  '/datos/',
  '/criterios/',
  '/declaracion/',
  '/que-hacer/',
  '/sectores/',
];
const DATA_ROUTES = ['/datos/incidentes.json', '/datos/incidentes.csv', '/rss.xml', '/actualizaciones.xml'];
const NOT_FOUND = '/ruta-inexistente-esclusas-check/';
const ALL_CHECKS = [
  ...HTML_ROUTES,
  ...DATA_ROUTES,
  '/speculation-rules.json',
  '/og-image.png',
  '/robots.txt',
  '/sitemap-index.xml',
  '/declaracion',
  NOT_FOUND,
];

const MOCK_OG_PNG = (() => {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(1200, 16);
  buf.writeUInt32BE(630, 20);
  return buf;
})();

/** What the production site answers for `path`. */
function productionResponse(path) {
  const page = (status, head, extraHeaders = {}) => ({
    status,
    headers: { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8', ...extraHeaders },
    body: `<!DOCTYPE html><html lang="es-PA"><head>${head}<title>Esclusas</title></head><body></body></html>`,
  });
  const data = (contentType, body) => ({
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': contentType,
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
    },
    body,
  });
  if (HTML_ROUTES.includes(path)) {
    return page(200, '<link rel="canonical" href="https://esclusas.org/">', {
      'speculation-rules': '"/speculation-rules.json"',
    });
  }
  switch (path) {
    case '/datos/incidentes.json':
      return data(
        'application/json; charset=utf-8',
        JSON.stringify({ esquema: 'esclusas/incidentes@1', total: 0, incidentes: [] }),
      );
    case '/datos/incidentes.csv':
      return data('text/csv; charset=utf-8', '\uFEFFid,url,entidad_id\r\n');
    case '/rss.xml':
    case '/actualizaciones.xml':
      return data(
        'application/rss+xml; charset=utf-8',
        '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel></channel></rss>',
      );
    case '/speculation-rules.json':
      return {
        status: 200,
        headers: { ...SECURITY_HEADERS, 'content-type': 'application/speculationrules+json; charset=utf-8' },
        body: JSON.stringify({ prefetch: [{ where: { href_matches: '/*' }, eagerness: 'moderate' }] }),
      };
    case '/og-image.png':
      return {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          'content-type': 'image/png',
          'cross-origin-resource-policy': 'cross-origin',
        },
        body: MOCK_OG_PNG,
      };
    case '/robots.txt':
      return {
        status: 200,
        headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' },
        body: 'User-agent: *\nAllow: /\nSitemap: https://esclusas.org/sitemap-index.xml\n',
      };
    case '/sitemap-index.xml':
      return {
        status: 200,
        headers: { ...SECURITY_HEADERS, 'content-type': 'application/xml' },
        body: '<?xml version="1.0" encoding="UTF-8"?><sitemapindex><sitemap><loc>https://esclusas.org/sitemap-0.xml</loc></sitemap></sitemapindex>',
      };
    case '/declaracion':
      return { status: 307, headers: { ...SECURITY_HEADERS, location: '/declaracion/' }, body: '' };
    default:
      return page(404, '<meta name="robots" content="noindex">');
  }
}

/**
 * Serves the production responses on a loopback port. `mutate` may change
 * the response for one path, to break one contract at a time.
 */
async function startSite(mutate = (_path, response) => response) {
  const requests = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://mock.invalid').pathname;
    requests.push({ method: req.method, path, origin: req.headers.origin });
    const response = mutate(path, productionResponse(path), req);
    res.writeHead(response.status, response.headers).end(req.method === 'HEAD' ? undefined : response.body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
}

function run(file, args, options = {}) {
  return new Promise((done) => {
    execFile(file, args, { encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      const status = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      done({ status, stdout, stderr, output: `${stdout}\n${stderr}` });
    });
  });
}

const checkLive = (args) => run(process.execPath, [CHECK_LIVE, ...args], { cwd: REPO_ROOT });
const failedChecks = (stdout) => [...stdout.matchAll(/^FAIL[ \t]+(\S+)$/gm)].map(([, path]) => path);
const passedChecks = (stdout) => [...stdout.matchAll(/^ok[ \t]+(\S+)$/gm)].map(([, path]) => path);
const withoutHeader = (headers, name) => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));

test('the Origin header is sent to public hosts, and to loopback hosts only with --strict-cors-origin', () => {
  assert.equal(corsOriginFor(new URL('https://esclusas.org'), false), STRICT_ORIGIN);
  assert.equal(corsOriginFor(new URL('https://esclusas.example.workers.dev/'), false), STRICT_ORIGIN);
  for (const loopback of ['http://localhost:4321', 'http://127.0.0.1:4321/', 'http://[::1]:4321']) {
    assert.equal(corsOriginFor(new URL(loopback), false), undefined, loopback);
    assert.equal(corsOriginFor(new URL(loopback), true), STRICT_ORIGIN, loopback);
  }
});

test('a faithful deployment passes every check, and a loopback target gets no Origin header', async () => {
  const site = await startSite();
  try {
    const result = await checkLive([site.origin]);
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(passedChecks(result.stdout), ALL_CHECKS);
    assert.deepEqual(failedChecks(result.stdout), []);
    assert.deepEqual(new Set(site.requests.map((request) => request.path)), new Set(ALL_CHECKS));
    assert.deepEqual(
      site.requests.filter((request) => request.origin !== undefined),
      [],
    );
  } finally {
    await site.close();
  }
});

test('each broken contract fails the check that owns it, and only that check', async (t) => {
  const breakages = [
    {
      name: 'a CSP directive is missing',
      path: '/criterios/',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'content-security-policy': CSP.replace("; frame-ancestors 'none'", '') },
      }),
      problem: /content-security-policy: missing directive frame-ancestors 'none'/,
    },
    {
      name: 'a CSP directive is duplicated with a weaker first value',
      path: '/criterios/',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'content-security-policy': `script-src 'unsafe-inline'; ${CSP}` },
      }),
      problem:
        /content-security-policy: script-src is "'unsafe-inline'", expected "'self'"[\s\S]*duplicate directive script-src/,
    },
    {
      name: 'HSTS asks for preload',
      path: '/',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'strict-transport-security': 'max-age=31536000; includeSubDomains; preload' },
      }),
      problem: /strict-transport-security must not include preload/,
    },
    {
      name: 'the Permissions-Policy names interest-cohort',
      path: '/incidentes/',
      mutate: (response) => ({
        ...response,
        headers: {
          ...response.headers,
          'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
        },
      }),
      problem: /permissions-policy must not include interest-cohort/,
    },
    {
      name: 'the wildcard CORS header leaks onto the /datos/ page',
      path: '/datos/',
      mutate: (response) => ({ ...response, headers: { ...response.headers, 'access-control-allow-origin': '*' } }),
      problem: /access-control-allow-origin must be absent, got "\*"/,
    },
    {
      name: 'the JSON export loses its CORS header',
      path: '/datos/incidentes.json',
      mutate: (response) => ({ ...response, headers: withoutHeader(response.headers, 'access-control-allow-origin') }),
      problem: /access-control-allow-origin must be "\*", got none/,
    },
    {
      name: 'COOP is missing on HTML routes',
      path: '/entidades/',
      mutate: (response) => ({ ...response, headers: withoutHeader(response.headers, 'cross-origin-opener-policy') }),
      problem: /cross-origin-opener-policy must be "same-origin", got none/,
    },
    {
      name: 'CORP blocks cross-origin reads on the JSON export',
      path: '/datos/incidentes.json',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'cross-origin-resource-policy': 'same-origin' },
      }),
      problem: /cross-origin-resource-policy must be "cross-origin", got "same-origin"/,
    },
    {
      name: 'CORP blocks cross-origin embeds on /og-image.png',
      path: '/og-image.png',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'cross-origin-resource-policy': 'same-origin' },
      }),
      problem: /cross-origin-resource-policy must be "cross-origin", got "same-origin"/,
    },
    {
      name: '/og-image.png returns invalid PNG bytes',
      path: '/og-image.png',
      mutate: (response) => ({ ...response, body: Buffer.from('not a png') }),
      problem: /body must be a valid PNG image/,
    },
    {
      name: '/og-image.png returns a PNG with unexpected dimensions',
      path: '/og-image.png',
      mutate: (response) => {
        const wrongSize = Buffer.from(MOCK_OG_PNG);
        wrongSize.writeUInt32BE(800, 16);
        wrongSize.writeUInt32BE(600, 20);
        return { ...response, body: wrongSize };
      },
      problem: /expected 1200x630 PNG dimensions, got 800x600/,
    },
    {
      name: 'Speculation-Rules leaks onto robots.txt',
      path: '/robots.txt',
      mutate: (response) => ({
        ...response,
        headers: { ...response.headers, 'speculation-rules': '"/speculation-rules.json"' },
      }),
      problem: /speculation-rules must be absent/,
    },
    {
      name: 'the 404 page is indexable',
      path: NOT_FOUND,
      mutate: (response) => ({
        ...response,
        body: response.body.replace('<meta name="robots" content="noindex">', ''),
      }),
      problem: /body must contain "noindex"/,
    },
    {
      name: 'the JSON export breaks its schema',
      path: '/datos/incidentes.json',
      mutate: (response) => ({
        ...response,
        body: JSON.stringify({ esquema: 'esclusas/incidentes@2', incidentes: {} }),
      }),
      problem:
        /esquema must be "esclusas\/incidentes@1", got "esclusas\/incidentes@2"[\s\S]*incidentes must be an array/,
    },
    {
      name: 'the CSV export loses its byte order mark',
      path: '/datos/incidentes.csv',
      mutate: (response) => ({ ...response, body: response.body.slice(1) }),
      problem: /body must start with a UTF-8 byte order mark and "id,url,"/,
    },
    {
      name: 'the trailing slash redirect points elsewhere',
      path: '/declaracion',
      mutate: (response) => ({ ...response, headers: { ...response.headers, location: '/otra-ruta/' } }),
      problem: /location must resolve to \/declaracion\/ on the same origin, got "\/otra-ruta\/"/,
    },
    {
      name: 'the trailing slash redirect appends a query string',
      path: '/declaracion',
      mutate: (response) => ({ ...response, headers: { ...response.headers, location: '/declaracion/?extra=1' } }),
      problem: /location must resolve to \/declaracion\/ on the same origin, got "\/declaracion\/\?extra=1"/,
    },
    {
      name: 'the trailing slash redirect appends a fragment',
      path: '/declaracion',
      mutate: (response) => ({ ...response, headers: { ...response.headers, location: '/declaracion/#section' } }),
      problem: /location must resolve to \/declaracion\/ on the same origin, got "\/declaracion\/#section"/,
    },
  ];

  for (const breakage of breakages) {
    await t.test(breakage.name, async () => {
      const site = await startSite((path, response) => (path === breakage.path ? breakage.mutate(response) : response));
      try {
        const result = await checkLive([site.origin]);
        assert.equal(result.status, 1, result.output);
        assert.deepEqual(failedChecks(result.stdout), [breakage.path]);
        assert.match(result.stdout, breakage.problem);
        assert.match(result.stderr, new RegExp(`^check:live: 1 of ${ALL_CHECKS.length} checks failed$`, 'm'));
      } finally {
        await site.close();
      }
    });
  }
});

test('--strict-cors-origin sends the Origin header on loopback and catches a reflected origin', async () => {
  const faithful = await startSite();
  try {
    const result = await checkLive(['--strict-cors-origin', faithful.origin]);
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(new Set(faithful.requests.map((request) => request.origin)), new Set([STRICT_ORIGIN]));
  } finally {
    await faithful.close();
  }

  // Echoing the request Origin instead of "*" is a different policy than public/_headers declares.
  const reflecting = await startSite((_path, response, req) =>
    response.headers['access-control-allow-origin'] && req.headers.origin
      ? { ...response, headers: { ...response.headers, 'access-control-allow-origin': req.headers.origin } }
      : response,
  );
  try {
    const result = await checkLive([reflecting.origin, '--strict-cors-origin']);
    assert.equal(result.status, 1, result.output);
    assert.deepEqual(failedChecks(result.stdout), DATA_ROUTES);
    assert.match(result.stdout, /access-control-allow-origin must be "\*", got "https:\/\/example\.org"/);
  } finally {
    await reflecting.close();
  }
});

test('the command line fails closed on bad arguments, before any request, and on an unreachable site', async () => {
  const site = await startSite();
  try {
    for (const args of [
      [],
      ['--verbose', site.origin],
      [site.origin, site.origin],
      ['ftp://example.org'],
      ['esclusas.org'],
      [`${site.origin}/datos/`],
    ]) {
      const result = await checkLive(args);
      assert.equal(result.status, 1, `${JSON.stringify(args)}: expected exit 1:\n${result.output}`);
      assert.match(
        result.stderr,
        /^usage: bun run check:live <base URL> \[--strict-cors-origin\]$/m,
        JSON.stringify(args),
      );
    }
    assert.deepEqual(site.requests, [], 'Expected no request after an argument error');
  } finally {
    await site.close();
  }

  const unreachable = await checkLive([site.origin]);
  assert.equal(unreachable.status, 1, unreachable.output);
  assert.deepEqual(failedChecks(unreachable.stdout), ALL_CHECKS);
  assert.match(unreachable.stdout, /request failed/);
});

test('the deploy workflow waits for a new route to reach the edge, and still fails on a site that stays broken', async () => {
  const workflow = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'deploy.yml'), 'utf-8'));
  const step = workflow.jobs.deploy.steps.find(({ name }) => name === 'Verify the live site');
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-deploy-step-'));
  // The step runs as written, with the real check and without the real waits.
  writeFileSync(
    join(dir, 'bun'),
    `#!/bin/sh\n[ "$1 $2" = "run check:live" ] && shift 2 && exec "${process.execPath}" "${CHECK_LIVE}" "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  const runStep = (site) =>
    run('bash', ['-e', '-c', step.run], {
      cwd: REPO_ROOT,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SITE_URL: site.origin },
    });

  let missing = 2;
  const settling = await startSite((path, response) =>
    path === '/que-hacer/' && missing-- > 0 ? productionResponse(NOT_FOUND) : response,
  );
  const broken = await startSite((path, response) =>
    path === '/que-hacer/' ? productionResponse(NOT_FOUND) : response,
  );
  try {
    const recovered = await runStep(settling);
    assert.equal(recovered.status, 0, recovered.output);
    assert.match(recovered.stdout, new RegExp(`all ${ALL_CHECKS.length} checks passed`));

    const failed = await runStep(broken);
    assert.equal(failed.status, 1, failed.output);
    assert.deepEqual(new Set(failedChecks(failed.stdout)), new Set(['/que-hacer/']));
  } finally {
    await Promise.all([settling.close(), broken.close()]);
    rmSync(dir, { recursive: true, force: true });
  }
});

// The real build, served by astro preview.

function freePort() {
  return new Promise((done, fail) => {
    const server = createNetServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Copies the site with the records of the repository into `dir`. */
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
  // One symlink per package keeps Astro's content cache (node_modules/.astro) private to the workspace.
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(REPO_ROOT, 'node_modules'))) {
    if (name === '.astro' || name === '.vite') continue;
    symlinkSync(join(REPO_ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
}

test('the real build served by astro preview passes the live check, with and without the Origin header', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-live-'));
  const astro = (args) =>
    run(ASTRO_BIN, args, {
      cwd: dir,
      env: { ...process.env, HOME: dir, TMPDIR: dir, ASTRO_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
    });
  let baseUrl;
  let stopped;

  try {
    populateWorkspace(dir);
    const build = await astro(['build', '--force']);
    assert.equal(build.status, 0, `Expected the repository to build:\n${build.output}`);

    const preview = await astro(['preview', '--background', '--host', '127.0.0.1', '--port', String(await freePort())]);
    assert.equal(preview.status, 0, `Expected the preview server to start:\n${preview.output}`);
    baseUrl = /running at (http:\/\/127\.0\.0\.1:\d+)/.exec(preview.output)?.[1];
    assert.ok(baseUrl, `Expected the preview server to report its URL:\n${preview.output}`);

    const plain = await checkLive([baseUrl]);
    assert.equal(plain.status, 0, plain.output);
    assert.deepEqual(passedChecks(plain.stdout), ALL_CHECKS);

    const strict = await checkLive([baseUrl, '--strict-cors-origin']);
    assert.equal(strict.status, 0, strict.output);
    assert.deepEqual(passedChecks(strict.stdout), ALL_CHECKS);

    mkdirSync(ARTIFACT_DIR, { recursive: true });
    const evidence = [
      `$ bun run check:live <base>\n${plain.output}`,
      `$ bun run check:live <base> --strict-cors-origin\n${strict.output}`,
    ];
    writeFileSync(
      join(ARTIFACT_DIR, 'check-live.txt'),
      `${evidence.join('\n').replaceAll(baseUrl, '<base>').trimEnd()}\n`,
    );
  } finally {
    stopped = await astro(['preview', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(stopped.status, 0, `Expected the preview server to stop:\n${stopped.output}`);
  if (baseUrl) await assert.rejects(fetch(baseUrl), 'Expected the preview server to be down after the test');
});
