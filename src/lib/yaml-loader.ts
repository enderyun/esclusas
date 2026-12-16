import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Loader } from 'astro/loaders';
import { isMap, isNode, LineCounter, parseDocument } from 'yaml';

export interface ParsedRecord {
  /** The record as plain data, or undefined when the file has errors. */
  data: Record<string, unknown> | undefined;
  errors: { line: number; message: string }[];
  /** 1-based line of the value at `path`, or of its nearest existing ancestor. */
  lineOf(path: readonly (string | number)[]): number;
}

/**
 * Parses one record with YAML 1.2 ("core" schema) and unique keys. The Astro
 * loader and the standalone validator both read records through this function.
 *
 * YAML 1.1 parsers (such as the one behind Astro's glob loader) turn unquoted
 * dates into Date objects and silently roll 2026-02-30 forward. YAML 1.2 keeps
 * unquoted YYYY-MM-DD scalars as exact strings, so the schema can reject
 * impossible calendar dates.
 */
export function parseRecord(raw: string): ParsedRecord {
  const lineCounter = new LineCounter();
  const doc = parseDocument(raw, { schema: 'core', uniqueKeys: true, lineCounter });
  const errors = doc.errors.map((error) => ({
    line: error.linePos?.[0].line ?? 1,
    message: (error.message.split('\n', 1)[0] ?? '').replace(/ at line \d+, column \d+:?$/, ''),
  }));

  let data: Record<string, unknown> | undefined;
  if (errors.length === 0) {
    if (isMap(doc.contents)) {
      try {
        data = doc.toJS() as Record<string, unknown>;
      } catch (error) {
        errors.push({ line: 1, message: error instanceof Error ? error.message : String(error) });
      }
    } else {
      errors.push({ line: 1, message: 'expected a YAML mapping object' });
    }
  }

  return {
    data,
    errors,
    lineOf(path) {
      for (let depth = path.length; depth >= 0; depth -= 1) {
        const node = doc.getIn(path.slice(0, depth), true);
        if (isNode(node) && node.range) return lineCounter.linePos(node.range[0]).line;
      }
      return 1;
    },
  };
}

/**
 * Lists the records of one collection directory. A collection is flat: every
 * entry other than a `*.yaml` file (or `.gitkeep`) is returned in `strays`, so
 * that a record saved as `.yml`, `.json`, or inside a subdirectory is reported
 * instead of being skipped.
 */
export async function listRecordFiles(dir: string): Promise<{ files: string[]; strays: string[] }> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { files: [], strays: [] };
    }
    throw err;
  }

  const files: string[] = [];
  const strays: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.yaml')) {
      files.push(fullPath);
    } else if (!(entry.isFile() && entry.name === '.gitkeep')) {
      strays.push(fullPath);
    }
  }
  return { files: files.sort(), strays: strays.sort() };
}

/** Astro Content Layer loader for a flat directory of YAML 1.2 records. */
export function yamlCoreLoader(options: { base: string }): Loader {
  return {
    name: 'yaml-core-loader',
    async load({ config, store, parseData, generateDigest, watcher, logger }) {
      const rootDir = fileURLToPath(config.root);
      const baseDir = resolve(rootDir, options.base);
      const toRelative = (path: string) => relative(rootDir, path).replace(/\\/g, '/');
      const toId = (filePath: string) => basename(filePath, '.yaml');

      async function syncFile(filePath: string): Promise<void> {
        const relPath = toRelative(filePath);
        const { data, errors } = parseRecord(await readFile(filePath, 'utf-8'));
        if (!data) {
          throw new Error(errors.map((error) => `${relPath}:${error.line}: ${error.message}`).join('\n'));
        }
        // Every file is validated on every load. Astro keeps the content store
        // between builds and does not clear it when a module imported by
        // content.config.ts changes, so skipping unchanged files would let a
        // tightened rule pass. The digest covers the validated output for the
        // same reason: a changed transform must replace the stored entry.
        const id = toId(filePath);
        const validated = await parseData({ id, data, filePath: relPath });
        store.set({ id, data: validated, filePath: relPath, digest: generateDigest(validated) });
      }

      const { files, strays } = await listRecordFiles(baseDir);
      if (strays.length > 0) {
        throw new Error(
          `${toRelative(baseDir)} accepts only flat *.yaml records; unexpected: ${strays.map(toRelative).join(', ')}`,
        );
      }
      const currentIds = new Set<string>();
      for (const filePath of files) {
        currentIds.add(toId(filePath));
        await syncFile(filePath);
      }
      for (const storedId of store.keys()) {
        if (!currentIds.has(storedId)) {
          store.delete(storedId);
        }
      }

      if (!watcher) return;
      watcher.add(baseDir);
      const isRecord = (changedPath: string) =>
        dirname(resolve(changedPath)) === baseDir && changedPath.endsWith('.yaml');
      // An invalid edit during `astro dev` is logged instead of becoming an
      // unhandled rejection; the store keeps the last valid version.
      const syncChanged = async (changedPath: string) => {
        if (!isRecord(changedPath)) return;
        try {
          await syncFile(resolve(changedPath));
        } catch (error) {
          logger.error(error instanceof Error ? error.message : String(error));
        }
      };
      watcher.on('add', syncChanged);
      watcher.on('change', syncChanged);
      watcher.on('unlink', (changedPath) => {
        if (isRecord(changedPath)) {
          store.delete(toId(resolve(changedPath)));
        }
      });
    },
  };
}
