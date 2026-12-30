/**
 * Post-deploy verification behind `bun run check:live <base URL>`. Node runs
 * this file directly (TypeScript type stripping).
 *
 * It requests the public routes of the site at the base URL and checks their
 * status codes, security headers, CORS policy, and open data formats against
 * public/_headers and the build; see src/lib/live-check.ts. Each check prints
 * "ok <path>", or "FAIL <path>" followed by its problems, and any failure sets
 * the exit code to 1.
 *
 * Public hosts get the CORS check with an Origin header. Loopback hosts get
 * it only with --strict-cors-origin; see corsOriginFor().
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { baseUrlProblem, corsOriginFor, cspFromHeadersFile, runLiveChecks } from '../src/lib/live-check.ts';

const USAGE = 'usage: bun run check:live <base URL> [--strict-cors-origin]';
const HEADERS_FILE = new URL('../public/_headers', import.meta.url);

function fail(message: string): never {
  console.error(`check:live: ${message}`);
  console.error(USAGE);
  process.exit(1);
}

// A mistyped flag or URL must not turn into a check that passes.
function readArguments(): { target: string; strict: boolean } {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: { 'strict-cors-origin': { type: 'boolean', default: false } },
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const [target, ...extra] = parsed.positionals;
  if (target === undefined) return fail('missing the base URL');
  if (extra.length > 0) return fail(`expected one base URL, got ${parsed.positionals.length}`);
  const problem = baseUrlProblem(target);
  if (problem) return fail(problem);
  return { target, strict: parsed.values['strict-cors-origin'] === true };
}

const { target, strict } = readArguments();
const expectedCsp = cspFromHeadersFile(readFileSync(HEADERS_FILE, 'utf-8'));
if (!expectedCsp) fail('public/_headers declares no Content-Security-Policy for /*');

const baseUrl = new URL(target);
const origin = corsOriginFor(baseUrl, strict);
console.log(`check:live: ${baseUrl.origin} (${origin === undefined ? 'no Origin header' : `Origin: ${origin}`})`);

const results = await runLiveChecks({ baseUrl, expectedCsp, origin });
for (const { path, problems } of results) {
  console.log(`${problems.length === 0 ? 'ok  ' : 'FAIL'}  ${path}`);
  for (const problem of problems) console.log(`      ${problem}`);
}

const failed = results.filter((result) => result.problems.length > 0).length;
if (failed > 0) {
  console.error(`check:live: ${failed} of ${results.length} checks failed`);
  process.exitCode = 1;
} else {
  console.log(`check:live: all ${results.length} checks passed`);
}
