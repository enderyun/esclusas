import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Loader } from 'astro/loaders';
import { parse as parseYaml } from 'yaml';

async function collectYamlFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectYamlFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.yaml')) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function filePathToId(baseDir: string, filePath: string): string {
  return relative(baseDir, filePath)
    .replace(/\\/g, '/')
    .replace(/\.yaml$/, '');
}

/**
 * Astro Content Layer loader using YAML 1.2 ("core" schema).
 *
 * Unlike Astro's built-in glob loader (which uses YAML 1.1 and silently
 * rolls invalid unquoted dates like 2026-02-30 forward via Date.UTC),
 * YAML 1.2 keeps unquoted YYYY-MM-DD scalars as exact strings so Zod's
 * z.iso.date() validates real calendar dates without silent corruption.
 */
export function yamlCoreLoader(options: { base: string }): Loader {
  return {
    name: 'yaml-core-loader',
    async load({ config, store, parseData, generateDigest, watcher }) {
      const rootDir = fileURLToPath(config.root);
      const baseDir = resolve(rootDir, options.base);

      async function syncSingleFile(filePath: string): Promise<void> {
        const id = filePathToId(baseDir, filePath);
        const raw = await readFile(filePath, 'utf-8');
        const digest = generateDigest(raw);
        const existing = store.get(id);
        if (existing?.digest === digest) {
          return;
        }
        const parsed = parseYaml(raw, { schema: 'core', uniqueKeys: true });
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(`${relative(rootDir, filePath)}: expected a YAML mapping object`);
        }
        const data = await parseData({
          id,
          data: parsed as Record<string, unknown>,
          filePath: relative(rootDir, filePath),
        });
        store.set({
          id,
          data,
          filePath: relative(rootDir, filePath),
          digest,
        });
      }

      const files = await collectYamlFiles(baseDir);
      const currentIds = new Set<string>();
      for (const filePath of files) {
        currentIds.add(filePathToId(baseDir, filePath));
        await syncSingleFile(filePath);
      }
      for (const storedId of store.keys()) {
        if (!currentIds.has(storedId)) {
          store.delete(storedId);
        }
      }

      if (watcher) {
        watcher.add(baseDir);
        const isManagedYaml = (changedPath: string) => {
          const abs = resolve(changedPath);
          return abs.startsWith(`${baseDir}/`) && abs.endsWith('.yaml');
        };
        watcher.on('add', async (changedPath) => {
          if (isManagedYaml(changedPath)) {
            await syncSingleFile(resolve(changedPath));
          }
        });
        watcher.on('change', async (changedPath) => {
          if (isManagedYaml(changedPath)) {
            await syncSingleFile(resolve(changedPath));
          }
        });
        watcher.on('unlink', (changedPath) => {
          if (isManagedYaml(changedPath)) {
            store.delete(filePathToId(baseDir, resolve(changedPath)));
          }
        });
      }
    },
  };
}
