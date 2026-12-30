/**
 * Weekly link checker: extraction from the incident records, polite HTTP
 * checks, strict classification, and the reports.
 *
 * Nothing leaves the machine. The library tests call local servers directly.
 * The command line test keeps schema valid URLs on invented host names and
 * routes every request through a local proxy (NODE_USE_ENV_PROXY), which
 * answers for those hosts and refuses every HTTPS tunnel.
 *
 * Each run writes the reports of the command line test to test-results/links/
 * (ignored by git).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildReport,
  checkLinks,
  collectLinks,
  DEFAULT_ARCHIVE_HOST_DELAY_MS,
  DEFAULT_HOST_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  formatJson,
  formatMarkdown,
  formatText,
  hostDelayFor,
  isNonPublicIp,
} from '../src/lib/link-check.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECK_LINKS = join(REPO_ROOT, 'scripts', 'check-links.ts');
const ARTIFACT_DIR = join(REPO_ROOT, 'test-results', 'links');
const USER_AGENT = 'EsclusasLinkChecker/1.0 (+https://esclusas.org/criterios/)';
const TYPOGRAPHIC_DASHES = /[\u2012\u2013\u2014\u2015]|-{2}/;

/** Starts a local server. Every request is recorded before `handler` answers it. */
async function startServer(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, userAgent: req.headers['user-agent'] });
    handler(req, res);
  });
  const tunnels = [];
  server.on('connect', (req, socket) => {
    tunnels.push(req.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    tunnels,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
}

const target = (url) => ({
  url,
  references: [{ incidentId: '2026-01-prueba', title: 'Nota de prueba', kind: 'source' }],
});
const methodsFor = (server, path) =>
  server.requests.filter((request) => request.url === path).map((request) => request.method);

test('HEAD comes first, GET only after 405 or 501, and every answer is ok, blocked, or broken', async () => {
  let bodyDropped;
  const droppedBody = new Promise((done) => {
    bodyDropped = done;
  });
  const site = await startServer((req, res) => {
    const chain = /^\/chain\/(\d)$/.exec(req.url);
    if (chain) {
      const step = Number(chain[1]);
      if (step < 6) return res.writeHead(302, { location: `/chain/${step + 1}` }).end();
      return res.writeHead(200).end();
    }
    switch (req.url) {
      case '/ok':
        return res.writeHead(200).end();
      case '/moved':
        return res.writeHead(301, { location: '/ok' }).end();
      case '/head-not-allowed': {
        if (req.method === 'HEAD') return res.writeHead(405, { allow: 'GET' }).end();
        // An endless body: the checker must drop it as soon as the headers arrive.
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.write('<!DOCTYPE html>');
        const timer = setInterval(() => res.write('<p>more</p>'), 20);
        res.on('close', () => {
          clearInterval(timer);
          bodyDropped(!res.writableFinished);
        });
        return;
      }
      case '/head-not-implemented':
        return res.writeHead(req.method === 'HEAD' ? 501 : 200).end();
      case '/forbidden':
        return res.writeHead(403).end();
      case '/rate-limited':
        return res.writeHead(429, { 'retry-after': '3600' }).end();
      case '/not-found':
        return res.writeHead(404).end();
      case '/gone':
        return res.writeHead(410).end();
      case '/server-error':
        return res.writeHead(500).end();
      case '/loop-a':
        return res.writeHead(302, { location: '/loop-b' }).end();
      case '/loop-b':
        return res.writeHead(302, { location: '/loop-a' }).end();
      case '/bad-redirect':
        return res.writeHead(302, { location: 'ftp://files.example.org/nota' }).end();
      case '/slow': {
        const timer = setTimeout(() => res.writeHead(200).end(), 2_000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      default:
        return res.writeHead(404).end();
    }
  });

  const expected = {
    '/ok': { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' },
    '/moved': { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 1, reason: 'HTTP 200' },
    '/head-not-allowed': { status: 'ok', httpStatus: 200, method: 'GET', redirects: 0, reason: 'HTTP 200' },
    '/head-not-implemented': { status: 'ok', httpStatus: 200, method: 'GET', redirects: 0, reason: 'HTTP 200' },
    '/chain/1': { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 5, reason: 'HTTP 200' },
    '/forbidden': { status: 'blocked', httpStatus: 403, method: 'HEAD', redirects: 0, reason: 'HTTP 403' },
    '/rate-limited': { status: 'blocked', httpStatus: 429, method: 'HEAD', redirects: 0, reason: 'HTTP 429' },
    '/not-found': { status: 'broken', httpStatus: 404, method: 'HEAD', redirects: 0, reason: 'HTTP 404' },
    '/gone': { status: 'broken', httpStatus: 410, method: 'HEAD', redirects: 0, reason: 'HTTP 410' },
    '/server-error': { status: 'broken', httpStatus: 500, method: 'HEAD', redirects: 0, reason: 'HTTP 500' },
    '/loop-a': { status: 'broken', httpStatus: 302, method: 'HEAD', redirects: 1, reason: 'redirect loop' },
    '/chain/0': { status: 'broken', httpStatus: 302, method: 'HEAD', redirects: 5, reason: 'more than 5 redirects' },
    '/bad-redirect': {
      status: 'broken',
      httpStatus: 302,
      method: 'HEAD',
      redirects: 0,
      reason: 'invalid redirect target',
    },
    '/slow': { status: 'broken', httpStatus: null, method: 'HEAD', redirects: 0, reason: 'timeout after 300 ms' },
  };

  try {
    const urls = Object.keys(expected).map((path) => `${site.origin}${path}`);
    const results = await checkLinks(urls.map(target), { timeoutMs: 300, hostDelayMs: 0, allowPrivateTargets: true });

    assert.deepEqual(
      results.map((result) => result.url),
      urls,
      'Expected one result per target, in the order of the targets',
    );
    for (const result of results) {
      const path = result.url.slice(site.origin.length);
      const { status, httpStatus, method, redirects, reason } = result;
      assert.deepEqual({ status, httpStatus, method, redirects, reason }, expected[path], path);
      assert.deepEqual(result.references, target(result.url).references, `${path}: references are kept`);
    }

    // Blocked answers are respected: no GET retry, no second attempt.
    assert.deepEqual(methodsFor(site, '/forbidden'), ['HEAD']);
    assert.deepEqual(methodsFor(site, '/rate-limited'), ['HEAD']);
    assert.deepEqual(methodsFor(site, '/not-found'), ['HEAD']);
    assert.deepEqual(methodsFor(site, '/head-not-allowed'), ['HEAD', 'GET']);
    assert.deepEqual(methodsFor(site, '/head-not-implemented'), ['HEAD', 'GET']);
    assert.deepEqual(
      methodsFor(site, '/chain/6'),
      ['HEAD'],
      'Expected /chain/6 to be reached by the five redirect chain only',
    );
    assert.deepEqual(methodsFor(site, '/chain/0'), ['HEAD']);

    const timeout = new Promise((done) => setTimeout(() => done('still open'), 2_000));
    assert.equal(
      await Promise.race([droppedBody, timeout]),
      true,
      'Expected the GET body to be dropped before it ended',
    );

    for (const request of site.requests) {
      assert.equal(request.userAgent, USER_AGENT, `${request.method} ${request.url}: expected the honest user agent`);
    }
  } finally {
    await site.close();
  }
});

test('at most three requests run at once, one per host, and each host waits between its requests', async () => {
  const RESPONSE_MS = 60;
  const HOST_DELAY_MS = 40;
  let inFlight = 0;
  let maxInFlight = 0;
  const hosts = await Promise.all(
    [0, 1, 2, 3].map(async () => {
      const stats = { inFlight: 0, max: 0, starts: [] };
      const server = await startServer((_req, res) => {
        inFlight += 1;
        stats.inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        stats.max = Math.max(stats.max, stats.inFlight);
        stats.starts.push(performance.now());
        setTimeout(() => {
          inFlight -= 1;
          stats.inFlight -= 1;
          res.writeHead(200).end();
        }, RESPONSE_MS);
      });
      return { server, stats };
    }),
  );

  try {
    // Interleaved by host, so that three workers can run on three hosts at once.
    const targets = [0, 1, 2].flatMap((index) => hosts.map(({ server }) => target(`${server.origin}/nota-${index}`)));
    const results = await checkLinks(targets, {
      concurrency: 3,
      hostDelayMs: HOST_DELAY_MS,
      timeoutMs: 5_000,
      allowPrivateTargets: true,
    });

    assert.deepEqual(new Set(results.map((result) => result.status)), new Set(['ok']));
    assert.equal(maxInFlight, 3, 'Expected three requests in flight at most, and at least once');
    for (const { stats } of hosts) {
      assert.equal(stats.max, 1, 'Expected one request at a time per host');
      assert.equal(stats.starts.length, 3);
      for (let index = 1; index < stats.starts.length; index += 1) {
        const gap = stats.starts[index] - stats.starts[index - 1];
        assert.ok(gap >= RESPONSE_MS + HOST_DELAY_MS - 5, `Expected the host delay between requests, got ${gap} ms`);
      }
    }
  } finally {
    await Promise.all(hosts.map(({ server }) => server.close()));
  }
});

// Records.

/** One schema valid source entry. */
function fuente({ titulo, url, url_archivo: archivo }) {
  return [
    `  - titulo: ${titulo}`,
    `    url: ${url}`,
    ...(archivo ? [`    url_archivo: ${archivo}`] : []),
    '    medio: Diario de prueba',
    '    fecha: 2026-01-05',
    '    tipo: prensa',
  ].join('\n');
}

/** Writes one schema valid incident record with the given sources. */
function writeIncident(dir, id, fuentes) {
  mkdirSync(dir, { recursive: true });
  const record = [
    `id: ${id}`,
    'entidad_id: entidad-de-prueba',
    'estado: confirmado',
    'tipo_incidente: filtracion',
    `fecha_publicacion: ${id.slice(0, 7)}-05`,
    'riesgo: medio',
    'titulo: Incidente de prueba',
    'resumen: Resumen del incidente de prueba.',
    'hechos: Hechos del incidente de prueba.',
    'datos_expuestos:',
    '  - contacto',
    'respuesta_entidad: Respuesta de la entidad de prueba.',
    'recomendaciones: Recomendaciones de prueba.',
    'fuentes:',
    ...fuentes.map(fuente),
    `fecha_revision: ${id.slice(0, 7)}-06`,
    '',
  ].join('\n');
  writeFileSync(join(dir, `${id}.yaml`), record);
}

test('every source and archive URL is collected once, with every reference, and sources without an archive are listed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-links-records-'));
  const shared = 'https://prensa.example.org/nota-compartida';
  const sharedArchive = `https://web.archive.org/web/20260102030405/${shared}`;
  try {
    writeIncident(dir, '2026-01-primero', [
      { titulo: 'Nota compartida', url: shared, url_archivo: sharedArchive },
      { titulo: 'Comunicado oficial', url: 'https://oficial.example.org/comunicado' },
    ]);
    writeIncident(dir, '2026-02-segundo', [{ titulo: 'La misma nota, citada otra vez', url: shared }]);

    const { targets, missingArchive } = await collectLinks(dir);
    assert.deepEqual(targets, [
      {
        url: 'https://oficial.example.org/comunicado',
        references: [{ incidentId: '2026-01-primero', title: 'Comunicado oficial', kind: 'source' }],
      },
      {
        url: shared,
        references: [
          { incidentId: '2026-01-primero', title: 'Nota compartida', kind: 'source', archiveUrl: sharedArchive },
          { incidentId: '2026-02-segundo', title: 'La misma nota, citada otra vez', kind: 'source' },
        ],
      },
      {
        url: sharedArchive,
        references: [{ incidentId: '2026-01-primero', title: 'Nota compartida', kind: 'archive' }],
      },
    ]);
    assert.deepEqual(missingArchive, [
      { incidentId: '2026-01-primero', title: 'Comunicado oficial', url: 'https://oficial.example.org/comunicado' },
      { incidentId: '2026-02-segundo', title: 'La misma nota, citada otra vez', url: shared },
    ]);

    // A record that cannot be read stops the run instead of hiding its links.
    writeFileSync(join(dir, '2026-03-roto.yaml'), 'id: 2026-03-roto\nfuentes: [\n');
    await assert.rejects(collectLinks(dir), /2026-03-roto\.yaml/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Command line, end to end.

function checkLinksCli(args, { cwd, proxy }) {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [CHECK_LINKS, ...args],
      {
        cwd,
        encoding: 'utf-8',
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          http_proxy: proxy,
          https_proxy: proxy,
          NO_PROXY: '',
          no_proxy: '',
        },
      },
      (error, stdout, stderr) => {
        const status = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        done({ status, stdout, stderr, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

test('the command line checks the records, writes the Markdown and JSON reports, and only fails on request', async () => {
  // Answers as a forward proxy: request targets arrive as absolute URLs.
  const answers = {
    'http://diario.example.org/nota-vigente': [200],
    'http://diario-viejo.example.org/nota-movida': [301, { location: 'http://diario-nuevo.example.org/nota-nueva' }],
    'http://diario-nuevo.example.org/nota-nueva': [200],
    'http://gobierno.example.org/comunicado-retirado': [404],
    'http://revista.example.org/nota-protegida': [403],
  };
  const proxy = await startServer((req, res) => {
    const [status, headers] = answers[req.url] ?? [404];
    res.writeHead(status, headers).end();
  });
  const workspace = mkdtempSync(join(tmpdir(), 'esclusas-links-cli-'));
  const healthy = mkdtempSync(join(tmpdir(), 'esclusas-links-healthy-'));
  const vigente = 'http://diario.example.org/nota-vigente';
  const archivo = `https://web.archive.org/web/20260105101010/${vigente}`;

  try {
    const records = join(workspace, 'src', 'content', 'incidentes');
    writeIncident(records, '2026-01-filtracion-uno', [
      { titulo: 'Nota vigente', url: vigente, url_archivo: archivo },
      { titulo: 'Nota movida', url: 'http://diario-viejo.example.org/nota-movida' },
    ]);
    writeIncident(records, '2026-02-filtracion-dos', [
      { titulo: 'Nota vigente, citada otra vez', url: vigente },
      { titulo: 'Comunicado retirado', url: 'http://gobierno.example.org/comunicado-retirado' },
      { titulo: 'Nota protegida', url: 'http://revista.example.org/nota-protegida' },
    ]);
    const markdownPath = join(workspace, 'report.md');
    const jsonPath = join(workspace, 'report.json');

    // Broken links alone never fail the default run.
    const run = await checkLinksCli(['--format', 'markdown', '--output', markdownPath, '--json-summary', jsonPath], {
      cwd: workspace,
      proxy: proxy.origin,
    });
    assert.equal(run.status, 0, run.output);
    assert.equal(run.stdout, '', 'Expected the report in the --output file only');
    assert.match(run.stderr, /5 unique links/);

    const report = JSON.parse(readFileSync(jsonPath, 'utf-8'));
    assert.deepEqual(report.summary, { checked: 5, ok: 2, blocked: 1, archived: 0, broken: 2, missingArchive: 4 });
    const statusOf = Object.fromEntries(report.results.map((result) => [result.url, [result.status, result.reason]]));
    assert.deepEqual(statusOf[vigente], ['ok', 'HTTP 200']);
    assert.deepEqual(statusOf['http://diario-viejo.example.org/nota-movida'], ['ok', 'HTTP 200']);
    assert.deepEqual(statusOf['http://gobierno.example.org/comunicado-retirado'], ['broken', 'HTTP 404']);
    assert.deepEqual(statusOf['http://revista.example.org/nota-protegida'], ['blocked', 'HTTP 403']);
    assert.equal(statusOf[archivo][0], 'broken');
    assert.match(statusOf[archivo][1], /^network error/);
    assert.deepEqual(
      report.results.find((result) => result.url === vigente).references.map((reference) => reference.incidentId),
      ['2026-01-filtracion-uno', '2026-02-filtracion-dos'],
    );

    // Every HTTP request went to the local proxy, once per unique URL and hop, honestly identified.
    assert.deepEqual(proxy.requests.map((request) => `${request.method} ${request.url}`).sort(), [
      'HEAD http://diario-nuevo.example.org/nota-nueva',
      'HEAD http://diario-viejo.example.org/nota-movida',
      'HEAD http://diario.example.org/nota-vigente',
      'HEAD http://gobierno.example.org/comunicado-retirado',
      'HEAD http://revista.example.org/nota-protegida',
    ]);
    for (const request of proxy.requests) assert.equal(request.userAgent, USER_AGENT);
    assert.deepEqual(proxy.tunnels, ['web.archive.org:443']);

    const markdown = readFileSync(markdownPath, 'utf-8');
    assert.match(markdown, /\| 5 \| 2 \| 1 \| 0 \| 2 \| 4 \|/);
    assert.match(
      markdown,
      /^\| `2026-02-filtracion-dos` \| source \| <http:\/\/gobierno\.example\.org\/comunicado-retirado> \| HTTP 404 \|$/m,
    );
    assert.match(
      markdown,
      /^\| `2026-01-filtracion-uno` \| archive \| <https:\/\/web\.archive\.org\/web\/20260105101010\/http:\/\/diario\.example\.org\/nota-vigente> \| network error/m,
    );
    assert.ok(!markdown.includes('revista.example.org'), 'Blocked links are counted, not listed as broken');
    assert.match(markdown, /\b0 unavailable sources have an active url_archivo snapshot\b/);
    assert.match(markdown, /\b1 link answered 403 or 429\b/);
    assert.match(markdown, /\b4 sources have no url_archivo\b/);
    assert.doesNotMatch(markdown, TYPOGRAPHIC_DASHES);

    mkdirSync(ARTIFACT_DIR, { recursive: true });
    writeFileSync(join(ARTIFACT_DIR, 'report.md'), markdown);
    writeFileSync(join(ARTIFACT_DIR, 'report.json'), readFileSync(jsonPath, 'utf-8'));

    // --format json prints nothing but the report on stdout.
    const json = await checkLinksCli(['--format', 'json'], { cwd: workspace, proxy: proxy.origin });
    assert.equal(json.status, 0, json.output);
    assert.deepEqual(JSON.parse(json.stdout).summary, report.summary);

    const strict = await checkLinksCli(['--fail-on-broken'], { cwd: workspace, proxy: proxy.origin });
    assert.equal(strict.status, 1, `Expected --fail-on-broken to fail with broken links:\n${strict.output}`);
    assert.match(strict.stdout, /http:\/\/gobierno\.example\.org\/comunicado-retirado/);

    writeIncident(join(healthy, 'src', 'content', 'incidentes'), '2026-01-filtracion-uno', [
      { titulo: 'Nota vigente', url: vigente },
    ]);
    const clean = await checkLinksCli(['--fail-on-broken', '--format', 'markdown'], {
      cwd: healthy,
      proxy: proxy.origin,
    });
    assert.equal(clean.status, 0, clean.output);
    assert.match(clean.stdout, /No broken links/);
    assert.doesNotMatch(clean.stdout, TYPOGRAPHIC_DASHES);

    // A mistyped flag fails before any request.
    const requestsBefore = proxy.requests.length;
    for (const args of [['--verbose'], ['--output'], ['--format', 'html'], ['--format', 'json', 'extra']]) {
      const wrong = await checkLinksCli(args, { cwd: workspace, proxy: proxy.origin });
      assert.equal(wrong.status, 1, `${args.join(' ')}: expected exit 1:\n${wrong.output}`);
      assert.match(wrong.stderr, /^check:links: /m, args.join(' '));
    }
    assert.equal(proxy.requests.length, requestsBefore, 'Expected no request after an argument error');
  } finally {
    await proxy.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(healthy, { recursive: true, force: true });
  }
});

test('non-public IP classifier blocks loopback, link-local, private, mapped, and invalid addresses while allowing public IPs', () => {
  const blocked = [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '::ffff:10.0.0.1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    'fe80::1',
    'fe80::1%eth0',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    'not-an-ip',
  ];
  for (const ip of blocked) {
    assert.equal(isNonPublicIp(ip), true, `Expected ${ip} to be classified as non-public`);
  }

  const allowed = [
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '172.32.0.1',
    '100.128.0.1',
    '2001:4860:4860::8888',
    '2606:4700:4700::1111',
    '::ffff:93.184.216.34',
  ];
  for (const ip of allowed) {
    assert.equal(isNonPublicIp(ip), false, `Expected ${ip} to be classified as public`);
  }
});

test('default options refuse non-public initial URLs and non-public DNS resolutions before connecting', async () => {
  let lookupCalls = 0;
  const blockedUrls = [
    'http://127.0.0.1/secret',
    'http://[::1]/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/admin',
    'http://sub.localhost/admin',
    'http://intranet/health',
    'https://diario.example.org:8443/probe',
    'https://user:pass@diario.example.org/private',
    'https://pastebin.com/raw/abc',
    'ftp://files.example.org/nota',
  ];
  const initialResults = await checkLinks(blockedUrls.map(target), {
    hostDelayMs: 0,
    lookup: (_host, _opts, cb) => {
      lookupCalls += 1;
      cb(null, [{ address: '93.184.216.34', family: 4 }]);
    },
  });
  assert.equal(lookupCalls, 0, 'Expected non-public target URLs to be rejected before DNS resolution');
  for (const result of initialResults) {
    assert.equal(result.status, 'broken', result.url);
    assert.equal(result.httpStatus, null, result.url);
    assert.equal(result.reason, 'invalid target URL', result.url);
  }

  // Public hostnames that resolve to loopback, link-local, private, or mixed addresses are refused before connecting.
  const answersByHost = new Map([
    ['loopback.example.org', [{ address: '127.0.0.1', family: 4 }]],
    ['imds.example.org', [{ address: '169.254.169.254', family: 4 }]],
    ['v6loopback.example.org', [{ address: '::1', family: 6 }]],
    ['v4mapped.example.org', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    [
      'mixed.example.org',
      [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    ],
  ]);
  const dnsTargets = [...answersByHost.keys()].map((host) => target(`http://${host}/nota`));
  const dnsResults = await checkLinks(dnsTargets, {
    hostDelayMs: 0,
    timeoutMs: 1_000,
    lookup: (host, opts, cb) => {
      const addresses = answersByHost.get(host) ?? [];
      if (opts && typeof opts === 'object' && opts.all) cb(null, addresses);
      else if (addresses[0]) cb(null, addresses[0].address, addresses[0].family);
      else cb(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }), '', 4);
    },
  });
  for (const result of dnsResults) {
    assert.equal(result.status, 'broken', result.url);
    assert.equal(result.httpStatus, null, result.url);
    assert.equal(result.reason, 'non-public resolved address', result.url);
    assert.doesNotMatch(result.reason, /127\.0\.0\.1|169\.254\.169\.254|::1/);
  }
});

test('the CLI refuses redirects to IP literals, localhost, single labels, explicit ports, credentials, and blocked domains', async () => {
  const disallowedRedirects = [
    ['loopback-port', 'http://127.0.0.1:8080/secret'],
    ['ipv6-loopback', 'http://[::1]/secret'],
    ['imds', 'http://169.254.169.254/latest/meta-data/'],
    ['localhost', 'http://localhost/admin'],
    ['sub-localhost', 'http://app.localhost/admin'],
    ['single-label', 'http://intranet/health'],
    ['explicit-port', 'https://diario.example.org:8443/probe'],
    ['port-mismatch', 'https://diario.example.org:80/probe'],
    ['credentials', 'https://user:pass@diario.example.org/private'],
    ['blocked-domain', 'https://pastebin.com/raw/abc'],
    ['ftp-scheme', 'ftp://files.example.org/nota'],
    ['empty-location', ''],
  ];
  const answers = Object.fromEntries(
    disallowedRedirects.map(([slug, location]) => [`http://${slug}.example.org/nota`, [302, { location }]]),
  );
  const proxy = await startServer((req, res) => {
    const [status, headers] = answers[req.url] ?? [404];
    res.writeHead(status, headers).end();
  });
  const workspace = mkdtempSync(join(tmpdir(), 'esclusas-links-ssrf-'));

  try {
    writeIncident(
      join(workspace, 'src', 'content', 'incidentes'),
      '2026-01-ssrf-prueba',
      disallowedRedirects.map(([slug]) => ({
        titulo: `Redireccion ${slug}`,
        url: `http://${slug}.example.org/nota`,
      })),
    );
    const jsonPath = join(workspace, 'report.json');
    const run = await checkLinksCli(['--format', 'json', '--json-summary', jsonPath], {
      cwd: workspace,
      proxy: proxy.origin,
    });
    assert.equal(run.status, 0, run.output);

    const report = JSON.parse(readFileSync(jsonPath, 'utf-8'));
    assert.equal(report.summary.checked, disallowedRedirects.length);
    assert.equal(report.summary.broken, disallowedRedirects.length);
    for (const result of report.results) {
      assert.equal(result.status, 'broken', result.url);
      assert.equal(result.httpStatus, 302, result.url);
      assert.equal(result.redirects, 0, result.url);
      assert.equal(result.reason, 'invalid redirect target', result.url);
    }

    // No request was ever sent for any disallowed redirect target.
    assert.deepEqual(proxy.requests.map((request) => request.url).sort(), Object.keys(answers).sort());
    assert.deepEqual(proxy.tunnels, []);
  } finally {
    await proxy.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('initial URLs and redirects reject forbidden URL chars, exotic IPv4, trailing dots, and scheme-relative/backslash bypasses while allowing uppercase and relative redirects', async () => {
  let lookupCalls = 0;
  const badInitialUrls = [
    'http://0x7f000001/secret',
    'http://2130706433/secret',
    'http://0177.0.0.1/secret',
    'http://127.1/secret',
    'http://93.184.216.34/public-ip-literal',
    'http://[2606:4700:4700::1111]/public-v6-literal',
    'http://localhost./admin',
    'http://diario.example.org./nota',
    'http://diario.ex\tample.org/nota',
    'http://diario.example.org/nota\u202erlo',
    'http://diario.example.org/nota\u0000null',
    'http://diario.example.org/nota\u0085c1',
    'http://diario.example.org/nota\u200bzwsp',
    'http://diario.example.org/nota con espacio',
    '  http://diario.example.org/nota  ',
  ];
  const initial = await checkLinks(badInitialUrls.map(target), {
    hostDelayMs: 0,
    lookup: (_host, _opts, cb) => {
      lookupCalls += 1;
      cb(null, [{ address: '93.184.216.34', family: 4 }]);
    },
  });
  assert.equal(lookupCalls, 0);
  for (const result of initial) {
    assert.equal(result.status, 'broken', result.url);
    assert.equal(result.reason, 'invalid target URL', result.url);
  }

  const disallowed = [
    ['ipv4-hex', 'http://0x7f000001/secret'],
    ['ipv4-dec', 'http://2130706433/secret'],
    ['ipv4-octal', 'http://0177.0.0.1/secret'],
    ['trailing-dot-local', 'http://localhost./admin'],
    ['trailing-dot-host', 'http://diario.example.org./ok'],
    ['proto-rel-ip', '//127.0.0.1/secret'],
    ['proto-rel-local', '//localhost/admin'],
    ['backslash-ip', '\\\\127.0.0.1/secret'],
    ['slash-backslash-ip', '/\\127.0.0.1/secret'],
    ['triple-slash-ip', '///127.0.0.1/secret'],
    ['ws-location', '   '],
    ['tab-in-host', 'http://diario.ex\tample.org/ok'],
    ['c1-ctrl', 'http://diario.example.org/ok\u0085x'],
    ['space-in-location', 'http://diario.example.org/ok x'],
  ];
  const allowed = [
    ['upper-host', 'HTTP://DIARIO.EXAMPLE.ORG/ok'],
    ['relative-path', '/ok'],
    ['proto-rel-public', '//diario.example.org/ok'],
  ];
  const answers = {
    'http://diario.example.org/ok': [200],
    'http://relative-path.example.org/ok': [200],
    ...Object.fromEntries(
      [...disallowed, ...allowed].map(([slug, loc]) => [`http://${slug}.example.org/start`, [302, { location: loc }]]),
    ),
  };
  const proxy = await startServer((req, res) => {
    const [status, headers] = answers[req.url] ?? [404];
    res.writeHead(status, headers).end();
  });
  const workspace = mkdtempSync(join(tmpdir(), 'esclusas-links-s1-edge-'));
  try {
    writeIncident(
      join(workspace, 'src', 'content', 'incidentes'),
      '2026-01-s1-edge',
      [...disallowed, ...allowed].map(([slug]) => ({ titulo: slug, url: `http://${slug}.example.org/start` })),
    );
    const run = await checkLinksCli(['--format', 'json'], { cwd: workspace, proxy: proxy.origin });
    assert.equal(run.status, 0, run.output);
    const byUrl = new Map(JSON.parse(run.stdout).results.map((result) => [result.url, result]));
    for (const [slug] of disallowed) {
      const result = byUrl.get(`http://${slug}.example.org/start`);
      assert.equal(result.status, 'broken', slug);
      assert.equal(result.redirects, 0, slug);
      assert.equal(result.reason, 'invalid redirect target', slug);
    }
    for (const [slug] of allowed) {
      const result = byUrl.get(`http://${slug}.example.org/start`);
      assert.equal(result.status, 'ok', slug);
      assert.equal(result.redirects, 1, slug);
    }
  } finally {
    await proxy.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('async, empty, single-string, NAT64, and HTTPS non-public DNS resolutions are refused without leaking IPs', async () => {
  const answersByHost = new Map([
    ['empty-sync.example.org', { mode: 'sync-empty' }],
    ['empty-async.example.org', { mode: 'async-empty' }],
    ['single-str.example.org', { mode: 'single', address: '10.0.0.5', family: 4 }],
    ['nat64.example.org', { mode: 'async', entries: [{ address: '64:ff9b::169.254.169.254', family: 6 }] }],
    [
      'mix-mapped.example.org',
      {
        mode: 'async',
        entries: [
          { address: '93.184.216.34', family: 4 },
          { address: '::ffff:7f00:1', family: 6 },
        ],
      },
    ],
  ]);
  const targets = [
    ...[...answersByHost.keys()].map((host) => target(`http://${host}/nota`)),
    target('https://nat64.example.org/nota'),
  ];
  const results = await checkLinks(targets, {
    hostDelayMs: 0,
    timeoutMs: 1_000,
    lookup: (host, opts, cb) => {
      const entry = answersByHost.get(host);
      if (entry.mode === 'sync-empty') return cb(null, opts?.all ? [] : '', 4);
      if (entry.mode === 'async-empty') return setImmediate(() => cb(null, opts?.all ? [] : '', 4));
      if (entry.mode === 'single') return cb(null, entry.address, entry.family);
      return setImmediate(() => cb(null, entry.entries));
    },
  });
  for (const result of results) {
    assert.equal(result.status, 'broken', result.url);
    assert.equal(result.httpStatus, null, result.url);
    assert.equal(result.reason, 'non-public resolved address', result.url);
  }
});

test('unavailable sources backed by an ok url_archivo on every citing record are classified as archived, not broken', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'esclusas-links-archived-'));
  const retiredWithArchive = 'http://hotel.example.org/protectingourcustomers/hotellist/';
  const retiredArchive = `https://web.archive.org/web/20160206132813/${retiredWithArchive}`;

  const sharedAllArchived = 'https://prensa.example.org/nota-retirada-con-respaldos';
  const sharedArchiveA = `https://web.archive.org/web/20260101101010/${sharedAllArchived}`;
  const sharedArchiveB = `https://web.archive.org/web/20260102101010/${sharedAllArchived}`;

  const sharedPartial = 'https://prensa.example.org/nota-retirada-parcial';
  const sharedPartialArchive = `https://web.archive.org/web/20260103101010/${sharedPartial}`;

  const blockedArchiveSource = 'https://gobierno.example.org/aviso-retirado-archivo-bloqueado';
  const blockedArchive = `https://web.archive.org/web/20260104101010/${blockedArchiveSource}`;

  const brokenArchiveSource = 'https://gobierno.example.org/aviso-retirado-archivo-roto';
  const brokenArchive = `https://web.archive.org/web/20260105101010/${brokenArchiveSource}`;

  const healthySourceBrokenArchive = 'https://diario.example.org/nota-activa-archivo-roto';
  const deadArchive = `https://web.archive.org/web/20260106101010/${healthySourceBrokenArchive}`;

  try {
    writeIncident(dir, '2026-01-caso-uno', [
      { titulo: 'Lista retirada', url: retiredWithArchive, url_archivo: retiredArchive },
      { titulo: 'Nota compartida A', url: sharedAllArchived, url_archivo: sharedArchiveA },
      { titulo: 'Nota parcial con archivo', url: sharedPartial, url_archivo: sharedPartialArchive },
      { titulo: 'Aviso archivo bloqueado', url: blockedArchiveSource, url_archivo: blockedArchive },
      { titulo: 'Aviso archivo roto', url: brokenArchiveSource, url_archivo: brokenArchive },
      { titulo: 'Nota activa archivo roto', url: healthySourceBrokenArchive, url_archivo: deadArchive },
    ]);
    writeIncident(dir, '2026-02-caso-dos', [
      { titulo: 'Nota compartida B', url: sharedAllArchived, url_archivo: sharedArchiveB },
      { titulo: 'Nota parcial sin archivo', url: sharedPartial },
    ]);

    const { targets, missingArchive } = await collectLinks(dir);
    const outcomes = new Map([
      [retiredWithArchive, { status: 'broken', httpStatus: 503, method: 'HEAD', redirects: 0, reason: 'HTTP 503' }],
      [retiredArchive, { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' }],
      [sharedAllArchived, { status: 'broken', httpStatus: 410, method: 'HEAD', redirects: 0, reason: 'HTTP 410' }],
      [sharedArchiveA, { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' }],
      [sharedArchiveB, { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' }],
      [sharedPartial, { status: 'broken', httpStatus: 404, method: 'HEAD', redirects: 0, reason: 'HTTP 404' }],
      [sharedPartialArchive, { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' }],
      [blockedArchiveSource, { status: 'broken', httpStatus: 503, method: 'HEAD', redirects: 0, reason: 'HTTP 503' }],
      [blockedArchive, { status: 'blocked', httpStatus: 429, method: 'HEAD', redirects: 0, reason: 'HTTP 429' }],
      [brokenArchiveSource, { status: 'broken', httpStatus: 503, method: 'HEAD', redirects: 0, reason: 'HTTP 503' }],
      [brokenArchive, { status: 'broken', httpStatus: 404, method: 'HEAD', redirects: 0, reason: 'HTTP 404' }],
      [healthySourceBrokenArchive, { status: 'ok', httpStatus: 200, method: 'HEAD', redirects: 0, reason: 'HTTP 200' }],
      [deadArchive, { status: 'broken', httpStatus: 404, method: 'HEAD', redirects: 0, reason: 'HTTP 404' }],
    ]);

    const rawResults = targets.map((entry) => ({ ...entry, ...outcomes.get(entry.url) }));
    const report = buildReport(rawResults, missingArchive);

    // Input results are not mutated in place.
    assert.equal(rawResults.find((result) => result.url === retiredWithArchive).status, 'broken');

    assert.deepEqual(report.summary, {
      checked: 13,
      ok: 5,
      blocked: 1,
      archived: 2,
      broken: 5,
      missingArchive: 1,
    });

    const statusByUrl = Object.fromEntries(report.results.map((result) => [result.url, result.status]));
    assert.equal(statusByUrl[retiredWithArchive], 'archived');
    assert.equal(statusByUrl[sharedAllArchived], 'archived');
    assert.equal(statusByUrl[sharedPartial], 'broken', 'Missing archive on one citing record keeps the source broken');
    assert.equal(statusByUrl[blockedArchiveSource], 'broken', 'Blocked archive does not excuse an unavailable source');
    assert.equal(statusByUrl[brokenArchiveSource], 'broken', 'Broken archive does not excuse an unavailable source');
    assert.equal(statusByUrl[brokenArchive], 'broken');
    assert.equal(statusByUrl[deadArchive], 'broken', 'Broken archive always stays broken even when the source is ok');

    const markdown = formatMarkdown(report);
    assert.match(markdown, /\| 13 \| 5 \| 1 \| 2 \| 5 \| 1 \|/);
    assert.match(markdown, /### Archived sources/);
    assert.match(markdown, /\b2 unavailable sources have an active url_archivo snapshot\b/);
    assert.match(
      markdown,
      new RegExp(`^\\| \`2026-01-caso-uno\` \\| <${retiredWithArchive.replaceAll('/', '\\/')}> \\| HTTP 503 \\|$`, 'm'),
    );
    const brokenSection = markdown.slice(
      markdown.indexOf('### Broken links'),
      markdown.indexOf('### Archived sources'),
    );
    assert.ok(!brokenSection.includes(retiredWithArchive), 'Archived source must not appear in Broken links');
    assert.ok(
      !brokenSection.includes(sharedAllArchived),
      'Fully archived shared source must not appear in Broken links',
    );
    assert.ok(brokenSection.includes(sharedPartial), 'Partially archived shared source must appear in Broken links');
    assert.ok(brokenSection.includes(blockedArchiveSource), 'Source with blocked archive must appear in Broken links');
    assert.ok(brokenSection.includes(deadArchive), 'Broken archive must appear in Broken links');
    assert.doesNotMatch(markdown, TYPOGRAPHIC_DASHES);

    const text = formatText(report);
    assert.match(text, /13 unique links checked: 5 ok, 1 blocked, 2 archived, 5 broken\./);
    assert.match(text, /Archived \(source unavailable, active url_archivo; informational only\):/);
    assert.doesNotMatch(text, TYPOGRAPHIC_DASHES);

    assert.deepEqual(JSON.parse(formatJson(report)).summary, report.summary);

    // When the only unavailable source has an active archive, summary.broken is 0.
    const cleanOnlyArchived = buildReport(
      rawResults.filter((result) => result.url === retiredWithArchive || result.url === retiredArchive),
      [],
    );
    assert.deepEqual(cleanOnlyArchived.summary, {
      checked: 2,
      ok: 1,
      blocked: 0,
      archived: 1,
      broken: 0,
      missingArchive: 0,
    });
    assert.match(formatMarkdown(cleanOnlyArchived), /No broken links\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('archive hosts use the longer archiveHostDelayMs independently of hostDelayMs, and default timeout is 30s', async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 30_000);
  assert.equal(DEFAULT_HOST_DELAY_MS, 1_000);
  assert.equal(DEFAULT_ARCHIVE_HOST_DELAY_MS, 3_000);
  assert.equal(hostDelayFor('web.archive.org'), 3_000);
  assert.equal(hostDelayFor('WEB.ARCHIVE.ORG'), 3_000);
  assert.equal(hostDelayFor('archive.ph'), 3_000);
  assert.equal(hostDelayFor('diario.example.org'), 1_000);

  const startsByPath = new Map();
  const server = await startServer((req, res) => {
    startsByPath.set(req.url, performance.now());
    res.writeHead(200).end();
  });
  const port = new URL(server.origin).port;
  const localLookup = (_host, opts, cb) => {
    if (opts && typeof opts === 'object' && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
    else cb(null, '127.0.0.1', 4);
  };

  try {
    const targets = [
      target(`http://web.archive.org:${port}/archive-1`),
      target(`http://web.archive.org:${port}/archive-2`),
      target(`http://diario.example.org:${port}/source-1`),
      target(`http://diario.example.org:${port}/source-2`),
    ];
    const results = await checkLinks(targets, {
      concurrency: 2,
      hostDelayMs: 20,
      archiveHostDelayMs: 120,
      timeoutMs: 2_000,
      allowPrivateTargets: true,
      lookup: localLookup,
    });

    assert.deepEqual(
      results.map((result) => result.status),
      ['ok', 'ok', 'ok', 'ok'],
    );
    const archiveGap = startsByPath.get('/archive-2') - startsByPath.get('/archive-1');
    const sourceGap = startsByPath.get('/source-2') - startsByPath.get('/source-1');
    assert.ok(archiveGap >= 110, `Expected archive host to wait ~120 ms, got ${archiveGap} ms`);
    assert.ok(sourceGap >= 15 && sourceGap < 100, `Expected regular host to wait ~20 ms, got ${sourceGap} ms`);
  } finally {
    await server.close();
  }
});

test('ECONNREFUSED on archive hosts is classified as blocked, while regular hosts, 404s, and DNS errors stay broken', async () => {
  // Reserve an ephemeral port and close it immediately so TCP connections fail with ECONNREFUSED.
  const closedServer = await startServer((_req, res) => res.writeHead(200).end());
  const closedPort = new URL(closedServer.origin).port;
  await closedServer.close();

  const openServer = await startServer((_req, res) => res.writeHead(404).end());
  const openPort = new URL(openServer.origin).port;

  const lookup = (host, opts, cb) => {
    if (host === 'archive.ph') {
      return cb(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }), opts?.all ? [] : '', 4);
    }
    if (opts && typeof opts === 'object' && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
    else cb(null, '127.0.0.1', 4);
  };

  try {
    const archiveRefused = `http://web.archive.org:${closedPort}/web/20260101000000/https://example.org/nota`;
    const regularRefused = `http://diario.example.org:${closedPort}/nota`;
    const archiveNotFound = `http://web.archive.org:${openPort}/web/20260101000000/https://example.org/missing`;
    const archiveDnsFail = `http://archive.ph:${openPort}/missing`;

    const results = await checkLinks([archiveRefused, regularRefused, archiveNotFound, archiveDnsFail].map(target), {
      hostDelayMs: 0,
      archiveHostDelayMs: 0,
      timeoutMs: 2_000,
      allowPrivateTargets: true,
      lookup,
    });

    const byUrl = new Map(results.map((result) => [result.url, result]));
    assert.equal(byUrl.get(archiveRefused).status, 'blocked');
    assert.equal(byUrl.get(archiveRefused).httpStatus, null);
    assert.equal(byUrl.get(archiveRefused).reason, 'network error (ECONNREFUSED)');

    assert.equal(byUrl.get(regularRefused).status, 'broken');
    assert.equal(byUrl.get(regularRefused).reason, 'network error (ECONNREFUSED)');

    assert.equal(byUrl.get(archiveNotFound).status, 'broken');
    assert.equal(byUrl.get(archiveNotFound).httpStatus, 404);
    assert.equal(byUrl.get(archiveNotFound).reason, 'HTTP 404');

    assert.equal(byUrl.get(archiveDnsFail).status, 'broken');
    assert.equal(byUrl.get(archiveDnsFail).reason, 'network error (ENOTFOUND)');
  } finally {
    await openServer.close();
  }
});

test('a timeout on an archive host is blocked and vouches for no source, while other timeouts and archive 404s stay broken', async () => {
  const server = await startServer((req, res) => {
    // Paths under /hang never get an answer: only the timeout of the checker ends them.
    if (req.url.includes('/hang')) return;
    if (req.url === '/moved')
      return res.writeHead(302, { location: `http://diario.example.org:${port}/hang/moved` }).end();
    res.writeHead(404).end();
  });
  const port = new URL(server.origin).port;
  const lookup = (_host, opts, cb) => {
    if (opts && typeof opts === 'object' && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
    else cb(null, '127.0.0.1', 4);
  };

  const slowArchive = `http://web.archive.org:${port}/web/20260101000000/hang`;
  const missingArchive = `http://web.archive.org:${port}/web/20260101000000/missing`;
  const movedToSlowSite = `http://archive.ph:${port}/moved`;
  const slowSource = `http://prensa.example.org:${port}/hang/nota`;
  const missingSource = `http://revista.example.org:${port}/missing`;
  const missingSourceTarget = target(missingSource);
  missingSourceTarget.references[0].archiveUrl = slowArchive;

  try {
    const results = await checkLinks(
      [...[slowArchive, missingArchive, movedToSlowSite, slowSource].map(target), missingSourceTarget],
      { hostDelayMs: 0, archiveHostDelayMs: 0, timeoutMs: 300, allowPrivateTargets: true, lookup },
    );
    const report = buildReport(results, []);
    const outcomes = Object.fromEntries(
      report.results.map(({ url, status, httpStatus, reason }) => [url, { status, httpStatus, reason }]),
    );

    assert.deepEqual(outcomes, {
      [slowArchive]: { status: 'blocked', httpStatus: null, reason: 'timeout after 300 ms' },
      [missingArchive]: { status: 'broken', httpStatus: 404, reason: 'HTTP 404' },
      [movedToSlowSite]: { status: 'broken', httpStatus: 302, reason: 'timeout after 300 ms' },
      [slowSource]: { status: 'broken', httpStatus: null, reason: 'timeout after 300 ms' },
      [missingSource]: { status: 'broken', httpStatus: 404, reason: 'HTTP 404' },
    });
    assert.deepEqual(
      methodsFor(server, new URL(slowArchive).pathname),
      ['HEAD'],
      'Expected no second attempt after a timeout',
    );

    // The workflow opens or closes the tracking issue on summary.broken alone.
    assert.equal(report.summary.broken, 4);
    assert.equal(report.summary.blocked, 1);
    assert.ok(
      !formatMarkdown(report).includes(`<${slowArchive}>`),
      'Expected the slow archive link out of the broken table',
    );
  } finally {
    await server.close();
  }
});
