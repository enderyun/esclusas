/**
 * Text scanner that keeps leaked personal data and links to leaks out of the
 * repository. `scanText` is pure; the validator runs it over the YAML records,
 * the pages, and (later) the published build output.
 */
import { readFileSync } from 'node:fs';
import { findBlockedDomain } from './blocked-domains.ts';
import { normalizeForHygiene } from './normalize.ts';

/** Records are short editorial texts; a larger YAML file is likely to be pasted dump data. */
export const MAX_YAML_BYTES = 64 * 1024;

export type HygieneRule = 'cedula' | 'email' | 'blocked-domain' | 'hex-string' | 'bcrypt-hash' | 'file-size';

export interface HygieneFinding {
  file: string;
  /** 1-based line of the match. */
  line: number;
  rule: HygieneRule;
  /** Matched text after normalization; this is the `literal` an allowlist entry must repeat. */
  match: string;
  message: string;
}

export interface AllowlistEntry {
  path: string;
  literal: string;
  reason: string;
}

interface Hit {
  rule: HygieneRule;
  index: number;
  match: string;
  message: string;
  /** Findings that no allowlist entry may suppress. */
  neverAllowed?: boolean;
}

// Panama cedula: province 1 to 13 (optionally AV or PI), or the PE, E, and N
// series, then book (tomo) and entry (asiento). The format comes from
// third-party references; no official specification was found.
const CEDULA_PREFIX = String.raw`(?:PE|E|N|(?:1[0-3]|[1-9])(?:AV|PI)?)`;
const CEDULA_KEYWORD = String.raw`(?<![\p{L}\p{N}])(?:c[eé]dulas?|c\.?[ ]?i\.?[ ]?p\.?|c[eé]d\.)(?!\p{L})`;

// Hyphenated form anywhere in the text, for example "8-123-4567" or "PE-12-3456".
const CEDULA_STRUCTURAL = new RegExp(
  String.raw`(?<![\p{L}\p{N}_-])${CEDULA_PREFIX}-(\d{1,4})-(\d{1,6})(?![\p{L}\p{N}_-])`,
  'dgiu',
);
// The word "cédula" (or "CIP") directly followed by a number, with at most a
// "No." style label in between: "cédula 81234567", "CIP: 8.123.4567".
const CEDULA_LABELLED = new RegExp(
  String.raw`${CEDULA_KEYWORD}[^\p{L}\d\n]{0,6}(?:(?:n[uú]mero|n[uú]m\.?|nro\.?|n\.?[o°]\.?)[^\p{L}\d\n]{0,3})?(\d[\d .\-]{4,}\d)`,
  'dgiu',
);
// A three-group number written with spaces or dots on the same line as the
// keyword: "cédula del afectado: 8 123 4567".
const CEDULA_SHAPED = new RegExp(
  String.raw`${CEDULA_KEYWORD}[^\d\n]{0,25}?(?<![\p{L}\p{N}])(${CEDULA_PREFIX}[ .\-](\d{1,4})[ .\-](\d{1,6}))(?!\d)`,
  'dgiu',
);
// "1.200.000" or "1 200 000": a count of people, not a cedula.
const THOUSANDS_GROUPED = /^\d{1,3}([ .])\d{3}\1\d{3}$/;
// "250.000" (two groups, never a 3-group cedula) or "1.200.000" (round millions;
// a Panama cedula entry/asiento is never "000"). Keeps "cedula 8.123.456" caught.
const LABELLED_COUNT = /^(?:\d{1,3}[ .]\d{3}|\d{1,3}(?<sep>[ .])\d{3}\k<sep>000)$/;
// "2026-03-15": an ISO date after the word "cédula", not a cedula.
const ISO_DATE_LITERAL = /^\d{4}-\d{2}-\d{2}$/;

const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
const CONSUMER_EMAIL_PROVIDERS = new Set([
  'gmail',
  'googlemail',
  'hotmail',
  'outlook',
  'live',
  'msn',
  'yahoo',
  'ymail',
  'icloud',
  'me',
  'mac',
  'proton',
  'protonmail',
  'pm',
  'aol',
  'gmx',
  'zoho',
  'yandex',
  'tutanota',
  'tuta',
  'fastmail',
]);
const CONSUMER_EMAIL_EXACT_DOMAINS = new Set(['mail.com']);

// Host names with or without a scheme, so "breachforums.st/Thread-1" is caught too.
const HOSTNAME = /(?<![\p{L}\p{N}._-])(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]*/giu;
const PERCENT_TOKEN = /\S*%[0-9a-f]{2}\S*/gi;
// MD5, SHA-1, SHA-256, and longer digests or keys.
const HEX_STRING = /(?<![0-9a-f])[0-9a-f]{32,}(?![0-9a-f])/gi;
const BCRYPT_PREFIX = /\$2[abxy]\$/g;

function findCedulas(text: string): Hit[] {
  const hits: Hit[] = [];
  const add = (index: number, match: string) => {
    const overlaps = hits.some((hit) => index < hit.index + hit.match.length && hit.index < index + match.length);
    if (overlaps) return;
    hits.push({
      rule: 'cedula',
      index,
      match,
      message: `"${match}" looks like a Panama cedula; remove it, write dates in ISO form, or add an allowlist entry`,
    });
  };

  for (const found of text.matchAll(CEDULA_STRUCTURAL)) {
    const [number, tomo = '', asiento = ''] = found;
    if (tomo.length + asiento.length >= 4) add(found.index, number);
  }
  for (const found of text.matchAll(CEDULA_LABELLED)) {
    const number = found[1];
    const start = found.indices?.[1]?.[0];
    if (number === undefined || start === undefined) continue;
    if (ISO_DATE_LITERAL.test(number) || LABELLED_COUNT.test(number)) continue;
    add(start, number);
  }
  for (const found of text.matchAll(CEDULA_SHAPED)) {
    const [, number, tomo = '', asiento = ''] = found;
    const start = found.indices?.[1]?.[0];
    if (number === undefined || start === undefined) continue;
    if (tomo.length + asiento.length >= 4 && !THOUSANDS_GROUPED.test(number)) add(start, number);
  }
  return hits;
}

/** True for addresses such as `name@gmail.com`, `name@mail.gmail.com`, or `name@yahoo.com.mx`. */
function isConsumerEmail(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  if (CONSUMER_EMAIL_EXACT_DOMAINS.has(domain)) return true;
  const labels = domain.split('.');
  const count = labels.length;
  if (count < 2) return false;
  const secondLast = labels[count - 2] ?? '';
  if (CONSUMER_EMAIL_PROVIDERS.has(secondLast)) return true;
  if (
    count >= 3 &&
    (secondLast === 'co' || secondLast === 'com') &&
    CONSUMER_EMAIL_PROVIDERS.has(labels[count - 3] ?? '')
  ) {
    return true;
  }
  return false;
}

function findEmails(text: string): Hit[] {
  return [...text.matchAll(EMAIL)].map((found) => {
    const consumer = isConsumerEmail(found[0]);
    return {
      rule: 'email',
      index: found.index,
      match: found[0],
      neverAllowed: consumer,
      message: consumer
        ? `"${found[0]}" is a consumer email address and can never be allowlisted`
        : `"${found[0]}" is an email address; only allowlisted institutional mailboxes may be published`,
    };
  });
}

function safePercentDecode(input: string): string {
  let current = input;
  for (let pass = 0; pass < 2; pass++) {
    const next = current.replace(/%[0-9a-fA-F]{2}/g, (match) => {
      try {
        return decodeURIComponent(match);
      } catch {
        return match;
      }
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

function findBlockedHosts(text: string): Hit[] {
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const addHostHit = (index: number, host: string, blocked: string) => {
    const key = `${index}:${host.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({
      rule: 'blocked-domain',
      index,
      match: host,
      message: `"${host}" is on the blocked domain list (${blocked})`,
    });
  };
  for (const found of text.matchAll(HOSTNAME)) {
    const blocked = findBlockedDomain(found[0]);
    if (blocked) addHostHit(found.index, found[0], blocked);
  }
  for (const token of text.matchAll(PERCENT_TOKEN)) {
    const decoded = safePercentDecode(token[0]);
    if (decoded === token[0]) continue;
    for (const found of decoded.matchAll(HOSTNAME)) {
      const blocked = findBlockedDomain(found[0]);
      if (blocked) addHostHit(token.index, found[0], blocked);
    }
  }
  return hits;
}

function findDumpTraces(text: string): Hit[] {
  const hexStrings = [...text.matchAll(HEX_STRING)].map((found): Hit => ({
    rule: 'hex-string',
    index: found.index,
    match: found[0],
    message: `"${found[0]}" is a ${found[0].length}-character hex string that looks like a hash or key from a dump`,
  }));
  const bcryptHashes = [...text.matchAll(BCRYPT_PREFIX)].map((found): Hit => ({
    rule: 'bcrypt-hash',
    index: found.index,
    match: found[0],
    message: `"${found[0]}" is a bcrypt hash prefix`,
  }));
  return [...hexStrings, ...bcryptHashes];
}

/**
 * Scans one file and returns its findings in source order. `filePath` is the
 * repository-relative path used in reports and matched against the allowlist.
 */
export function scanText(filePath: string, content: string, allowlist: readonly AllowlistEntry[]): HygieneFinding[] {
  if (filePath.endsWith('.yaml')) {
    const bytes = new TextEncoder().encode(content).length;
    if (bytes > MAX_YAML_BYTES) {
      const message = `YAML file is ${bytes} bytes; the limit is ${MAX_YAML_BYTES}`;
      return [{ file: filePath, line: 1, rule: 'file-size', match: '', message }];
    }
  }

  const text = normalizeForHygiene(content);
  const allowed = new Set(allowlist.filter((entry) => entry.path === filePath).map((entry) => entry.literal));
  const lineAt = (index: number) => text.slice(0, index).split('\n').length;

  return [...findCedulas(text), ...findEmails(text), ...findBlockedHosts(text), ...findDumpTraces(text)]
    .filter((hit) => hit.neverAllowed || !allowed.has(hit.match))
    .sort((a, b) => a.index - b.index)
    .map((hit) => ({
      file: filePath,
      line: lineAt(hit.index),
      rule: hit.rule,
      match: hit.match,
      message: hit.message,
    }));
}

/**
 * Reads an allowlist file with one `path|literal|reason` entry per line. Blank
 * lines and lines starting with "#" are ignored; the reason may contain "|".
 */
export function loadAllowlist(path: string): AllowlistEntry[] {
  const entries: AllowlistEntry[] = [];
  readFileSync(path, 'utf-8')
    .split('\n')
    .forEach((rawLine, index) => {
      const line = rawLine.trim();
      if (line === '' || line.startsWith('#')) return;
      const first = line.indexOf('|');
      const second = line.indexOf('|', first + 1);
      const entry = {
        path: first < 0 ? '' : line.slice(0, first).trim(),
        literal: second < 0 ? '' : line.slice(first + 1, second).trim(),
        reason: second < 0 ? '' : line.slice(second + 1).trim(),
      };
      if (!entry.path || !entry.literal || !entry.reason) {
        throw new Error(`${path}:${index + 1}: expected "path|literal|reason" with three non-empty fields`);
      }
      entries.push(entry);
    });
  return entries;
}
