/**
 * Security invariants of the GitHub Actions workflows, read from the parsed
 * YAML so that comments never count: every action pinned to a commit, no
 * pull_request_target, least privilege permissions, and secrets confined to
 * the production deploy job.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const WORKFLOWS_DIR = join(resolve(import.meta.dirname, '..'), '.github', 'workflows');
const WORKFLOW_FILES = ['validate.yml', 'deploy.yml', 'links.yml', 'candidates.yml'];
const PINNED_ACTION = /^[^\s@]+@[0-9a-f]{40}$/;
// GitHub reads a workflow of this repository from the commit that calls it, so it needs no pin.
const CHECKS_WORKFLOW = './.github/workflows/validate.yml';
const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;
// Any use of the secrets context in an expression: secrets.NAME, secrets['NAME'], or toJSON(secrets).
const SECRETS_CONTEXT = /\bsecrets\b(?:\s*\.\s*([A-Za-z_][A-Za-z0-9_]*))?/g;
const ACCOUNT_ID = /\b[0-9a-f]{32}\b/i;

function load(file) {
  const text = readFileSync(join(WORKFLOWS_DIR, file), 'utf-8');
  return { text, workflow: parse(text) };
}

/** Event names of an `on:` value written as a string, a list, or a mapping. */
function triggersOf(workflow) {
  const on = workflow.on;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return [...on];
  return Object.keys(on ?? {});
}

/**
 * Every expression inside `value`, at any depth: the ${{ }} blocks, and the
 * `if:` conditions, which are expressions even without ${{ }}. Secrets can
 * only be read through an expression; prose that names them reads nothing.
 */
function expressionsOf(value, key) {
  if (typeof value === 'string') {
    const wrapped = [...value.matchAll(EXPRESSION)].map(([, expression]) => expression);
    return key === 'if' && wrapped.length === 0 ? [value] : wrapped;
  }
  if (Array.isArray(value)) return value.flatMap((item) => expressionsOf(item));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([name, item]) => expressionsOf(item, name));
  }
  return [];
}

/** The secrets that `value` reads, by name; a reference without a plain name is listed as "secrets". */
function secretsReadBy(value) {
  return expressionsOf(value).flatMap((text) =>
    [...text.matchAll(SECRETS_CONTEXT)].map((match) => match[1] ?? 'secrets'),
  );
}

const stepsOf = (workflow) => Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
const sorted = (list) => [...list].sort();

test('every action is pinned to a full commit SHA, jobs keep the top-level permissions, and nothing runs on pull_request_target', () => {
  for (const file of WORKFLOW_FILES) {
    const { workflow } = load(file);
    assert.ok(
      !triggersOf(workflow).includes('pull_request_target'),
      `${file}: pull_request_target runs with secrets on untrusted code`,
    );

    const references = Object.entries(workflow.jobs).flatMap(([name, job]) => [
      ...(job.uses ? [{ where: name, uses: job.uses }] : []),
      ...(job.steps ?? [])
        .filter((step) => step.uses)
        .map((step) => ({ where: `${name}: ${step.name}`, uses: step.uses })),
    ]);
    assert.ok(references.length > 0, `${file}: expected at least one action`);
    for (const { where, uses } of references.filter(({ uses }) => uses !== CHECKS_WORKFLOW)) {
      assert.match(uses, PINNED_ACTION, `${file}: ${where} must pin a 40 character commit SHA`);
    }

    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.equal(job.permissions, undefined, `${file}: job ${name} must not widen the top-level permissions`);
    }
  }
});

test('validate.yml stays read only, reads no secret, and dry runs the Cloudflare deploy after the build checks', () => {
  const { workflow } = load('validate.yml');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(sorted(triggersOf(workflow)), ['pull_request', 'push', 'workflow_call']);
  assert.deepEqual(secretsReadBy(workflow), []);
  // Called from deploy.yml, github.ref is also main: without the caller in the group, each run would cancel the other.
  assert.match(workflow.concurrency.group, /github\.workflow\b/);

  const runs = stepsOf(workflow).map((step) => step.run ?? '');
  assert.ok(runs.includes('bun run test'), 'The deploy waits for this workflow because it runs the tests');
  assert.ok(!JSON.stringify(workflow).includes('continue-on-error'), 'A failed check must fail the workflow');
  const dryRun = runs.findIndex((run) => run.includes('cf deploy --prebuilt --dry-run'));
  const validateDist = runs.findIndex((run) => run.includes('bun run validate:dist'));
  assert.ok(dryRun >= 0, 'Expected a step that runs cf deploy --prebuilt --dry-run');
  assert.ok(validateDist >= 0 && dryRun > validateDist, 'Expected the dry run after the built output is validated');
});

test('deploy.yml deploys main only, from a build job without secrets to the production environment', () => {
  const { text, workflow } = load('deploy.yml');
  assert.deepEqual(sorted(triggersOf(workflow)), ['push', 'workflow_dispatch']);
  assert.deepEqual(sorted(Object.keys(workflow.on.push)), ['branches', 'paths-ignore']);
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.deepEqual(workflow.on.push['paths-ignore'], [
    'README.md',
    'DEVELOPMENT.md',
    'SECURITY.md',
    'docs/**',
    'LICENSE',
    'DATA-LICENSE',
    '.gitignore',
    'tests/**',
    '.github/ISSUE_TEMPLATE/**',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/workflows/validate.yml',
    '.github/workflows/links.yml',
    '.github/workflows/candidates.yml',
  ]);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.deepEqual(sorted(Object.keys(workflow.jobs)), ['build-and-verify', 'deploy', 'validate']);
  assert.deepEqual(workflow.jobs.validate, { uses: CHECKS_WORKFLOW }, 'The checks run whole and receive no secret');

  const build = workflow.jobs['build-and-verify'];
  assert.deepEqual(secretsReadBy(build), [], 'build-and-verify runs the build and must not see any secret');
  assert.equal(build.environment, undefined);
  const upload = build.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload?.with?.path, '.cloudflare/output/v1');
  assert.equal(
    upload?.with?.['include-hidden-files'],
    true,
    'The .cloudflare directory is hidden: upload-artifact skips it by default',
  );

  const deploy = workflow.jobs.deploy;
  assert.deepEqual(sorted([deploy.needs].flat()), ['build-and-verify', 'validate']);
  assert.equal(deploy.if, undefined, 'A condition could deploy after a failed check');
  assert.equal(deploy.environment?.name ?? deploy.environment, 'production');
  assert.deepEqual(sorted(new Set(secretsReadBy(deploy))), ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
  assert.deepEqual(sorted(new Set(secretsReadBy(workflow))), ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
  assert.doesNotMatch(text, ACCOUNT_ID, 'The Cloudflare account ID belongs in a secret, not in the workflow');
});

for (const file of ['links.yml', 'candidates.yml'])
  test(`${file} runs on a schedule, reads the code, writes issues only, scopes issue lookup to github-actions, and reads no secret`, () => {
    const { workflow } = load(file);
    assert.deepEqual(workflow.permissions, { contents: 'read', issues: 'write' });
    assert.deepEqual(sorted(triggersOf(workflow)), ['schedule', 'workflow_dispatch']);
    assert.deepEqual(secretsReadBy(workflow), []);

    const issueStep = stepsOf(workflow).find((step) => (step.run ?? '').includes('gh issue list'));
    assert.ok(issueStep, 'Expected a step that looks up the tracking issue with gh issue list');
    assert.match(
      issueStep.run,
      /--app\s+github-actions/,
      'Issue lookup must filter by --app github-actions on public repos',
    );
    assert.match(issueStep.run, /\.author\.is_bot\s*==\s*true/, 'Issue lookup jq filter must verify author.is_bot');
    assert.match(
      issueStep.run,
      /\.author\.login\s*==\s*"app\/github-actions"/,
      'Issue lookup jq filter must verify app/github-actions author',
    );
  });
