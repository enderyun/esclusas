/**
 * Post-deploy verification of a served site: the status codes, security
 * headers, CORS policy, and open data formats that public/_headers and the
 * build promise for each public route. `scripts/check-live.ts` runs it
 * against a base URL.
 *
 * This module must not import `astro:content`: Node runs it directly.
 */

/** Origin header of the CORS check: a site that echoes request origins is caught. */
export const STRICT_CORS_ORIGIN = 'https://example.org';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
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
const JSON_SCHEMA_ID = 'esclusas/incidentes@1';
const CSV_START = [0xef, 0xbb, 0xbf, ...new TextEncoder().encode('id,url,')];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const DEFAULT_TIMEOUT_MS = 15_000;

export interface LiveCheckOptions {
  /** The site root, such as https://esclusas.org/. */
  baseUrl: URL;
  /** The Content-Security-Policy that public/_headers declares for every route. */
  expectedCsp: string;
  /** Origin header sent with every request; undefined sends none. */
  origin: string | undefined;
  timeoutMs?: number;
}

export interface CheckResult {
  path: string;
  /** Empty when the check passed. */
  problems: string[];
}

interface RouteCheck {
  path: string;
  status: readonly number[];
  /** Text that the content-type header must include. */
  contentType?: string;
  cors?: 'wildcard' | 'none';
  corp?: 'same-origin' | 'cross-origin';
  speculationRules?: 'present' | 'none';
  securityHeaders: boolean;
  /** Further problems, looked for only when the status is one of `status`. */
  inspect?: (body: Uint8Array, response: Response, url: URL) => string[];
}

const describe = (value: string | null) => (value === null ? 'none' : `"${value}"`);
const decode = (body: Uint8Array) => new TextDecoder().decode(body);

const bodyContains =
  (...needles: string[]) =>
  (body: Uint8Array): string[] => {
    const text = decode(body);
    return needles.some((needle) => text.includes(needle))
      ? []
      : [`body must contain ${needles.map((needle) => `"${needle}"`).join(' or ')}`];
  };

function jsonExportProblems(body: Uint8Array): string[] {
  let data: unknown;
  try {
    data = JSON.parse(decode(body));
  } catch {
    return ['body is not valid JSON'];
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return ['body must be a JSON object'];
  const { esquema, incidentes } = data as Record<string, unknown>;
  const problems: string[] = [];
  if (esquema !== JSON_SCHEMA_ID) {
    problems.push(
      `esquema must be "${JSON_SCHEMA_ID}", got ${esquema === undefined ? 'none' : JSON.stringify(esquema)}`,
    );
  }
  if (!Array.isArray(incidentes)) problems.push('incidentes must be an array');
  return problems;
}

function csvExportProblems(body: Uint8Array): string[] {
  return CSV_START.every((byte, index) => body[index] === byte)
    ? []
    : ['body must start with a UTF-8 byte order mark and "id,url,"'];
}

const redirectsTo =
  (target: string) =>
  (_body: Uint8Array, response: Response, url: URL): string[] => {
    const location = response.headers.get('location');
    const resolved = location !== null && URL.canParse(location, url) ? new URL(location, url) : undefined;
    return resolved?.origin === url.origin &&
      resolved.pathname === target &&
      resolved.search === '' &&
      resolved.hash === ''
      ? []
      : [`location must resolve to ${target} on the same origin, got ${describe(location)}`];
  };

function speculationRulesProblems(body: Uint8Array): string[] {
  let data: unknown;
  try {
    data = JSON.parse(decode(body));
  } catch {
    return ['body is not valid JSON'];
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return ['body must be a JSON object'];
  const { prefetch } = data as Record<string, unknown>;
  return Array.isArray(prefetch) && prefetch.length > 0 ? [] : ['prefetch must be a non-empty array'];
}

function ogImageProblems(body: Uint8Array): string[] {
  if (body.length < 24 || !PNG_SIGNATURE.every((byte, index) => body[index] === byte)) {
    return ['body must be a valid PNG image'];
  }
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width === 1200 && height === 630 ? [] : [`expected 1200x630 PNG dimensions, got ${width}x${height}`];
}

// The order of the checks is the order of the report.
const ROUTES: readonly RouteCheck[] = [
  ...HTML_ROUTES.map((path): RouteCheck => ({
    path,
    status: [200],
    contentType: 'text/html',
    cors: 'none',
    speculationRules: 'present',
    securityHeaders: true,
  })),
  {
    path: '/datos/incidentes.json',
    status: [200],
    contentType: 'application/json',
    cors: 'wildcard',
    speculationRules: 'none',
    securityHeaders: true,
    inspect: jsonExportProblems,
  },
  {
    path: '/datos/incidentes.csv',
    status: [200],
    contentType: 'text/csv',
    cors: 'wildcard',
    speculationRules: 'none',
    securityHeaders: true,
    inspect: csvExportProblems,
  },
  ...['/rss.xml', '/actualizaciones.xml'].map((path): RouteCheck => ({
    path,
    status: [200],
    contentType: 'application/rss+xml',
    cors: 'wildcard',
    speculationRules: 'none',
    securityHeaders: true,
    inspect: bodyContains('<rss'),
  })),
  {
    path: '/speculation-rules.json',
    status: [200],
    contentType: 'application/speculationrules+json',
    cors: 'none',
    speculationRules: 'none',
    securityHeaders: true,
    inspect: speculationRulesProblems,
  },
  {
    path: '/og-image.png',
    status: [200],
    contentType: 'image/png',
    cors: 'none',
    corp: 'cross-origin',
    speculationRules: 'none',
    securityHeaders: true,
    inspect: ogImageProblems,
  },
  {
    path: '/robots.txt',
    status: [200],
    speculationRules: 'none',
    securityHeaders: false,
    inspect: bodyContains('Sitemap:'),
  },
  {
    path: '/sitemap-index.xml',
    status: [200],
    speculationRules: 'none',
    securityHeaders: false,
    inspect: bodyContains('<sitemapindex', '<sitemap>'),
  },
  // Requested without its trailing slash: the static assets handler must redirect.
  { path: '/declaracion', status: [301, 307, 308], securityHeaders: true, inspect: redirectsTo('/declaracion/') },
  {
    path: '/ruta-inexistente-esclusas-check/',
    status: [404],
    cors: 'none',
    securityHeaders: true,
    inspect: bodyContains('noindex'),
  },
];

/**
 * Returns why `value` is not a usable base URL, or undefined when it is: the
 * root of an http or https site, without credentials, query, or fragment.
 */
export function baseUrlProblem(value: string): string | undefined {
  if (!URL.canParse(value)) return `not a URL: ${value}`;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `expected an http or https URL: ${value}`;
  if (url.username !== '' || url.password !== '') return 'the base URL must not contain credentials';
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return `expected the root of the site, such as ${url.origin}: ${value}`;
  }
  return undefined;
}

/**
 * The Origin header of the CORS check. Loopback targets are usually
 * `astro preview`, whose Vite server applies its own CORS policy on top of
 * public/_headers and echoes loopback origins, so they get no Origin header
 * unless `strict` asks for one.
 */
export function corsOriginFor(baseUrl: URL, strict: boolean): string | undefined {
  return strict || !LOOPBACK_HOSTS.has(baseUrl.hostname) ? STRICT_CORS_ORIGIN : undefined;
}

/** The Content-Security-Policy that a public/_headers file declares for every route (`/*`). */
export function cspFromHeadersFile(text: string): string | undefined {
  let route: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      route = line.trim();
      continue;
    }
    const header = /^\s+content-security-policy\s*:(.*)$/i.exec(line);
    if (route === '/*' && header) return header[1]?.trim();
  }
  return undefined;
}

/** Directive name to first source list (matching browser CSP3 precedence) plus any duplicates. */
function parseCsp(policy: string): { directives: Map<string, string>; duplicates: string[] } {
  const directives = new Map<string, string>();
  const duplicates: string[] = [];
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    const key = name.toLowerCase();
    if (directives.has(key)) {
      if (!duplicates.includes(key)) duplicates.push(key);
      continue;
    }
    directives.set(key, sources.join(' '));
  }
  return { directives, duplicates };
}

function cspProblems(served: string, declared: string): string[] {
  const expected = parseCsp(declared).directives;
  const actual = parseCsp(served);
  const sameSources = (a: string, b: string) => a.split(' ').sort().join(' ') === b.split(' ').sort().join(' ');
  const problems: string[] = [];
  for (const [name, sources] of expected) {
    const servedSources = actual.directives.get(name);
    if (servedSources === undefined) {
      problems.push(`content-security-policy: missing directive ${name} ${sources}`.trimEnd());
    } else if (!sameSources(servedSources, sources)) {
      problems.push(`content-security-policy: ${name} is "${servedSources}", expected "${sources}"`);
    }
  }
  for (const name of actual.directives.keys()) {
    if (!expected.has(name)) problems.push(`content-security-policy: unexpected directive ${name}`);
  }
  for (const name of actual.duplicates) {
    problems.push(`content-security-policy: duplicate directive ${name}`);
  }
  return problems;
}

/** Lowercase, trimmed, non-empty parts of a header value. */
const tokensOf = (value: string | null, separator: string) =>
  (value ?? '')
    .split(separator)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

/** The headers that public/_headers sets on every route (`/*`), plus route-scoped CORP. */
function securityHeaderProblems(
  headers: Headers,
  expectedCsp: string,
  expectedCorp: 'same-origin' | 'cross-origin',
): string[] {
  const problems: string[] = [];
  const csp = headers.get('content-security-policy');
  if (csp === null) problems.push('content-security-policy is missing');
  else problems.push(...cspProblems(csp, expectedCsp));

  const exact = [
    ['x-frame-options', 'DENY'],
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'no-referrer'],
    ['cross-origin-opener-policy', 'same-origin'],
    ['cross-origin-resource-policy', expectedCorp],
  ] as const;
  for (const [name, expected] of exact) {
    const value = headers.get(name);
    if (value?.trim().toLowerCase() !== expected.toLowerCase())
      problems.push(`${name} must be "${expected}", got ${describe(value)}`);
  }

  const hsts = tokensOf(headers.get('strict-transport-security'), ';');
  if (!hsts.includes('max-age=31536000')) problems.push('strict-transport-security must include max-age=31536000');
  if (!hsts.includes('includesubdomains')) problems.push('strict-transport-security must include includeSubDomains');
  if (hsts.includes('preload')) problems.push('strict-transport-security must not include preload');

  const permissions = tokensOf(headers.get('permissions-policy'), ',');
  for (const feature of ['camera=()', 'microphone=()', 'geolocation=()']) {
    if (!permissions.includes(feature)) problems.push(`permissions-policy must include ${feature}`);
  }
  if (permissions.some((directive) => directive.startsWith('interest-cohort'))) {
    problems.push('permissions-policy must not include interest-cohort');
  }
  return problems;
}

function corsProblem(headers: Headers, expected: 'wildcard' | 'none'): string | undefined {
  const value = headers.get('access-control-allow-origin');
  if (expected === 'none')
    return value === null ? undefined : `access-control-allow-origin must be absent, got "${value}"`;
  return value === '*' ? undefined : `access-control-allow-origin must be "*", got ${describe(value)}`;
}

function failureOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

async function checkRoute(route: RouteCheck, options: LiveCheckOptions): Promise<CheckResult> {
  const url = new URL(route.path, options.baseUrl);
  let response: Response;
  let body: Uint8Array;
  try {
    // Redirects are part of the contract, so they are never followed.
    response = await fetch(url, {
      redirect: 'manual',
      headers: options.origin === undefined ? {} : { origin: options.origin },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    body = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    return { path: route.path, problems: [`request failed: ${failureOf(error)}`] };
  }

  const problems: string[] = [];
  const statusMatches = route.status.includes(response.status);
  if (!statusMatches) problems.push(`expected status ${route.status.join(' or ')}, got ${response.status}`);
  if (route.contentType) {
    const contentType = response.headers.get('content-type');
    if (!contentType?.toLowerCase().includes(route.contentType)) {
      problems.push(`content-type must include ${route.contentType}, got ${describe(contentType)}`);
    }
  }
  const cors = route.cors && corsProblem(response.headers, route.cors);
  if (cors) problems.push(cors);
  if (route.speculationRules === 'present') {
    const value = response.headers.get('speculation-rules');
    if (value?.trim() !== '"/speculation-rules.json"') {
      problems.push(`speculation-rules must be "\\"/speculation-rules.json\\"", got ${describe(value)}`);
    }
  } else if (route.speculationRules === 'none') {
    const value = response.headers.get('speculation-rules');
    if (value !== null) problems.push(`speculation-rules must be absent, got ${describe(value)}`);
  }
  if (route.securityHeaders) {
    const expectedCorp = route.corp ?? (route.cors === 'wildcard' ? 'cross-origin' : 'same-origin');
    problems.push(...securityHeaderProblems(response.headers, options.expectedCsp, expectedCorp));
  }
  if (route.inspect && statusMatches) problems.push(...route.inspect(body, response, url));
  return { path: route.path, problems };
}

/** Runs every check, one request at a time, in report order. */
export async function runLiveChecks(options: LiveCheckOptions): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const route of ROUTES) results.push(await checkRoute(route, options));
  return results;
}
