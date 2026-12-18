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
 * - 403 and 429 are "blocked": reported for information, never counted as
 *   broken, never retried, and never worked around.
 *
 * This module must not import `astro:content`: Node runs it directly.
 */
import { readFileSync } from 'node:fs';
import { incidenteSchema } from './schemas.ts';
import { listRecordFiles, parseRecord } from './yaml-loader.ts';

export const USER_AGENT = 'EsclusasLinkChecker/1.0 (+https://esclusas.org/criterios/)';
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_OPTIONS: Required<CheckOptions> = { concurrency: 3, timeoutMs: 15_000, hostDelayMs: 1_000 };

export type LinkKind = 'source' | 'archive';
export type LinkStatus = 'ok' | 'blocked' | 'broken';

export interface LinkReference {
  incidentId: string;
  /** Title of the source that holds the link. */
  title: string;
  kind: LinkKind;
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
  summary: { checked: number; ok: number; blocked: number; broken: number; missingArchive: number };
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
  const cite = (url: string, reference: LinkReference) => references.set(url, [...(references.get(url) ?? []), reference]);

  for (const file of files) {
    const parsed = parseRecord(readFileSync(file, 'utf-8'));
    if (!parsed.data) {
      problems.push(...parsed.errors.map((error) => `${file}:${error.line}: ${error.message}`));
      continue;
    }
    const record = incidenteSchema.safeParse(parsed.data);
    if (!record.success) {
      problems.push(...record.error.issues.map((issue) => `${file}: ${issue.path.map(String).join('.')}: ${issue.message}`));
      continue;
    }
    const { id, fuentes } = record.data;
    for (const fuente of fuentes) {
      cite(fuente.url, { incidentId: id, title: fuente.titulo, kind: 'source' });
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

type HostQueue = <T>(host: string, task: () => Promise<T>) => Promise<T>;

/**
 * Runs the tasks of each host one at a time, with `delayMs` between the end of
 * one task and the start of the next. A host is a name and a port. The delay
 * runs only when a next task waits, so no timer outlives the last request.
 */
function createHostQueue(delayMs: number): HostQueue {
  // Per host: settles with the time its last queued task ended.
  const freeAt = new Map<string, Promise<number>>();
  return (host, task) => {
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

async function request(url: URL, method: 'HEAD' | 'GET', timeoutMs: number): Promise<Response> {
  const response = await fetch(url, {
    method,
    redirect: 'manual',
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Only the status line and the headers matter: drop the body at once.
  await response.body?.cancel();
  return response;
}

/** The next URL of a redirect, or undefined when the Location header is missing, invalid, or not http(s). */
function redirectTarget(location: string | null, base: URL): URL | undefined {
  if (location === null || !URL.canParse(location, base)) return undefined;
  const next = new URL(location, base);
  if (next.protocol !== 'http:' && next.protocol !== 'https:') return undefined;
  next.hash = '';
  return next;
}

function failureReason(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === 'TimeoutError') return `timeout after ${timeoutMs} ms`;
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && cause.code !== ''
      ? cause.code
      : undefined;
  const detail = code ?? (cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error));
  return `network error (${detail})`;
}

type Outcome = Omit<LinkResult, keyof LinkTarget>;

async function checkLink(url: string, timeoutMs: number, onHost: HostQueue): Promise<Outcome> {
  let current = new URL(url);
  let method: 'HEAD' | 'GET' = 'HEAD';
  let httpStatus: number | null = null;
  let redirects = 0;
  const visited = new Set([current.href]);
  const outcome = (status: LinkStatus, reason: string): Outcome => ({ status, httpStatus, method, redirects, reason });

  for (;;) {
    const target = current;
    let response: Response;
    try {
      response = await onHost(target.host, () => request(target, method, timeoutMs));
    } catch (error) {
      return outcome('broken', failureReason(error, timeoutMs));
    }
    httpStatus = response.status;

    if (method === 'HEAD' && (response.status === 405 || response.status === 501)) {
      method = 'GET';
      continue;
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const next = redirectTarget(response.headers.get('location'), target);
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
  const { concurrency, timeoutMs, hostDelayMs } = { ...DEFAULT_OPTIONS, ...options };
  const onHost = createHostQueue(hostDelayMs);
  const results: LinkResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next;
      next += 1;
      const target = targets[index] as LinkTarget;
      results[index] = { ...target, ...(await checkLink(target.url, timeoutMs, onHost)) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return results;
}

export function buildReport(results: LinkResult[], missingArchive: MissingArchive[]): LinkReport {
  const count = (status: LinkStatus) => results.filter((result) => result.status === status).length;
  return {
    summary: {
      checked: results.length,
      ok: count('ok'),
      blocked: count('blocked'),
      broken: count('broken'),
      missingArchive: missingArchive.length,
    },
    results,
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
    `${counted(summary.checked, 'unique link', 'unique links')} checked: ${summary.ok} ok, ${summary.blocked} blocked, ${summary.broken} broken.`,
    `${counted(summary.missingArchive, 'source has', 'sources have')} no url_archivo snapshot.`,
  ];
  const sections = [
    ['broken', 'Broken:'],
    ['blocked', 'Blocked (403 or 429, informational only):'],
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
  const lines = [
    '## Link check',
    '',
    '| Checked | OK | Blocked | Broken | Missing archive |',
    '| -: | -: | -: | -: | -: |',
    `| ${summary.checked} | ${summary.ok} | ${summary.blocked} | ${summary.broken} | ${summary.missingArchive} |`,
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
    '### Blocked links',
    '',
    `${counted(summary.blocked, 'link answered', 'links answered')} 403 or 429. Blocked links are informational and do not count as broken: the checker does not retry them or work around access controls.`,
    '',
    '### Sources without an archive',
    '',
    `${counted(summary.missingArchive, 'source has', 'sources have')} no url_archivo snapshot.`,
  );
  return `${lines.join('\n')}\n`;
}
