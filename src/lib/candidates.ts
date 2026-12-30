/**
 * Finds news that may describe an incident missing from the register. It only
 * proposes links for a person to review: nothing here writes a record.
 *
 * Feeds are untrusted text. They are read with patterns, never rendered, and
 * every value is escaped before it goes into a GitHub issue.
 */
import { findBlockedDomain } from './blocked-domains.ts';
import { normalizeText } from './normalize.ts';
import { publicUrlProblem } from './schemas.ts';

export interface Feed {
  name: string;
  url: string;
  /** True when the feed also covers other countries: its items must mention Panama. */
  international?: boolean;
}

/** Outlets and institutions that the register already cites and that publish a feed. */
export const FEEDS: readonly Feed[] = [
  { name: 'La Estrella de Panamá', url: 'https://www.laestrella.com.pa/rss/panama' },
  { name: 'TVN', url: 'https://www.tvn-2.com/rss/' },
  { name: 'Telemetro', url: 'https://www.telemetro.com/rss/pages/home.xml' },
  { name: 'Panamá América', url: 'https://www.panamaamerica.com.pa/rss.xml' },
  { name: 'Crítica', url: 'https://www.critica.com.pa/rss.xml' },
  { name: 'Newsroom Panama', url: 'https://newsroompanama.com/feed/' },
  { name: 'Nexo', url: 'https://nexo.la/feed/', international: true },
  { name: 'Infobae Panamá', url: 'https://www.infobae.com/arc/outboundfeeds/rss/category/panama/' },
  { name: 'AIG', url: 'https://aig.gob.pa/feed/' },
  { name: 'ANTAI', url: 'https://www.antai.gob.pa/feed/' },
  { name: 'Ministerio Público', url: 'https://ministeriopublico.gob.pa/feed/' },
];

export interface FeedItem {
  title: string;
  link: string;
  /** Plain text of the description. */
  summary: string;
  published: Date;
}

export interface Candidate {
  title: string;
  link: string;
  source: string;
  published: Date;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (match, decimal, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? match;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

function fieldOf(item: string, tag: string): string {
  const raw = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(item)?.[1] ?? '';
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return (cdata?.[1] ?? decodeEntities(raw)).trim();
}

const plainText = (html: string) =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

/** Items of an RSS 2.0 feed. An item without a title, a public link, or a valid date is left out. */
export function parseFeed(xml: string): FeedItem[] {
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].flatMap(([, item = '']) => {
    const title = plainText(fieldOf(item, 'title'));
    const link = fieldOf(item, 'link');
    const published = new Date(fieldOf(item, 'pubDate'));
    if (!title || Number.isNaN(published.getTime()) || publicUrlProblem(link, ['http:', 'https:'])) return [];
    return [{ title, link, summary: plainText(fieldOf(item, 'description')), published }];
  });
}

// Words that name an attack on their own, on text without accents.
const ATTACK =
  /\b(?:hacke\w*|jaque\w*|ciberataque\w*|ciberincidente\w*|ransomware|ciberdelincuen\w*|ciberpirata\w*|dark web|malware|(?:ataque|incidente|intrusion)\w* (?:informatic|cibernetic|de ciberseguridad|de seguridad informatica)\w*|(?:cyber ?attack|data breach|hacked|data leak)\w*)\b/;
// "Filtración" alone may be a water leak: it needs data nearby.
const LEAK =
  /\b(?:filtra\w*|vulnera\w*|expuest\w*|expone\w*|robo|venta|brecha\w*|acceso no autorizado)\b.{0,60}\b(?:datos|bases? de datos|cedulas|contrasenas|credenciales|informacion personal)\b|\b(?:datos|bases? de datos|cedulas|contrasenas|credenciales|informacion personal)\b.{0,60}\b(?:filtra\w*|vulnera\w*|expuest\w*|roba\w*|hacke\w*)\b/;

/** Sections of the outlets for news of other countries. */
const FOREIGN_SECTION = /^\/(?:mundo|internacional(?:es)?|el-mundo)\//;

export function isCandidate(item: Pick<FeedItem, 'title' | 'summary'>, international = false): boolean {
  const text = normalizeText(`${item.title}. ${item.summary}`);
  return (ATTACK.test(text) || LEAK.test(text)) && (!international || /\bpanam/.test(text));
}

/** One address per article: without query, fragment, or final slash. */
export function articleKey(link: string): string {
  if (!URL.canParse(link)) return link;
  const { hostname, pathname } = new URL(link);
  return `${hostname.replace(/^www\./, '')}${pathname.replace(/\/$/, '')}`;
}

export interface SelectOptions {
  /** Only items published from this date on. */
  since: Date;
  /** Text with the addresses already known: the records and the previous reports. */
  known: string;
}

const LINKS = /https?:\/\/[^\s<>()"'\]]+/g;

/** Candidates that no known text mentions, newest first, each article once. */
export function selectCandidates(
  batches: readonly { feed: Feed; items: readonly FeedItem[] }[],
  { since, known }: SelectOptions,
): Candidate[] {
  const seen = new Set([...known.matchAll(LINKS)].map(([link]) => articleKey(link)));
  const found: Candidate[] = [];
  for (const { feed, items } of batches) {
    for (const item of items) {
      const key = articleKey(item.link);
      if (item.published < since || seen.has(key) || !isCandidate(item, feed.international)) continue;
      const { hostname, pathname } = new URL(item.link);
      if (findBlockedDomain(hostname) || FOREIGN_SECTION.test(pathname)) continue;
      seen.add(key);
      found.push({ title: item.title, link: item.link, source: feed.name, published: item.published });
    }
  }
  return found.toSorted((a, b) => b.published.getTime() - a.published.getTime());
}

/** Text that Markdown shows as it is: no markup, no link, and no notification to a GitHub user. */
const escapeMarkdown = (text: string) =>
  text
    .slice(0, 200)
    .replace(/[\\`*_{}[\]()#+!|<>~-]/g, '\\$&')
    .replaceAll('@', '@\u200B')
    .replace(/(https?):/gi, '$1\u200B:');

/** Body of the issue, or of the comment, that asks a person to review the candidates. */
export function formatCandidates(candidates: readonly Candidate[], failures: readonly string[]): string {
  const lines = [
    `${candidates.length} noticia(s) por revisar. Son coincidencias automáticas de palabras clave: ninguna es un incidente verificado.`,
    '',
    ...candidates.map(
      ({ title, link, source, published }) =>
        `- [ ] ${published.toISOString().slice(0, 10)}, ${escapeMarkdown(source)}: ${escapeMarkdown(title)} <${link}>`,
    ),
    '',
    'Antes de crear una ficha, aplique los criterios de publicación y contraste el hecho con las fuentes: https://esclusas.org/criterios/',
  ];
  if (failures.length > 0) lines.push('', `Canales sin respuesta: ${failures.map(escapeMarkdown).join(', ')}.`);
  return `${lines.join('\n')}\n`;
}
