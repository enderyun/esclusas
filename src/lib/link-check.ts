/**
 * Weekly check of the source and archive links of the incident records:
 * collects every URL once, requests each one politely, classifies the answer,
 * and renders the report for a terminal, a JSON file, or a GitHub issue.
 *
 * The checker identifies itself and respects every refusal:
 * - Every request carries USER_AGENT, which names the checker and its policy.
 * - HEAD comes first. GET follows only when HEAD answers 405 or 501, and its
 *   body is dropped as soon as the headers arrive.
 * - At most three requests run at once and at most one per host, and a host
 *   waits a short delay between two requests.
 * - 403, 429, and, on archive hosts only, TCP ECONNREFUSED and timeouts are
 *   "blocked": reported for information, never counted as broken, never retried,
 *   and never worked around. Archive hosts slow down automated visits, so a
 *   timeout there does not mean that the snapshot is gone.
 * - An unavailable source URL whose citing records all have an active ("ok")
 *   url_archivo snapshot is classified as "archived": reported for information,
 *   never counted as broken. Broken archive links always stay broken.
 *
 * This module must not import `astro:content`: Node runs it directly.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions, type LookupOneOptions } from 'node:dns';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { ARCHIVE_HOSTS, FORBIDDEN_URL_CHARS, incidenteSchema, publicUrlProblem } from './schemas.ts';
import { listRecordFiles, parseRecord } from './yaml-loader.ts';

export const USER_AGENT = 'EsclusasLinkChecker/1.0 (+https://esclusas.org/criterios/)';
export const MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_HOST_DELAY_MS = 1_000;
export const DEFAULT_ARCHIVE_HOST_DELAY_MS = 3_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NON_PUBLIC_IP_CODE = 'ERR_NON_PUBLIC_IP';
const ARCHIVE_HOST_SET = new Set(ARCHIVE_HOSTS);
const DEFAULT_OPTIONS = {
  concurrency: 3,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  hostDelayMs: DEFAULT_HOST_DELAY_MS,
  archiveHostDelayMs: DEFAULT_ARCHIVE_HOST_DELAY_MS,
  allowPrivateTargets: false,
};

// RFC 6890 / IANA special-purpose IPv4 and IPv6 ranges that must never be contacted by the link checker.
const NON_PUBLIC_IPS = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  NON_PUBLIC_IPS.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  NON_PUBLIC_IPS.addSubnet(address, prefix, 'ipv6');
}

/** Returns true when `address` is loopback, link-local, private, reserved, zone-scoped, or not a valid IP. */
export function isNonPublicIp(address: string): boolean {
  if (address.includes('%')) return true;
  const family = isIP(address);
  if (family === 4) return NON_PUBLIC_IPS.check(address, 'ipv4');
  if (family === 6) return NON_PUBLIC_IPS.check(address, 'ipv6');
  return true;
}

export type LookupFn = (
  hostname: string,
  options: LookupOneOptions | LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) => void;

export type LinkKind = 'source' | 'archive';
export type LinkStatus = 'ok' | 'blocked' | 'archived' | 'broken';

export interface LinkReference {
  incidentId: string;
  /** Title of the source that holds the link. */
  title: string;
  kind: LinkKind;
  /** Paired url_archivo snapshot when `kind === 'source'` and the record defines one. */
  archiveUrl?: string;
}

export interface LinkTarget {
  url: string;
  /** Every record that cites the URL, in record order. */
  references: LinkReference[];
}

export interface MissingArchive {
  incidentId: string;
  title: string;
  url: string;
}

export interface LinkResult extends LinkTarget {
  status: LinkStatus;
  /** Status of the last response, or null when no response arrived. */
  httpStatus: number | null;
  /** Method of the last request. */
  method: 'HEAD' | 'GET';
  /** Redirects followed. */
  redirects: number;
  reason: string;
}

export interface LinkReport {
  summary: {
    checked: number;
    ok: number;
    blocked: number;
    archived: number;
    broken: number;
    missingArchive: number;
  };
  results: LinkResult[];
  missingArchive: MissingArchive[];
}

export interface CheckOptions {
  /** Requests in flight at once, across hosts. */
  concurrency?: number;
  /** Limit for the status line and headers of one request. */
  timeoutMs?: number;
  /** Pause between two requests to the same host. */
  hostDelayMs?: number;
  /** Pause between two requests to the same archive host (such as web.archive.org). */
  archiveHostDelayMs?: number;
  /** Allow loopback, private, and explicit-port targets (local tests only). */
  allowPrivateTargets?: boolean;
  /** Custom DNS lookup function (tests only). */
  lookup?: LookupFn;
}

/** Returns the inter-request pause for `hostname` (longer for archive hosts). */
export function hostDelayFor(
  hostname: string,
  hostDelayMs: number = DEFAULT_HOST_DELAY_MS,
  archiveHostDelayMs: number = DEFAULT_ARCHIVE_HOST_DELAY_MS,
): number {
  return ARCHIVE_HOST_SET.has(hostname.toLowerCase()) ? archiveHostDelayMs : hostDelayMs;
}

/**
 * Reads the incident records in `dir` and returns every source and archive
 * URL once, sorted, with every record that cites it, plus the sources without
 * url_archivo. A record that fails its schema stops the run, because its links
 * would otherwise go unchecked.
 */
export async function collectLinks(dir: string): Promise<{ targets: LinkTarget[]; missingArchive: MissingArchive[] }> {
  const { files, strays } = await listRecordFiles(dir);
  const problems = strays.map((stray) => `${stray}: only flat *.yaml records are allowed`);
  const references = new Map<string, LinkReference[]>();
  const missingArchive: MissingArchive[] = [];
  const cite = (url: string, reference: LinkReference) =>
    references.set(url, [...(references.get(url) ?? []), reference]);

  for (const file of files) {
    const parsed = parseRecord(readFileSync(file, 'utf-8'));
    if (!parsed.data) {
      problems.push(...parsed.errors.map((error) => `${file}:${error.line}: ${error.message}`));
      continue;
    }
    const record = incidenteSchema.safeParse(parsed.data);
    if (!record.success) {
      problems.push(
        ...record.error.issues.map((issue) => `${file}: ${issue.path.map(String).join('.')}: ${issue.message}`),
      );
      continue;
    }
    const { id, fuentes } = record.data;
    for (const fuente of fuentes) {
      cite(fuente.url, {
        incidentId: id,
        title: fuente.titulo,
        kind: 'source',
        ...(fuente.url_archivo ? { archiveUrl: fuente.url_archivo } : {}),
      });
      if (fuente.url_archivo) cite(fuente.url_archivo, { incidentId: id, title: fuente.titulo, kind: 'archive' });
      else missingArchive.push({ incidentId: id, title: fuente.titulo, url: fuente.url });
    }
  }

  if (problems.length > 0) throw new Error(`cannot read the incident records:\n${problems.join('\n')}`);
  const targets = [...references]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([url, cited]) => ({ url, references: cited }));
  return { targets, missingArchive };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type HostQueue = <T>(host: string, delayMs: number, task: () => Promise<T>) => Promise<T>;

/**
 * Runs the tasks of each host one at a time, with `delayMs` between the end of
 * one task and the start of the next. A host is a name and a port. The delay
 * runs only when a next task waits, so no timer outlives the last request.
 */
function createHostQueue(): HostQueue {
  // Per host: settles with the time its last queued task ended.
  const freeAt = new Map<string, Promise<number>>();
  return (host, delayMs, task) => {
    const previous = freeAt.get(host);
    const run = (async () => {
      if (previous) {
        const wait = (await previous) + delayMs - performance.now();
        if (wait > 0) await sleep(wait);
      }
      return task();
    })();
    const ended = () => performance.now();
    freeAt.set(host, run.then(ended, ended));
    return run;
  };
}

const defaultLookup: LookupFn = (hostname, options, callback) => {
  if (options.all) {
    dnsLookup(hostname, options, (error, addresses) => callback(error, addresses));
  } else {
    dnsLookup(hostname, options, (error, address, family) => callback(error, address, family));
  }
};

function nonPublicIpError(): NodeJS.ErrnoException {
  return Object.assign(new Error('non-public resolved address'), { code: NON_PUBLIC_IP_CODE });
}

/** Wraps `baseLookup` so every resolved address is checked against `isNonPublicIp` before connecting. */
function createSafeLookup(baseLookup: LookupFn): LookupFn {
  return (hostname, options, callback) => {
    const wantAll = Boolean(options && typeof options === 'object' && options.all);
    const query: LookupAllOptions = {
      ...(options && typeof options === 'object' ? options : {}),
      all: true,
    };
    baseLookup(hostname, query, (error, result, family) => {
      if (error) {
        callback(error, wantAll ? [] : '', 4);
        return;
      }
      const entries: LookupAddress[] = Array.isArray(result)
        ? result
        : result
          ? [{ address: result, family: family ?? (isIP(result) || 4) }]
          : [];
      if (entries.length === 0 || entries.some((entry) => isNonPublicIp(entry.address))) {
        callback(nonPublicIpError(), wantAll ? [] : '', 4);
        return;
      }
      if (wantAll) {
        callback(null, entries);
      } else {
        const first = entries[0] as LookupAddress;
        callback(null, first.address, first.family);
      }
    });
  };
}

interface HttpAnswer {
  status: number;
  location: string | null;
}

interface RequestOptions {
  allowPrivateTargets: boolean;
  lookup: LookupFn;
}

function request(url: URL, method: 'HEAD' | 'GET', timeoutMs: number, options: RequestOptions): Promise<HttpAnswer> {
  if (!options.allowPrivateTargets) {
    const bareHost =
      url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
    if (isIP(bareHost) !== 0 && isNonPublicIp(bareHost)) {
      return Promise.reject(nonPublicIpError());
    }
  }
  const transport = url.protocol === 'https:' ? https : http;
  const lookup = options.allowPrivateTargets ? options.lookup : createSafeLookup(options.lookup);
  return new Promise<HttpAnswer>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const req = transport.request(
      url,
      {
        method,
        headers: { 'user-agent': USER_AGENT },
        lookup,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : null;
        res.on('error', () => {});
        finish(() => resolve({ status, location }));
        // Only the status line and the headers matter: drop the body at once.
        res.destroy();
      },
    );
    req.on('error', (error) => finish(() => reject(error)));
    req.end();
  });
}

function isAcceptableTargetUrl(url: URL, allowPrivateTargets: boolean): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (allowPrivateTargets) return true;
  return publicUrlProblem(url.href, ['http:', 'https:']) === undefined;
}

/** The next URL of a redirect, or undefined when the Location header is missing, invalid, or disallowed. */
function redirectTarget(location: string | null, base: URL, allowPrivateTargets: boolean): URL | undefined {
  if (location === null || location.trim() === '') return undefined;
  if (!allowPrivateTargets && FORBIDDEN_URL_CHARS.test(location)) return undefined;
  if (!URL.canParse(location, base)) return undefined;
  const next = new URL(location, base);
  next.hash = '';
  if (!isAcceptableTargetUrl(next, allowPrivateTargets)) return undefined;
  return next;
}

function errorCodeOf(error: unknown): string | undefined {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code !== ''
  ) {
    return error.code;
  }
  if (error instanceof AggregateError) {
    for (const inner of error.errors) {
      const innerCode = errorCodeOf(inner);
      if (innerCode) return innerCode;
    }
  }
  const cause = error instanceof Error ? error.cause : undefined;
  if (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    cause.code !== ''
  ) {
    return cause.code;
  }
  return undefined;
}

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || (error.cause instanceof Error && error.cause.name === 'TimeoutError'))
  );
}

function failureReason(error: unknown, timeoutMs: number): string {
  if (isTimeout(error)) return `timeout after ${timeoutMs} ms`;
  const code = errorCodeOf(error);
  if (code === NON_PUBLIC_IP_CODE) return 'non-public resolved address';
  const cause = error instanceof Error ? error.cause : undefined;
  const detail =
    code ?? (cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error));
  return `network error (${detail})`;
}

type Outcome = Omit<LinkResult, keyof LinkTarget>;

async function checkLink(
  url: string,
  timeoutMs: number,
  hostDelayMs: number,
  archiveHostDelayMs: number,
  onHost: HostQueue,
  options: RequestOptions,
): Promise<Outcome> {
  let method: 'HEAD' | 'GET' = 'HEAD';
  let httpStatus: number | null = null;
  let redirects = 0;
  const outcome = (status: LinkStatus, reason: string): Outcome => ({ status, httpStatus, method, redirects, reason });

  if ((!options.allowPrivateTargets && FORBIDDEN_URL_CHARS.test(url)) || !URL.canParse(url)) {
    return outcome('broken', 'invalid target URL');
  }
  let current = new URL(url);
  current.hash = '';
  if (!isAcceptableTargetUrl(current, options.allowPrivateTargets)) return outcome('broken', 'invalid target URL');
  const visited = new Set([current.href]);

  for (;;) {
    const target = current;
    const delayMs = hostDelayFor(target.hostname, hostDelayMs, archiveHostDelayMs);
    let response: HttpAnswer;
    try {
      response = await onHost(target.host, delayMs, () => request(target, method, timeoutMs, options));
    } catch (error) {
      const reason = failureReason(error, timeoutMs);
      const refused = isTimeout(error) || errorCodeOf(error) === 'ECONNREFUSED';
      if (refused && ARCHIVE_HOST_SET.has(target.hostname.toLowerCase())) return outcome('blocked', reason);
      return outcome('broken', reason);
    }
    httpStatus = response.status;

    if (method === 'HEAD' && (response.status === 405 || response.status === 501)) {
      method = 'GET';
      continue;
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const next = redirectTarget(response.location, target, options.allowPrivateTargets);
      if (!next) return outcome('broken', 'invalid redirect target');
      if (visited.has(next.href)) return outcome('broken', 'redirect loop');
      if (redirects === MAX_REDIRECTS) return outcome('broken', `more than ${MAX_REDIRECTS} redirects`);
      visited.add(next.href);
      current = next;
      redirects += 1;
      continue;
    }

    const reason = `HTTP ${response.status}`;
    if (response.status >= 200 && response.status <= 299) return outcome('ok', reason);
    if (response.status === 403 || response.status === 429) return outcome('blocked', reason);
    return outcome('broken', reason);
  }
}

/** Checks every target and returns one result per target, in the same order. */
export async function checkLinks(targets: readonly LinkTarget[], options: CheckOptions = {}): Promise<LinkResult[]> {
  const { concurrency, timeoutMs, hostDelayMs, allowPrivateTargets } = { ...DEFAULT_OPTIONS, ...options };
  const archiveHostDelayMs = options.archiveHostDelayMs ?? Math.max(hostDelayMs, DEFAULT_ARCHIVE_HOST_DELAY_MS);
  const requestOptions: RequestOptions = { allowPrivateTargets, lookup: options.lookup ?? defaultLookup };
  const onHost = createHostQueue();
  const results: LinkResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next;
      next += 1;
      const target = targets[index] as LinkTarget;
      results[index] = {
        ...target,
        ...(await checkLink(target.url, timeoutMs, hostDelayMs, archiveHostDelayMs, onHost, requestOptions)),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return results;
}

function isBackedByActiveArchive(result: LinkResult, statusByUrl: ReadonlyMap<string, LinkStatus>): boolean {
  return (
    result.status === 'broken' &&
    result.references.length > 0 &&
    result.references.every(
      (reference) =>
        reference.kind === 'source' &&
        reference.archiveUrl !== undefined &&
        statusByUrl.get(reference.archiveUrl) === 'ok',
    )
  );
}

export function buildReport(results: LinkResult[], missingArchive: MissingArchive[]): LinkReport {
  const statusByUrl = new Map<string, LinkStatus>(results.map((result) => [result.url, result.status]));
  const classified = results.map((result) =>
    isBackedByActiveArchive(result, statusByUrl) ? { ...result, status: 'archived' as const } : result,
  );
  const count = (status: LinkStatus) => classified.filter((result) => result.status === status).length;
  return {
    summary: {
      checked: classified.length,
      ok: count('ok'),
      blocked: count('blocked'),
      archived: count('archived'),
      broken: count('broken'),
      missingArchive: missingArchive.length,
    },
    results: classified,
    missingArchive,
  };
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const unique = (values: string[]) => [...new Set(values)];
const citedBy = (result: LinkResult) =>
  result.references.map((reference) => `${reference.incidentId} ${reference.kind}`).join(', ');
/** Text for one Markdown table cell: a pipe would end the cell, a line break the row. */
const cell = (text: string) => text.replaceAll('|', '\\|').replace(/\s*\n\s*/g, ' ');

export function formatJson(report: LinkReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function formatText(report: LinkReport): string {
  const { summary } = report;
  const lines = [
    `${counted(summary.checked, 'unique link', 'unique links')} checked: ${summary.ok} ok, ${summary.blocked} blocked, ${summary.archived} archived, ${summary.broken} broken.`,
    `${counted(summary.missingArchive, 'source has', 'sources have')} no url_archivo snapshot.`,
  ];
  const sections = [
    ['broken', 'Broken:'],
    ['archived', 'Archived (source unavailable, active url_archivo; informational only):'],
    ['blocked', 'Blocked (403, 429, or archive host ECONNREFUSED or timeout; informational only):'],
  ] as const;
  for (const [status, heading] of sections) {
    const listed = report.results.filter((result) => result.status === status);
    if (listed.length === 0) continue;
    lines.push('', heading);
    for (const result of listed) lines.push(`  ${result.reason}  ${result.url}  (${citedBy(result)})`);
  }
  return `${lines.join('\n')}\n`;
}

/** The body of the tracking issue on GitHub. */
export function formatMarkdown(report: LinkReport): string {
  const { summary } = report;
  const broken = report.results.filter((result) => result.status === 'broken');
  const archived = report.results.filter((result) => result.status === 'archived');
  const lines = [
    '## Link check',
    '',
    '| Checked | OK | Blocked | Archived | Broken | Missing archive |',
    '| -: | -: | -: | -: | -: | -: |',
    `| ${summary.checked} | ${summary.ok} | ${summary.blocked} | ${summary.archived} | ${summary.broken} | ${summary.missingArchive} |`,
    '',
    '### Broken links',
    '',
  ];
  if (broken.length === 0) {
    lines.push('No broken links.');
  } else {
    lines.push('| Incident | Kind | URL | Reason |', '| - | - | - | - |');
    for (const result of broken) {
      const incidents = unique(result.references.map((reference) => `\`${reference.incidentId}\``)).join(', ');
      const kinds = unique(result.references.map((reference) => reference.kind)).join(', ');
      lines.push(`| ${incidents} | ${kinds} | <${cell(result.url)}> | ${cell(result.reason)} |`);
    }
  }
  lines.push(
    '',
    '### Archived sources',
    '',
    `${counted(summary.archived, 'unavailable source has', 'unavailable sources have')} an active url_archivo snapshot. Archived sources are informational and do not count as broken.`,
  );
  if (archived.length > 0) {
    lines.push('', '| Incident | URL | Reason |', '| - | - | - |');
    for (const result of archived) {
      const incidents = unique(result.references.map((reference) => `\`${reference.incidentId}\``)).join(', ');
      lines.push(`| ${incidents} | <${cell(result.url)}> | ${cell(result.reason)} |`);
    }
  }
  lines.push(
    '',
    '### Blocked links',
    '',
    `${counted(summary.blocked, 'link answered', 'links answered')} 403 or 429 (or refused connections or timed out on an archive host). Blocked links are informational and do not count as broken: the checker does not retry them or work around access controls.`,
    '',
    '### Sources without an archive',
    '',
    `${counted(summary.missingArchive, 'source has', 'sources have')} no url_archivo snapshot.`,
  );
  return `${lines.join('\n')}\n`;
}
