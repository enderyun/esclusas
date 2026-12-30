/**
 * Weekly link check behind `bun run check:links`. Node runs this file directly
 * (TypeScript type stripping).
 *
 * It checks every source and archive URL of the records in
 * src/content/incidentes, under the current working directory; see
 * src/lib/link-check.ts for the politeness rules and the classification.
 *
 *   --format text|json|markdown  report format (default: text)
 *   --output <path>              write the report to this file instead of stdout
 *   --json-summary <path>        also write the JSON report to this file
 *   --fail-on-broken             exit 1 when a link is broken
 *
 * Broken links alone do not fail the run unless --fail-on-broken is given.
 * Progress and the summary go to stderr, so stdout carries only the report.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  buildReport,
  checkLinks,
  collectLinks,
  formatJson,
  formatMarkdown,
  formatText,
  type LinkReport,
} from '../src/lib/link-check.ts';

const RECORDS_DIR = join(process.cwd(), 'src', 'content', 'incidentes');
const FORMATS = new Map<string, (report: LinkReport) => string>([
  ['text', formatText],
  ['json', formatJson],
  ['markdown', formatMarkdown],
]);

function fail(message: string): never {
  console.error(`check:links: ${message}`);
  process.exit(1);
}

// A mistyped flag must not turn into a run that checks something else.
function readOptions() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        format: { type: 'string', default: 'text' },
        output: { type: 'string' },
        'json-summary': { type: 'string' },
        'fail-on-broken': { type: 'boolean', default: false },
      },
    }).values;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

const options = readOptions();
const render = FORMATS.get(options.format);
if (!render) fail(`unknown format "${options.format}": expected text, json, or markdown`);

try {
  const { targets, missingArchive } = await collectLinks(RECORDS_DIR);
  if (targets.length === 0) fail(`no incident records in ${RECORDS_DIR}`);
  console.error(`check:links: checking ${targets.length} unique links from ${RECORDS_DIR}`);

  const report = buildReport(await checkLinks(targets), missingArchive);
  const rendered = render(report);
  if (options.output === undefined) process.stdout.write(rendered);
  else writeFileSync(options.output, rendered);
  if (options['json-summary'] !== undefined) writeFileSync(options['json-summary'], formatJson(report));

  const { summary } = report;
  console.error(
    `check:links: ${summary.checked} unique links checked: ${summary.ok} ok, ${summary.blocked} blocked, ` +
      `${summary.archived} archived, ${summary.broken} broken; ${summary.missingArchive} sources without url_archivo`,
  );
  if (options['fail-on-broken'] && summary.broken > 0) process.exitCode = 1;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
