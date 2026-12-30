/**
 * Standalone validator behind `bun run validate`. Node runs this file directly
 * (TypeScript type stripping), without Astro, in under a second.
 *
 * It checks the repository rooted at the current working directory:
 *   1. Layout: src/content holds only the known collections, as flat *.yaml files.
 *   2. Records: YAML 1.2 syntax and the per-record schemas.
 *   3. Catalog: the cross-record rules of checkCatalog().
 *   4. Hygiene: no personal data or leak links in the records, pages, layouts,
 *      components, and styles.
 *   5. Imports: `astro:content` is only imported where the catalog is validated.
 *
 * Every problem is printed as `path:line: [rule] message` and the exit code is 1.
 *
 * With `--dist` (`bun run validate:dist`) it runs the hygiene scan over the files
 * that `bun run build` publishes instead; see scanBuiltOutput().
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { ZodType } from 'astro/zod';
import { loadAllowlist, scanText } from '../src/lib/hygiene.ts';
import { ogImageFile } from '../src/lib/og-key.ts';
import { checkCatalog, panamaToday, type CatalogRecord } from '../src/lib/rules.ts';
import { entidadSchema, incidenteSchema, type Entidad, type Incidente } from '../src/lib/schemas.ts';
import { listRecordFiles, parseRecord, type ParsedRecord } from '../src/lib/yaml-loader.ts';

const ROOT = process.cwd();
const CONTENT_DIR = 'src/content';
const COLLECTIONS = ['entidades', 'incidentes'];
const HYGIENE_DIRS = ['src/content', 'src/pages', 'src/layouts', 'src/components', 'src/styles', 'src/scripts'];
const DIST_ASSETS_DIR = '.cloudflare/output/v1/workers/default/assets';
const DIST_TEXT_FILE = /\.(?:html|json|csv|xml|txt)$/;
const ASTRO_CONTENT_IMPORTERS = ['src/content.config.ts', 'src/lib/catalog.ts'];
const ASTRO_CONTENT_IMPORT = /\b(?:from\s+|import\s*\(?\s*|require\s*\(\s*)['"`]astro:content['"`]/g;
const CODE_FILE = /\.(?:astro|[cm]?[jt]sx?|mdx?)$/;

function stripCodeComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (_match, prefix: string) => prefix);
}

interface Problem {
  file: string;
  line: number;
  rule: string;
  message: string;
}

const problems: Problem[] = [];
const report = (file: string, line: number, rule: string, message: string) =>
  problems.push({ file, line, rule, message });

const toRelative = (path: string) => relative(ROOT, path).replace(/\\/g, '/');

/** Every file under `dir`, as sorted repository-relative paths. A missing directory is empty. */
function listFiles(dir: string): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => toRelative(join(entry.parentPath, entry.name)))
    .sort();
}

/** Reads one collection and returns the records that passed YAML parsing and their schema. */
async function loadCollection<T>(
  name: string,
  schema: ZodType<T>,
): Promise<(CatalogRecord<T> & { parsed: ParsedRecord })[]> {
  const { files, strays } = await listRecordFiles(join(ROOT, CONTENT_DIR, name));
  for (const stray of strays) {
    report(toRelative(stray), 1, 'content-layout', `only flat *.yaml records are allowed in ${CONTENT_DIR}/${name}`);
  }

  const records = [];
  for (const filePath of files) {
    const file = toRelative(filePath);
    const parsed = parseRecord(readFileSync(filePath, 'utf-8'));
    for (const error of parsed.errors) report(file, error.line, 'yaml', error.message);
    if (!parsed.data) continue;

    const result = schema.safeParse(parsed.data);
    if (result.success) {
      records.push({ file, stem: basename(filePath, '.yaml'), data: result.data, parsed });
      continue;
    }
    for (const issue of result.error.issues) {
      const path = issue.path.filter((key) => typeof key !== 'symbol');
      // One line per unknown key, pointing at the key itself.
      const unknownKeys = issue.code === 'unrecognized_keys' ? issue.keys : [];
      for (const key of unknownKeys) {
        report(file, parsed.lineOf([...path, key]), 'schema', `${[...path, key].join('.')}: unrecognized key`);
      }
      if (unknownKeys.length === 0) {
        report(file, parsed.lineOf(path), 'schema', `${path.join('.') || '(record)'}: ${issue.message}`);
      }
    }
  }
  return records;
}

/**
 * Scans the text files that the build publishes. They also carry what the
 * source scan cannot see: layouts, components, and the generated exports.
 *
 * Allowlist entries name source files, and one source text is published in
 * several built files (a page, the JSON, the CSV, the feed). A literal
 * reviewed for any source file is therefore accepted in every built file.
 * Consumer email addresses are still never accepted.
 */
function scanBuiltOutput(): never {
  const files = listFiles(DIST_ASSETS_DIR).filter((file) => DIST_TEXT_FILE.test(file));
  if (files.length === 0) {
    console.error(`validate: no built files found in ${DIST_ASSETS_DIR}; run "bun run build" first`);
    process.exit(1);
  }

  const allowlist = loadAllowlist(join(ROOT, 'config/hygiene-allowlist.txt'));
  const findings = files.flatMap((file) =>
    scanText(
      file,
      readFileSync(join(ROOT, file), 'utf-8'),
      allowlist.map((entry) => ({ ...entry, path: file })),
    ),
  );
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: [${finding.rule}] ${finding.message}`);
  }
  if (findings.length > 0) {
    console.error(`validate: ${findings.length} problem(s) found`);
    process.exit(1);
  }
  console.log(`validate: OK (${files.length} built files scanned)`);
  process.exit(0);
}

// A mistyped flag must not fall back to a different check that passes.
const args = process.argv.slice(2);
const unknownArgs = args.filter((arg) => arg !== '--dist');
if (unknownArgs.length > 0) {
  console.error(`validate: unknown argument: ${unknownArgs.join(' ')}`);
  process.exit(1);
}
if (args.includes('--dist')) scanBuiltOutput();

// 1. Layout of src/content.
if (existsSync(join(ROOT, CONTENT_DIR))) {
  for (const entry of readdirSync(join(ROOT, CONTENT_DIR)).sort()) {
    if (!COLLECTIONS.includes(entry)) {
      report(
        `${CONTENT_DIR}/${entry}`,
        1,
        'content-layout',
        `${CONTENT_DIR} accepts only the collections: ${COLLECTIONS.join(', ')}`,
      );
    }
  }
}

// 2. Records.
const entidades = await loadCollection<Entidad>('entidades', entidadSchema);
const incidentes = await loadCollection<Incidente>('incidentes', incidenteSchema);
const recordsAreValid = problems.every((problem) => problem.rule !== 'yaml' && problem.rule !== 'schema');

// 3. Catalog. Cross-record rules need every record, so they wait until the
// records themselves are valid; otherwise one typo would cascade into
// misleading "does not exist" errors.
if (recordsAreValid) {
  const parsedByFile = new Map([...entidades, ...incidentes].map((record) => [record.file, record.parsed]));
  const today = panamaToday();
  for (const issue of checkCatalog(entidades, incidentes, { today })) {
    report(issue.file, parsedByFile.get(issue.file)?.lineOf(issue.path) ?? 1, issue.rule, issue.message);
  }
}

// 4. Hygiene.
const allowlist = loadAllowlist(join(ROOT, 'config/hygiene-allowlist.txt'));
const scannedFiles = HYGIENE_DIRS.flatMap(listFiles);
for (const file of scannedFiles) {
  for (const finding of scanText(file, readFileSync(join(ROOT, file), 'utf-8'), allowlist)) {
    report(finding.file, finding.line, finding.rule, finding.message);
  }
}

// 5. Imports of astro:content (single, double, or backtick specifiers, single or multiline).
for (const file of listFiles('src')) {
  if (!CODE_FILE.test(file) || ASTRO_CONTENT_IMPORTERS.includes(file)) continue;
  const cleaned = stripCodeComments(readFileSync(join(ROOT, file), 'utf-8'));
  const reportedLines = new Set<number>();
  for (const match of cleaned.matchAll(ASTRO_CONTENT_IMPORT)) {
    const line = cleaned.slice(0, match.index).split('\n').length;
    if (reportedLines.has(line)) continue;
    reportedLines.add(line);
    report(
      file,
      line,
      'astro-content-import',
      'import loadValidatedCatalog() from src/lib/catalog.ts instead of astro:content',
    );
  }
}

// Non-blocking reminder: sources without an archived snapshot can disappear.
const unarchived = incidentes.filter((incident) => incident.data.fuentes.some((fuente) => !fuente.url_archivo));
if (recordsAreValid && unarchived.length > 0) {
  console.log(
    `validate: note: ${unarchived.length} of ${incidentes.length} incidentes have at least one source without url_archivo`,
  );
}

// Non-blocking reminder: these incidents are shared with the image of the site until `bun run og` runs.
const withoutImage = incidentes.filter(({ data }) => {
  const entidad = entidades.find((entity) => entity.data.id === data.entidad_id)?.data;
  return entidad && !existsSync(join(ROOT, 'public', 'og', ogImageFile({ ...data, entidad })));
});
if (recordsAreValid && withoutImage.length > 0) {
  console.log(
    `validate: note: ${withoutImage.length} of ${incidentes.length} incidentes have no up-to-date social image (run bun run og)`,
  );
}

if (problems.length > 0) {
  problems.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  for (const problem of problems) {
    console.error(`${problem.file}:${problem.line}: [${problem.rule}] ${problem.message}`);
  }
  if (!recordsAreValid) {
    console.error('validate: cross-record rules were skipped until the yaml and schema errors above are fixed');
  }
  console.error(`validate: ${problems.length} problem(s) found`);
  process.exit(1);
}

console.log(
  `validate: OK (${entidades.length} entidades, ${incidentes.length} incidentes, ${scannedFiles.length} files scanned)`,
);
