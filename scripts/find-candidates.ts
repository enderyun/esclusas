/**
 * News search behind `bun run find:candidates`. Node runs this file directly.
 *
 * Reads the feeds listed in src/lib/candidates.ts and reports the news that
 * may describe an incident missing from the register. It never writes a record.
 *
 *   --days <n>             how far back to look (default: 8)
 *   --known <path>         text file whose links are left out, such as previous reports
 *   --output <path>        write the Markdown report here instead of stdout
 *   --count-output <path>  write the number of candidates here
 *
 * A feed that fails is named in the report. The run fails only when every feed does.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FEEDS, formatCandidates, parseFeed, selectCandidates } from '../src/lib/candidates.ts';

const RECORDS_DIR = join(process.cwd(), 'src', 'content', 'incidentes');
const TIMEOUT_MS = 20_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const DAY_MS = 86_400_000;

function fail(message: string): never {
  console.error(`find:candidates: ${message}`);
  process.exit(1);
}

function readOptions() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        days: { type: 'string', default: '8' },
        known: { type: 'string' },
        output: { type: 'string' },
        'count-output': { type: 'string' },
      },
    }).values;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

const options = readOptions();
const days = Number(options.days);
if (!Number.isInteger(days) || days < 1 || days > 90) fail('--days must be a whole number from 1 to 90');

const records = readdirSync(RECORDS_DIR)
  .filter((file) => file.endsWith('.yaml'))
  .map((file) => readFileSync(join(RECORDS_DIR, file), 'utf-8'));
const previous = options.known && existsSync(options.known) ? readFileSync(options.known, 'utf-8') : '';

const results = await Promise.all(
  FEEDS.map(async (feed) => {
    try {
      const response = await fetch(feed.url, {
        headers: {
          'user-agent': 'esclusas-feed-reader (+https://esclusas.org)',
          accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const xml = await response.text();
      if (xml.length > MAX_FEED_BYTES) throw new Error('the feed is too large');
      const items = parseFeed(xml);
      if (items.length === 0) throw new Error('no items');
      return { feed, items };
    } catch (error) {
      console.error(`find:candidates: ${feed.name}: ${error instanceof Error ? error.message : String(error)}`);
      return { feed, items: [], failed: true };
    }
  }),
);

const failures = results.filter(({ failed }) => failed).map(({ feed }) => feed.name);
if (failures.length === FEEDS.length) fail('no feed could be read');
const candidates = selectCandidates(results, {
  since: new Date(Date.now() - days * DAY_MS),
  known: [...records, previous].join('\n'),
});
const report = formatCandidates(candidates, failures);
if (options.output === undefined) process.stdout.write(report);
else writeFileSync(options.output, report);
if (options['count-output'] !== undefined) writeFileSync(options['count-output'], `${candidates.length}\n`);
console.error(
  `find:candidates: ${candidates.length} candidates from ${FEEDS.length - failures.length} of ${FEEDS.length} feeds`,
);
