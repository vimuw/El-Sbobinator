import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import playwrightWebConfig, { requiredE2eServers } from '../playwright.web.config';

// The CI scripts and workflows live outside webui; plain JavaScript and YAML, read as text.
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const importScript = (path: string) => import(/* @vite-ignore */ new URL(`../../${path}`, import.meta.url).href);

const CI = read('.github/workflows/build.yml');
const WEB_RELEASE = read('.github/workflows/web-release.yml');
const WEB_STAGING = read('.github/workflows/web-staging.yml');

/** The lines of one step, from its "- name:" to the next step. */
function step(workflow: string, name: string): string {
  const parts = workflow.split(`- name: ${name}`);
  expect(parts.length, `step "${name}"`).toBe(2);
  return parts[1].split('\n      - name:')[0];
}

function jobs(workflow: string): Record<string, { needs: string[]; condition: string; body: string }> {
  const body = workflow.split('\njobs:\n')[1];
  const found: Record<string, { needs: string[]; condition: string; body: string }> = {};
  for (const match of body.matchAll(/^ {2}([\w-]+):\n((?:(?! {2}[\w-]+:\n).*\n?)*)/gm)) {
    const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(match[2]);
    found[match[1]] = {
      needs: needs ? needs[1].split(',').map(need => need.trim()) : [],
      condition: /^ {4}if: (.+)$/m.exec(match[2])?.[1] ?? '',
      body: match[2],
    };
  }
  return found;
}

function expectPinnedActions(workflow: string) {
  const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(match => match[1]);
  expect(uses.length).toBeGreaterThan(0);
  for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
}

function expectInOrder(workflow: string, markers: string[]) {
  const positions = markers.map(marker => {
    const index = workflow.indexOf(marker);
    expect(index, marker).toBeGreaterThanOrEqual(0);
    return index;
  });
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
}

const PUBLIC_ON_GITHUB = ['action-gh-release', 'upload-artifact', 'gh release', 'contents: write'];

/** Read-only permissions: contents, plus the CI runs and merged PR metadata that the deploy checks. */
function expectReadOnlyDeploy(workflow: string) {
  expect(workflow).toContain('permissions:\n  contents: read\n  # To read the CI runs and merged PR metadata of the commit.\n  actions: read\n  pull-requests: read\n');
  expect(workflow).not.toMatch(/: write\b/);
}

/** The deploy relies on CI's tests instead of running them again, and builds only after CI passed. */
function expectDeployAfterCi(workflow: string) {
  const gate = step(workflow, 'Require CI to have passed on this commit');
  expect(gate).toContain('node scripts/wait_for_ci_gate.mjs');
  expect(gate).toContain('GITHUB_TOKEN: ${{ github.token }}');
  for (const test of ['npm run typecheck', 'npm test', 'npm run test:e2e:web', 'playwright install']) expect(workflow).not.toContain(test);
  expectInOrder(workflow, ['node scripts/wait_for_ci_gate.mjs', 'npm ci', 'npm run build:web', 'cloudflare/wrangler-action@']);
}

describe('CI workflow', () => {
  it('checks the web site with pinned actions and read-only permissions', () => {
    expectPinnedActions(CI);
    expect(CI).toContain('permissions:\n  contents: read');
    expect(CI).not.toMatch(/: write\b/);
    const ci = jobs(CI);
    expect(ci['static-checks'].body).toContain('npm run check:fast');
    expect(ci['static-checks'].body).toContain('npm run build:web');
    // Fresh CI checkouts reset file mtimes, so caching ESLint across runs requires content hashing.
    const webuiPkg = JSON.parse(read('webui/package.json')) as { scripts: Record<string, string> };
    expect(ci['static-checks'].body).toContain('webui/node_modules/.cache/eslint');
    expect(webuiPkg.scripts.lint).toContain('--cache-location node_modules/.cache/eslint');
    expect(webuiPkg.scripts.lint).toContain('--cache-strategy content');
    expect(ci['unit-tests'].body).toContain('npm run test:coverage');
    expect(ci['web-checks'].body).toContain('npm run test:e2e:web -- --project=web-chromium');
    expect(ci['web-drive'].body).toContain('npm run test:e2e:web -- --project=web-drive-chromium');
    expect(ci['web-timing'].body).toContain('npm run test:e2e:web -- --project=web-timing-chromium');
    expect(ci.audit.body).toContain('node scripts/npm_audit.mjs');
  });

  it('builds no desktop app and releases nothing', () => {
    expect(CI).not.toMatch(/python|setup-python|build_release|tags:/);
    for (const text of ['action-gh-release', 'gh release', 'contents: write']) expect(CI).not.toContain(text);
  });

  // Main's branch protection requires the "Dependency gate" check by name.
  it('gates on every check, including when some were skipped', () => {
    const ci = jobs(CI);
    const gate = ci['dependency-gate'];
    expect(gate.body).toContain('name: Dependency gate');
    expect(gate.condition).toBe('always()');
    const checkJobs = Object.keys(ci).filter(name => name !== 'dependency-gate');
    expect(new Set(gate.needs)).toEqual(new Set(checkJobs));
    expect(gate.body).toContain("['static-checks', 'unit-tests', 'web-checks', 'web-drive', 'web-timing', 'audit']");
    expect(new Set(checkJobs)).toEqual(new Set(['change-scope', 'static-checks', 'unit-tests', 'web-checks', 'web-drive', 'web-timing', 'audit']));
    // A plain if: implies success(), so a skipped ancestor would skip the gate itself.
    for (const [name, job] of Object.entries(ci)) {
      if (job.needs.some(need => ci[need].condition)) expect(job.condition, name).toMatch(/always\(\)|!cancelled\(\)/);
    }
  });
});

describe('CI change scope', () => {
  it('exempts only documentation and agent skills', async () => {
    const { classify } = await importScript('scripts/ci_change_scope.mjs');
    expect(classify(['README.md', 'docs/web/STATO.md', '.agents/skills/push/SKILL.md'])).toEqual({ docs_only: true });
    expect(classify(['README.md', 'webui/src/App.tsx'])).toEqual({ docs_only: false });
    expect(classify(['docs/diagram.png'])).toEqual({ docs_only: false });
    expect(classify(['.github/workflows/build.yml'])).toEqual({ docs_only: false });
    // An unknown or empty range runs every check.
    expect(classify(null)).toEqual({ docs_only: false });
    expect(classify([])).toEqual({ docs_only: false });
  });

  it('compares the range of pull requests and branch pushes only', async () => {
    const { revisionRange } = await importScript('scripts/ci_change_scope.mjs');
    expect(revisionRange({ EVENT_NAME: 'pull_request', PR_BASE_SHA: 'a', PR_HEAD_SHA: 'b' })).toBe('a...b');
    expect(revisionRange({ EVENT_NAME: 'push', EVENT_REF: 'refs/heads/main', BEFORE_SHA: 'a', CURRENT_SHA: 'b' })).toBe('a..b');
    // A new branch has no previous commit.
    expect(revisionRange({ EVENT_NAME: 'push', EVENT_REF: 'refs/heads/main', BEFORE_SHA: '0'.repeat(40), CURRENT_SHA: 'b' })).toBeNull();
    expect(revisionRange({ EVENT_NAME: 'push', EVENT_REF: 'refs/tags/web-v1.0.0', BEFORE_SHA: 'a', CURRENT_SHA: 'b' })).toBeNull();
    expect(revisionRange({ EVENT_NAME: 'schedule' })).toBeNull();
    expect(revisionRange({ EVENT_NAME: 'pull_request' })).toBeNull();
  });
});

describe('CI gate before a deploy', () => {
  it('waits for the Dependency gate of any CI run of the commit', async () => {
    const { gateVerdict, GATE_JOB } = await importScript('scripts/wait_for_ci_gate.mjs');
    // The name main's branch protection requires and build.yml's gate job carries.
    expect(GATE_JOB).toBe('Dependency gate');
    expect(jobs(CI)['dependency-gate'].body).toContain(`name: ${GATE_JOB}`);
    expect(gateVerdict([])).toBe('missing');
    expect(gateVerdict([{ event: 'push', status: 'in_progress', gate: null }])).toBe('pending');
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: 'success', tests: true }])).toBe('passed');
    expect(gateVerdict([{ event: 'schedule', status: 'completed', gate: 'success', tests: true }])).toBe('passed');
    expect(gateVerdict([{ event: 'workflow_dispatch', status: 'completed', gate: 'success', tests: true }])).toBe('passed');
    // The pull request's run passed while the push run after the merge is still going.
    expect(gateVerdict([
      { event: 'push', status: 'in_progress', gate: null },
      { event: 'pull_request', status: 'completed', gate: 'success', tests: true, baseContained: true },
    ])).toBe('passed');
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: 'failure' }, { event: 'workflow_dispatch', status: 'queued', gate: null }])).toBe('pending');
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: 'failure' }])).toBe('failed');
    // A cancelled run never reached its gate: it is no evidence.
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: null }])).toBe('failed');
  });

  // A pull request run tests the branch merged into its base: that is the commit's own tree only
  // when the commit already contains the base branch.
  it('counts a pull request run only when the commit contains its base branch', async () => {
    const { gateVerdict, testedOwnTree } = await importScript('scripts/wait_for_ci_gate.mjs');
    const prRun = (baseContained: boolean, gate: string | null = 'success', status = 'completed') => ({ event: 'pull_request', status, gate, tests: gate === 'success', baseContained });
    expect(gateVerdict([prRun(true)])).toBe('passed');
    expect(gateVerdict([prRun(true, null, 'in_progress')])).toBe('pending');
    // The branch is behind main: its run tested a tree that is not the one deployed.
    expect(gateVerdict([prRun(false)])).toBe('untested');
    expect(gateVerdict([prRun(false, null, 'in_progress')])).toBe('untested');
    expect(gateVerdict([prRun(false), { event: 'push', status: 'completed', gate: 'failure' }])).toBe('failed');
    expect(gateVerdict([prRun(false), { event: 'workflow_dispatch', status: 'completed', gate: 'success', tests: true }])).toBe('passed');
    // A fork's pull request names no base in the API, and an unknown event proves nothing.
    expect(testedOwnTree({ event: 'pull_request', status: 'completed', gate: 'success' })).toBe(false);
    expect(testedOwnTree({ event: 'pull_request_target', status: 'completed', gate: 'success', tests: true, baseContained: true })).toBe(false);
  });

  // build.yml's Dependency gate also passes a documentation-only change, whose test jobs were
  // skipped: such a run tested nothing, so a docs commit after an untested code commit would deploy it.
  it('counts a run only when static checks, unit tests and every browser job passed', async () => {
    const { gateVerdict, runChecks, STATIC_CHECKS_JOB, UNIT_TESTS_JOB, WEB_CHECKS_JOB, WEB_DRIVE_JOB, WEB_TIMING_JOB } = await importScript('scripts/wait_for_ci_gate.mjs');
    const ci = jobs(CI);
    expect(ci['static-checks'].body).toMatch(new RegExp(`^ {4}name: ${STATIC_CHECKS_JOB}$`, 'm'));
    expect(ci['unit-tests'].body).toMatch(new RegExp(`^ {4}name: ${UNIT_TESTS_JOB}$`, 'm'));
    expect(ci['web-drive'].body).toMatch(new RegExp(`^ {4}name: ${WEB_DRIVE_JOB}$`, 'm'));
    expect(ci['web-timing'].body).toMatch(new RegExp(`^ {4}name: ${WEB_TIMING_JOB}$`, 'm'));
    const webName = /^ {4}name: (.+)$/m.exec(ci['web-checks'].body)?.[1] ?? '';
    expect(webName.startsWith(`${WEB_CHECKS_JOB} (`)).toBe(true);
    // The shard count in the job name is the matrix's: the gate reads it from the names.
    const shards = /^ {8}shard: \[([^\]]*)\]/m.exec(ci['web-checks'].body)?.[1].split(',').map(Number) ?? [];
    expect(webName).toBe(`${WEB_CHECKS_JOB} (\${{ matrix.shard }}/${shards.length})`);
    expect(shards).toEqual(shards.map((_, index) => index + 1));

    const job = (name: string, conclusion: string | null = 'success') => ({ name, conclusion });
    const shard = (n: number, of = 5, conclusion: string | null = 'success') => job(`${WEB_CHECKS_JOB} (${n}/${of})`, conclusion);
    const tested = [
      job('Detect change scope'),
      job(STATIC_CHECKS_JOB),
      job(UNIT_TESTS_JOB),
      shard(1), shard(2), shard(3), shard(4), shard(5),
      job(WEB_DRIVE_JOB),
      job(WEB_TIMING_JOB),
      job('Security Audit'),
      job('Dependency gate'),
    ];
    expect(runChecks(tested)).toEqual({ gate: 'success', tests: true });
    // A documentation-only run: the gate passed with every check skipped (a skipped matrix job
    // keeps its unexpanded name).
    const docsOnly = [
      job('Detect change scope'),
      job(STATIC_CHECKS_JOB, 'skipped'),
      job(UNIT_TESTS_JOB, 'skipped'),
      job(`${WEB_CHECKS_JOB} (\${{ matrix.shard }}/5)`, 'skipped'),
      job(WEB_DRIVE_JOB, 'skipped'),
      job(WEB_TIMING_JOB, 'skipped'),
      job('Security Audit', 'skipped'),
      job('Dependency gate'),
    ];
    expect(runChecks(docsOnly)).toEqual({ gate: 'success', tests: false });
    const withShard = (replacement: { name: string; conclusion: string | null } | null) =>
      runChecks(tested.flatMap(item => item.name === shard(3).name ? (replacement ? [replacement] : []) : [item])).tests;
    expect(withShard(shard(3, 5, 'skipped'))).toBe(false);
    expect(withShard(shard(3, 5, 'failure'))).toBe(false);
    expect(withShard(shard(3, 5, null))).toBe(false);
    expect(withShard(null)).toBe(false);
    for (const required of [STATIC_CHECKS_JOB, UNIT_TESTS_JOB, WEB_DRIVE_JOB, WEB_TIMING_JOB]) {
      expect(runChecks(tested.filter(item => item.name !== required)).tests, `missing ${required}`).toBe(false);
      expect(runChecks(tested.map(item => item.name === required ? job(required, 'skipped') : item)).tests, `skipped ${required}`).toBe(false);
    }
    // More shards than before: every one of them must pass, whatever their number.
    const baseJobs = [job(STATIC_CHECKS_JOB), job(UNIT_TESTS_JOB), job(WEB_DRIVE_JOB), job(WEB_TIMING_JOB)];
    expect(runChecks([...baseJobs, ...[1, 2, 3, 4, 5, 6].map(n => shard(n, 6))]).tests).toBe(true);
    expect(runChecks([...baseJobs, ...[1, 2, 3, 4, 5].map(n => shard(n, 6))]).tests).toBe(false);
    expect(runChecks([...baseJobs, shard(1), shard(2), shard(3), shard(4), shard(5), shard(6, 5, 'failure')]).tests).toBe(false);
    expect(runChecks([...baseJobs, shard(1, 2), shard(2, 2), shard(3, 4), shard(4, 4)]).tests).toBe(false);
    expect(runChecks(baseJobs).tests).toBe(false);

    const docsRun = (event: string) => ({ event, status: 'completed', ...runChecks(docsOnly) });
    expect(gateVerdict([docsRun('push')])).toBe('docs-only');
    expect(gateVerdict([{ ...docsRun('pull_request'), baseContained: true }])).toBe('docs-only');
    // A real run of the same tree still counts, and is still awaited.
    expect(gateVerdict([docsRun('push'), { event: 'workflow_dispatch', status: 'completed', ...runChecks(tested) }])).toBe('passed');
    expect(gateVerdict([docsRun('push'), { event: 'workflow_dispatch', status: 'in_progress', gate: null, tests: false }])).toBe('pending');
    // A failed run of the same tree is reported as such.
    expect(gateVerdict([docsRun('push'), { event: 'schedule', status: 'completed', gate: 'failure', tests: false }])).toBe('failed');
    // A shard that failed or never ran fails the gate job too; even if it did not, the run is no evidence.
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: 'success', tests: false }])).toBe('docs-only');
    expect(gateVerdict([{ event: 'push', status: 'completed', gate: 'failure', tests: false }])).toBe('failed');
  });

  it('reuses a PR CI run for a clean merge commit only when trees match and the PR contained base', async () => {
    const { mergedPrHeadCandidate, isVerifiedMergeParentRun } = await importScript('scripts/wait_for_ci_gate.mjs');
    const repo = 'vimuw/El-Sbobinator';
    const commit = { sha: 'merge-sha', parents: [{ sha: 'p1' }, { sha: 'p2' }], commit: { tree: { sha: 'tree-abc' } } };
    const parent2 = { sha: 'p2', commit: { tree: { sha: 'tree-abc' } } };
    const pr = {
      number: 243,
      merged_at: '2026-12-01T22:55:07Z',
      merge_commit_sha: 'merge-sha',
      head: { sha: 'p2', ref: 'publish/20261201-p2', repo: { full_name: repo } },
      base: { ref: 'main' },
    };
    const candidate = mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [pr], repo);
    expect(candidate).toEqual({
      parentSha: 'p2',
      treeSha: 'tree-abc',
      prNumber: 243,
      headRef: 'publish/20261201-p2',
      baseRef: 'main',
      mergedAt: '2026-12-01T22:55:07Z',
    });
    // Non-merge, different tree, behind base, fork PR, unmerged PR or missing metadata must fail closed.
    expect(mergedPrHeadCandidate({ ...commit, parents: [{ sha: 'p1' }] }, parent2, { behind_by: 0 }, [pr], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, { sha: 'p2', commit: { tree: { sha: 'tree-diff' } } }, { behind_by: 0 }, [pr], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, { sha: 'other-sha', commit: { tree: { sha: 'tree-abc' } } }, { behind_by: 0 }, [pr], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 1 }, [pr], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, head: { ...pr.head, repo: { full_name: 'fork/El-Sbobinator' } } }], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [pr], '')).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [pr], undefined)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, merged_at: null }], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, merged_at: 'not-a-date' }], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, merge_commit_sha: 'other' }], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, base: undefined }], repo)).toBeNull();
    expect(mergedPrHeadCandidate(commit, parent2, { behind_by: 0 }, [{ ...pr, head: { ...pr.head, ref: '' } }], repo)).toBeNull();

    const validPrRun = {
      event: 'pull_request',
      status: 'completed',
      gate: 'success',
      tests: true,
      head_sha: 'p2',
      head_branch: 'publish/20261201-p2',
      head_commit: { tree_id: 'tree-abc' },
      created_at: '2026-12-01T22:51:34Z',
      pull_requests: [{ number: 243, base: { ref: 'main' } }],
    };
    expect(isVerifiedMergeParentRun(validPrRun, candidate)).toBe(true);
    // GitHub may clear pull_requests to [] after merge or branch deletion.
    expect(isVerifiedMergeParentRun({ ...validPrRun, pull_requests: [] }, candidate)).toBe(true);
    expect(isVerifiedMergeParentRun({
      event: 'workflow_dispatch',
      status: 'completed',
      gate: 'success',
      tests: true,
      head_sha: 'p2',
      head_commit: { tree_id: 'tree-abc' },
    }, candidate)).toBe(true);
    // Docs-only (tests: false), wrong branch/base/PR, wrong or missing SHA/tree, invalid timestamps or failed runs are rejected.
    expect(isVerifiedMergeParentRun({ ...validPrRun, tests: false }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, gate: 'failure' }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_branch: 'other-branch' }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_sha: 'other-sha' }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_sha: undefined }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({
      event: 'workflow_dispatch',
      status: 'completed',
      gate: 'success',
      tests: true,
      head_sha: 'other-sha',
      head_commit: { tree_id: 'tree-abc' },
    }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_commit: { tree_id: 'tree-other' } }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_commit: undefined }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, head_commit: {} }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, created_at: '2026-12-01T22:56:00Z' }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, created_at: undefined }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, created_at: 'not-a-date' }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun(validPrRun, { ...candidate, mergedAt: undefined })).toBe(false);
    expect(isVerifiedMergeParentRun(validPrRun, { ...candidate, mergedAt: 'not-a-date' })).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, pull_requests: [{ number: 243, base: { ref: 'other-base' } }] }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun({ ...validPrRun, pull_requests: [{ number: 999, base: { ref: 'main' } }] }, candidate)).toBe(false);
    expect(isVerifiedMergeParentRun(validPrRun, { ...candidate, baseRef: undefined })).toBe(false);
  });

  it('never lets an older merged PR CI run override a failed own-tree run on the merge commit', async () => {
    const { waitForCiGate } = await importScript('scripts/wait_for_ci_gate.mjs');
    const env = { GITHUB_SHA: 'merge-sha', GITHUB_REPOSITORY: 'vimuw/El-Sbobinator', CI_GATE_TIMEOUT_MINUTES: '1' };
    const stalePrPass = { parentSha: 'p2', prNumber: 243, url: 'https://example.test/pr-run' };

    // A skipped push run followed by a failed schedule/manual run must fail without consulting the PR head run.
    const findMergeOnFailure = vi.fn().mockResolvedValue(stalePrPass);
    await expect(waitForCiGate(env, {
      fetchRuns: vi.fn().mockResolvedValue([
        { event: 'push', status: 'completed', gate: 'success', tests: false, url: 'https://example.test/push-skip' },
        { event: 'schedule', status: 'completed', gate: 'failure', tests: false, url: 'https://example.test/schedule-fail' },
      ]),
      findMergeParentRun: findMergeOnFailure,
      sleep: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    })).rejects.toThrow('CI did not pass the Dependency gate on merge-sha');
    expect(findMergeOnFailure).not.toHaveBeenCalled();

    // While a rerun is pending after a failed own-tree run, wait for the rerun instead of reusing the PR run.
    const fetchRerun = vi.fn()
      .mockResolvedValueOnce([
        { event: 'schedule', status: 'completed', gate: 'failure', tests: false, url: 'https://example.test/schedule-fail' },
        { event: 'workflow_dispatch', status: 'in_progress', gate: null, tests: false, url: 'https://example.test/rerun' },
      ])
      .mockResolvedValueOnce([
        { event: 'schedule', status: 'completed', gate: 'failure', tests: false, url: 'https://example.test/schedule-fail' },
        { event: 'workflow_dispatch', status: 'completed', gate: 'success', tests: true, url: 'https://example.test/rerun' },
      ]);
    const findMergeOnPendingRetry = vi.fn().mockResolvedValue(stalePrPass);
    await expect(waitForCiGate(env, {
      fetchRuns: fetchRerun,
      findMergeParentRun: findMergeOnPendingRetry,
      sleep: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    })).resolves.toBeUndefined();
    expect(fetchRerun).toHaveBeenCalledTimes(2);
    expect(findMergeOnPendingRetry).not.toHaveBeenCalled();

    // A transient error reading own-tree runs must not fall back to the PR head run blindly.
    const fetchAfterError = vi.fn()
      .mockRejectedValueOnce(new Error('502 Bad Gateway'))
      .mockResolvedValueOnce([
        { event: 'schedule', status: 'completed', gate: 'failure', tests: false, url: 'https://example.test/schedule-fail' },
      ]);
    const findMergeOnError = vi.fn().mockResolvedValue(stalePrPass);
    await expect(waitForCiGate(env, {
      fetchRuns: fetchAfterError,
      findMergeParentRun: findMergeOnError,
      sleep: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    })).rejects.toThrow('CI did not pass the Dependency gate on merge-sha');
    expect(findMergeOnError).not.toHaveBeenCalled();

    // When only the skipped push run exists (no failed own-tree run), the verified PR head run passes the gate.
    const findMergeOnSkip = vi.fn().mockResolvedValue(stalePrPass);
    await expect(waitForCiGate(env, {
      fetchRuns: vi.fn().mockResolvedValue([
        { event: 'push', status: 'completed', gate: 'success', tests: false, url: 'https://example.test/push-skip' },
      ]),
      findMergeParentRun: findMergeOnSkip,
      sleep: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    })).resolves.toBeUndefined();
    expect(findMergeOnSkip).toHaveBeenCalledTimes(1);
  });
});

describe('Playwright web E2E server selection', () => {
  it('resolves project filters, wildcards, case-insensitivity and dependencies', () => {
    expect(playwrightWebConfig.projects?.map(project => ({
      name: project.name,
      dependencies: project.dependencies ?? [],
    }))).toEqual([
      { name: 'web-chromium', dependencies: [] },
      { name: 'web-drive-chromium', dependencies: [] },
      { name: 'web-timing-chromium', dependencies: ['web-chromium', 'web-drive-chromium'] },
    ]);

    expect(requiredE2eServers([])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project=web-chromium'])).toEqual({ needMain: true, needDrive: false });
    expect(requiredE2eServers(['--project=web-drive-chromium'])).toEqual({ needMain: false, needDrive: true });
    // web-timing-chromium depends on web-drive-chromium unless --no-deps is passed.
    expect(requiredE2eServers(['--project=web-timing-chromium'])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project=web-timing-chromium', '--no-deps'])).toEqual({ needMain: true, needDrive: false });
    // Case-insensitive and '*' wildcard selectors match Playwright's own filterProjects semantics.
    expect(requiredE2eServers(['--project=WEB-DRIVE-CHROMIUM'])).toEqual({ needMain: false, needDrive: true });
    expect(requiredE2eServers(['--project=*drive*'])).toEqual({ needMain: false, needDrive: true });
    expect(requiredE2eServers(['--project', '*timing*'])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project', '*timing*', '--no-deps'])).toEqual({ needMain: true, needDrive: false });
    expect(requiredE2eServers(['--project', 'web-chromium', 'web-drive-chromium'])).toEqual({ needMain: true, needDrive: true });
    // Unmatched or incomplete selectors fail safe by building and starting both servers.
    expect(requiredE2eServers(['--project=unknown'])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project='])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project'])).toEqual({ needMain: true, needDrive: true });
    expect(requiredE2eServers(['--project=web-drive-chromium', '--project=unknown'])).toEqual({ needMain: true, needDrive: true });
    // Flags after '--' are positional, not Playwright options.
    expect(requiredE2eServers(['--project=web-timing-chromium', '--', '--no-deps'])).toEqual({ needMain: true, needDrive: true });
  });
});

describe('npm audit exceptions', () => {
  const picomatch = { source: 1247710, name: 'picomatch', url: 'https://github.com/advisories/GHSA-fc5q-39xc-vjpf', range: '<=4.0.7' };
  const report = { vulnerabilities: { picomatch: { via: [picomatch] }, vite: { via: ['picomatch', 'tinyglobby'] } } };
  const devLock = { packages: { 'node_modules/picomatch': { dev: true }, 'node_modules/vite': { dev: true } } };

  it('tolerates an unpatched advisory in dev tooling only while it is unpatched and dev-only', async () => {
    const { auditBlockers, exceptedPackages } = await importScript('scripts/npm_audit.mjs');
    expect(exceptedPackages(report)).toEqual(['picomatch']);
    expect(auditBlockers(report, devLock, { picomatch: '4.0.7' })).toEqual([]);
    const patched = auditBlockers(report, devLock, { picomatch: '4.0.8' });
    expect(patched).toHaveLength(1);
    expect(patched[0]).toContain('4.0.8');
    expect(auditBlockers(report, devLock, { picomatch: null })).toHaveLength(1);
    const shipped = auditBlockers(report, { packages: { 'node_modules/picomatch': { dev: true }, 'node_modules/some-runtime/node_modules/picomatch': { dev: false } } }, { picomatch: '4.0.7' });
    expect(shipped).toHaveLength(1);
    expect(shipped[0]).toContain('some-runtime');
  });

  it('fails on any other advisory or an audit without advisories', async () => {
    const { auditBlockers } = await importScript('scripts/npm_audit.mjs');
    const other = { vulnerabilities: { picomatch: { via: [picomatch] }, lodash: { via: [{ url: 'https://github.com/advisories/GHSA-xxxx-yyyy-zzzz' }] } } };
    expect(auditBlockers(other, devLock, { picomatch: '4.0.7' })).toEqual(['lodash: GHSA-xxxx-yyyy-zzzz']);
    // The exception's id on another package.
    expect(auditBlockers({ vulnerabilities: { other: { via: [{ ...picomatch, name: 'other' }] } } }, devLock, { picomatch: '4.0.7' })).toHaveLength(1);
    expect(auditBlockers({ error: { code: 'ENOTFOUND' } }, devLock, {})).toHaveLength(1);
  });
});

describe('web release workflow', () => {
  it('runs only for web-v* tags', () => {
    const trigger = WEB_RELEASE.split('\non:\n')[1].split('\npermissions:')[0];
    expect([...trigger.matchAll(/^\s+- '([^']+)'$/gm)].map(match => match[1])).toEqual(['web-v*']);
    expect(trigger).not.toMatch(/branches|pull_request/);
  });

  it('pins actions and deploys only after CI passed and the build', () => {
    expectPinnedActions(WEB_RELEASE);
    expect(WEB_RELEASE).toContain('permissions:\n  contents: read\n  # To read the CI runs and merged PR metadata of the commit.\n  actions: read\n  pull-requests: read\n');
    const releaseJobs = jobs(WEB_RELEASE);
    expect(releaseJobs.publish.body).not.toMatch(/: write\b/);
    expectDeployAfterCi(WEB_RELEASE);
    expectInOrder(WEB_RELEASE, [
      'git merge-base --is-ancestor',
      'node scripts/wait_for_ci_gate.mjs',
      'npm run build:web',
      'cloudflare/wrangler-action@',
      '- name: Check that elsbobinator.com serves the new version',
    ]);
    expect(WEB_RELEASE).toContain('https://elsbobinator.com/version.json');
    // Every attempt gives up on its own: a stalled connection must not hold the loop until the job's timeout.
    const curls = step(WEB_RELEASE, 'Check that elsbobinator.com serves the new version').match(/curl [^\n]*/g) ?? [];
    expect(curls.length).toBeGreaterThan(0);
    for (const curl of curls) expect(curl).toMatch(/--max-time \d+\b/);
    expect(WEB_RELEASE).toContain('EL_SBOBINATOR_WEB_VERSION: ${{ github.ref_name }}');
    expect(WEB_RELEASE).toContain('secrets.CLOUDFLARE_API_TOKEN');
    expect(WEB_RELEASE).toContain('secrets.CLOUDFLARE_ACCOUNT_ID');
    expect(WEB_RELEASE).toContain('--project-name=elsbobinator --branch=main');
  });

  it('builds Drive from the repository variable and checks it', () => {
    const variable = 'EL_SBOBINATOR_GOOGLE_CLIENT_ID: ${{ vars.EL_SBOBINATOR_GOOGLE_CLIENT_ID }}';
    const build = step(WEB_RELEASE, 'Build the static site');
    expect(build).toContain(variable);
    expect(build).toContain('npm run build:web');
    // The client ID is public: never a secret, which would also hide it from the build logs.
    expect(WEB_RELEASE).not.toContain('secrets.EL_SBOBINATOR_GOOGLE_CLIENT_ID');
    const check = step(WEB_RELEASE, 'Check the Google Drive sync');
    expect(check).toContain(variable);
    const [withDrive, withoutDrive] = check.split('\n          else\n');
    expect(withDrive).toContain('if [ -n "$EL_SBOBINATOR_GOOGLE_CLIENT_ID" ]');
    expect(withDrive).toContain('test -f dist-web/drive-auth.html');
    expect(withDrive).toContain('exit 1');
    // Without the variable the release goes on without Drive.
    expect(withoutDrive).toContain('::warning::');
    expect(withoutDrive).not.toContain('exit');
    expectInOrder(WEB_RELEASE, ['npm run build:web', '- name: Check the Google Drive sync', 'cloudflare/wrangler-action@']);
  });

  it('builds reports from the repository variable and checks them', () => {
    const variable = 'EL_SBOBINATOR_SENTRY_DSN: ${{ vars.EL_SBOBINATOR_SENTRY_DSN }}';
    expect(step(WEB_RELEASE, 'Build the static site')).toContain(variable);
    // The DSN is public: a secret would also hide it from the build logs.
    expect(WEB_RELEASE).not.toContain('secrets.EL_SBOBINATOR_SENTRY_DSN');
    const check = step(WEB_RELEASE, 'Check the feedback and error reports');
    expect(check).toContain(variable);
    const [withReports, withoutReports] = check.split('\n          else\n');
    expect(withReports).toContain('test -f ../functions/api/report.ts');
    expect(withReports).toContain('dist-web/_headers');
    expect(withReports).toContain('exit 1');
    // Without the variable the release goes on with reports by email.
    expect(withoutReports).toContain('::warning::');
    expect(withoutReports).not.toContain('exit');
    expect(withoutReports).toContain('reports by email');
    expect(withoutReports).not.toContain('Google');
    expectInOrder(WEB_RELEASE, ['npm run build:web', '- name: Check the feedback and error reports', 'cloudflare/wrangler-action@']);
  });

  it('publishes a GitHub Release with generated notes only after the live deploy succeeds', () => {
    const releaseJobs = jobs(WEB_RELEASE);
    expect(Object.keys(releaseJobs)).toEqual(['publish', 'github-release']);
    expect(releaseJobs['github-release'].needs).toEqual(['publish']);
    expect(releaseJobs['github-release'].body).toContain('contents: write');
    expect(releaseJobs['github-release'].body).toContain('node scripts/generate_changelog.mjs --tag "$GITHUB_REF_NAME" --output release_changelog.md');
    expect(releaseJobs['github-release'].body).toContain('gh release create "$GITHUB_REF_NAME"');
    expect(releaseJobs['github-release'].body).toContain('--verify-tag');
    expect(WEB_RELEASE).not.toContain('upload-artifact');
    expect(WEB_RELEASE).not.toContain('action-gh-release');
  });
});

describe('web release changelog generator', () => {
  it('selects the highest preceding web-v* tag by semver', async () => {
    const { selectPreviousTag } = await importScript('scripts/generate_changelog.mjs');
    const tags = ['web-v1.0.0', 'web-v1.9.0', 'web-v1.10.0', 'web-v1.10.1', 'web-v1.15.0', 'web-v1.16.0'];
    expect(selectPreviousTag('web-v1.16.0', tags)).toBe('web-v1.15.0');
    expect(selectPreviousTag('web-v1.10.0', tags)).toBe('web-v1.9.0');
    expect(selectPreviousTag('web-v1.0.0', tags)).toBeNull();
  });

  it('orders prerelease tags by SemVer 2.0 identifier precedence', async () => {
    const { compareSemver, parseWebSemver, selectPreviousTag } = await importScript('scripts/generate_changelog.mjs');
    const orderedTags = [
      'web-v1.16.0',
      'web-v1.17.0-alpha',
      'web-v1.17.0-alpha.1',
      'web-v1.17.0-alpha.beta',
      'web-v1.17.0-beta',
      'web-v1.17.0-beta.2',
      'web-v1.17.0-beta.11',
      'web-v1.17.0-rc.2',
      'web-v1.17.0-rc.10',
      'web-v1.17.0',
    ];

    // Multi-digit numeric identifiers must not be sorted lexicographically (`rc.2` < `rc.10`).
    expect(selectPreviousTag('web-v1.17.0-rc.10', ['web-v1.16.0', 'web-v1.17.0-rc.2', 'web-v1.17.0-rc.10'])).toBe('web-v1.17.0-rc.2');

    // Every tag in the SemVer 2.0 chain must select its immediate predecessor regardless of input order.
    const reversed = [...orderedTags].reverse();
    for (let i = 1; i < orderedTags.length; i += 1) {
      expect(selectPreviousTag(orderedTags[i], reversed)).toBe(orderedTags[i - 1]);
      expect(compareSemver(parseWebSemver(orderedTags[i - 1]), parseWebSemver(orderedTags[i]))).toBeLessThan(0);
      expect(compareSemver(parseWebSemver(orderedTags[i]), parseWebSemver(orderedTags[i - 1]))).toBeGreaterThan(0);
    }

    // ASCII sort order is locale-independent (uppercase precedes lowercase in ASCII).
    expect(compareSemver(parseWebSemver('web-v1.17.0-B'), parseWebSemver('web-v1.17.0-a'))).toBeLessThan(0);
    // Numeric identifiers always have lower precedence than non-numeric identifiers, even for large numbers.
    expect(compareSemver(parseWebSemver('web-v1.17.0-9007199254740993'), parseWebSemver('web-v1.17.0-9007199254740992'))).toBeGreaterThan(0);
    expect(compareSemver(parseWebSemver('web-v1.17.0-999'), parseWebSemver('web-v1.17.0-alpha'))).toBeLessThan(0);
  });

  it('categorizes conventional commits in Italian and collapses maintenance and dependencies', async () => {
    const { categorizeCommits, formatChangelog } = await importScript('scripts/generate_changelog.mjs');
    const categories = categorizeCommits([
      { hash: '11111111', subject: 'Merge pull request #246 from vimuw/feat' },
      { hash: '22222222', subject: 'feat(web): parallelize phase-2 revision (#246)' },
      { hash: '33333333', subject: 'fix(editor): ignore unrelated scroll events' },
      { hash: '44444444', subject: 'build(deps): bump vitest to 5.1.2' },
      { hash: '55555555', subject: 'chore: ignore local build output' },
    ], 'vimuw/El-Sbobinator');

    const md = formatChangelog({
      categories,
      repo: 'vimuw/El-Sbobinator',
      prevTag: 'web-v1.15.0',
      currentTag: 'web-v1.16.0',
    });

    expect(md).toContain('### ✨ Novità');
    expect(md).toContain('- **web**: parallelize phase-2 revision ([#246](https://github.com/vimuw/El-Sbobinator/pull/246)) ([`22222222`](https://github.com/vimuw/El-Sbobinator/commit/22222222))');
    expect(md).toContain('### 🐛 Correzioni');
    expect(md).toContain('<details>\n<summary>🛠️ <b>Manutenzione e dipendenze</b> (2 modifiche)</summary>');
    expect(md).toContain('### 📦 Dipendenze');
    expect(md).toContain('### 🔧 Manutenzione e refactoring');
    expect(md).toContain('**Cronologia completa**: https://github.com/vimuw/El-Sbobinator/compare/web-v1.15.0...web-v1.16.0');
    expect(md).not.toContain('Merge pull request');
  });

  it('opens the details section automatically when a release has only maintenance commits', async () => {
    const { categorizeCommits, formatChangelog } = await importScript('scripts/generate_changelog.mjs');
    const categories = categorizeCommits([
      { hash: 'aaaa1111', subject: 'build(deps-dev): bump eslint' },
    ], 'vimuw/El-Sbobinator');

    const md = formatChangelog({
      categories,
      repo: 'vimuw/El-Sbobinator',
      prevTag: 'web-v1.10.0',
      currentTag: 'web-v1.10.1',
    });

    expect(md).toContain('<details open>\n<summary>🛠️ <b>Dipendenze</b> (1 modifica)</summary>');
    expect(md).toContain('*Questa release contiene solo aggiornamenti di manutenzione e dipendenze.*');
  });

  it('preserves trailing quotes and inline code spans while stripping balanced outer wrappers', async () => {
    const { categorizeCommits, sanitizeCommitMessage } = await importScript('scripts/generate_changelog.mjs');
    const repo = 'vimuw/El-Sbobinator';

    expect(sanitizeCommitMessage('fix(web): name the Drive settings page "Google Drive"')).toBe(
      'fix(web): name the Drive settings page "Google Drive"',
    );
    expect(sanitizeCommitMessage('feat(ci): add `generate_changelog.mjs`')).toBe(
      'feat(ci): add `generate_changelog.mjs`',
    );
    expect(sanitizeCommitMessage('"fix(web): wrapped message"')).toBe('fix(web): wrapped message');
    expect(sanitizeCommitMessage("'fix(web): wrapped message'")).toBe('fix(web): wrapped message');
    expect(sanitizeCommitMessage('`fix(web): wrapped message`')).toBe('fix(web): wrapped message');
    expect(sanitizeCommitMessage('```feat(web): fenced```')).toBe('feat(web): fenced');
    expect(sanitizeCommitMessage('"foo" and "bar"')).toBe('"foo" and "bar"');
    expect(sanitizeCommitMessage('`foo` and `bar`')).toBe('`foo` and `bar`');

    const categories = categorizeCommits([
      { hash: '1c8ad5fa', subject: 'fix(web): name the Drive settings page "Google Drive"' },
      { hash: '22222222', subject: 'feat(ci): add `generate_changelog.mjs`' },
      { hash: '33333333', subject: '"fix(web): wrapped message"' },
      { hash: '44444444', subject: '```feat(web): fenced```' },
      { hash: '55555555', subject: '"foo" and "bar"' },
      { hash: '66666666', subject: '`foo` and `bar`' },
    ], repo);

    expect(categories['Bug Fixes']).toEqual([
      '- **web**: name the Drive settings page "Google Drive" ([`1c8ad5fa`](https://github.com/vimuw/El-Sbobinator/commit/1c8ad5fa))',
      '- **web**: wrapped message ([`33333333`](https://github.com/vimuw/El-Sbobinator/commit/33333333))',
    ]);
    expect(categories.Features).toEqual([
      '- **ci**: add `generate_changelog.mjs` ([`22222222`](https://github.com/vimuw/El-Sbobinator/commit/22222222))',
      '- **web**: fenced ([`44444444`](https://github.com/vimuw/El-Sbobinator/commit/44444444))',
    ]);
    expect(categories['Other Changes']).toEqual([
      '- "foo" and "bar" ([`55555555`](https://github.com/vimuw/El-Sbobinator/commit/55555555))',
      '- `foo` and `bar` ([`66666666`](https://github.com/vimuw/El-Sbobinator/commit/66666666))',
    ]);
  });

  it('links PR references only outside inline code spans and on real token boundaries', async () => {
    const { categorizeCommits } = await importScript('scripts/generate_changelog.mjs');
    const repo = 'vimuw/El-Sbobinator';

    const categories = categorizeCommits([
      { hash: 'aaaa1111', subject: 'fix(ui): keep `#000000` border on focus' },
      { hash: 'bbbb2222', subject: 'fix(web): retry chunk#2 after reload' },
      { hash: 'cccc3333', subject: 'fix(ui): keep `#000000` border (#246) and #247' },
      { hash: 'dddd4444', subject: 'fix(ui): document `` `#123` `` token and `foo`#2 (#248)' },
      { hash: 'eeee5555', subject: 'fix(web): #249 restore focus after reload' },
    ], repo);

    expect(categories['Bug Fixes']).toEqual([
      '- **ui**: keep `#000000` border on focus ([`aaaa1111`](https://github.com/vimuw/El-Sbobinator/commit/aaaa1111))',
      '- **web**: retry chunk#2 after reload ([`bbbb2222`](https://github.com/vimuw/El-Sbobinator/commit/bbbb2222))',
      '- **ui**: keep `#000000` border ([#246](https://github.com/vimuw/El-Sbobinator/pull/246)) and [#247](https://github.com/vimuw/El-Sbobinator/pull/247) ([`cccc3333`](https://github.com/vimuw/El-Sbobinator/commit/cccc3333))',
      '- **ui**: document `` `#123` `` token and `foo`#2 ([#248](https://github.com/vimuw/El-Sbobinator/pull/248)) ([`dddd4444`](https://github.com/vimuw/El-Sbobinator/commit/dddd4444))',
      '- **web**: [#249](https://github.com/vimuw/El-Sbobinator/pull/249) restore focus after reload ([`eeee5555`](https://github.com/vimuw/El-Sbobinator/commit/eeee5555))',
    ]);
  });
});

describe('web staging workflow', () => {
  it('is manual and never deploys production', () => {
    const trigger = WEB_STAGING.split('\non:\n')[1].split('\npermissions:')[0];
    expect(trigger.trim()).toBe('workflow_dispatch:');
    expectReadOnlyDeploy(WEB_STAGING);
    expectPinnedActions(WEB_STAGING);
    expect(WEB_STAGING).toContain('--project-name=elsbobinator --branch=staging');
    expect(WEB_STAGING).not.toContain('--branch=main');
    // A staging build carries no web-v* version, so the site labels itself a preview.
    expect(WEB_STAGING).not.toContain('EL_SBOBINATOR_WEB_VERSION');
    // With Drive and the reports, so the /api/drive and /api/report Functions can be tried first.
    const build = step(WEB_STAGING, 'Build the static site');
    expect(build).toContain('EL_SBOBINATOR_GOOGLE_CLIENT_ID: ${{ vars.EL_SBOBINATOR_GOOGLE_CLIENT_ID }}');
    expect(build).toContain('EL_SBOBINATOR_SENTRY_DSN: ${{ vars.EL_SBOBINATOR_SENTRY_DSN }}');
    expectDeployAfterCi(WEB_STAGING);
    for (const text of PUBLIC_ON_GITHUB) expect(WEB_STAGING).not.toContain(text);
  });
});
