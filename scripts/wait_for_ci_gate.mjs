// Waits until CI (build.yml) has passed its Dependency gate on this exact commit (or on the PR
// head commit of a clean merge commit with the exact same Git tree). Staging and the web release
// deploy only a commit whose tree CI has already tested (the build, lint/typecheck, unit tests and
// every browser test job), instead of running the same tests a second and a third time.
// The gate passes once a CI run that tested this tree has a successful "Dependency gate" job and
// every test job succeeded; it fails when every such run has finished without that, or when none
// appears.
// The Dependency gate also passes a documentation-only change, whose test jobs are skipped: such a
// run tested nothing (the code commits before it may never have passed CI), so it does not count.
// A manual run (Actions → CI → Run workflow) has no change range and runs every check.
// A push, schedule or manual (workflow_dispatch) run tests the commit itself. A pull request run
// tests refs/pull/N/merge, the branch merged into its base as the base was then: it counts only when
// the commit already contains the base branch as it is now (or, for a clean merge commit M whose
// tree equals M^2's tree, when M^2 already contained M^1 and was merged by that PR). A branch
// behind its base, or a pull request from a fork, needs a fresh run: update the branch, or run CI
// on it from Actions.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_JOB = 'Dependency gate';
// build.yml's test jobs: static checks (deps/imports/lint/typecheck/build), unit tests,
// sharded browser tests named "<prefix> (shard/shards)", Drive browser tests and timing tests.
export const STATIC_CHECKS_JOB = 'Static Checks';
export const UNIT_TESTS_JOB = 'Unit Tests';
export const WEB_CHECKS_JOB = 'Web browser tests';
export const WEB_DRIVE_JOB = 'Web Drive browser tests';
export const WEB_TIMING_JOB = 'Web timing browser tests';
const CI_WORKFLOW = 'build.yml';

// The events whose run checks out the commit itself (head_sha is the tree it tested).
const OWN_TREE_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch']);

/** Whether a CI run tested the commit's own tree: see the top of the file. */
export function testedOwnTree(run) {
  return OWN_TREE_EVENTS.has(run.event) || (run.event === 'pull_request' && run.baseContained === true);
}

/**
 * What a finished CI run's jobs, each { name, conclusion }, show: gate is the conclusion of its
 * Dependency gate job (null when there is none), and tests whether static checks, unit tests,
 * every shard of the browser tests, Drive tests and timing tests succeeded. The shard count comes
 * from the names, so more shards are all required.
 */
export function runChecks(jobs) {
  const gate = jobs.find(job => job.name === GATE_JOB)?.conclusion ?? null;
  const staticChecks = jobs.filter(job => job.name === STATIC_CHECKS_JOB);
  const unit = jobs.filter(job => job.name === UNIT_TESTS_JOB);
  const web = jobs.filter(job => job.name.startsWith(`${WEB_CHECKS_JOB} (`));
  const drive = jobs.filter(job => job.name === WEB_DRIVE_JOB);
  const timing = jobs.filter(job => job.name === WEB_TIMING_JOB);
  const shards = web.map(job => /\((\d+)\/(\d+)\)$/.exec(job.name)).map(match => match && { shard: Number(match[1]), of: Number(match[2]) });
  const of = shards[0]?.of;
  const everyShard = shards.length > 0 && shards.every(shard => shard && shard.of === of && shard.shard >= 1 && shard.shard <= of)
    && new Set(shards.map(shard => shard.shard)).size === of;
  const passed = list => list.length > 0 && list.every(job => job.conclusion === 'success');
  return {
    gate,
    tests: passed(staticChecks) && passed(unit) && passed(web) && everyShard && passed(drive) && passed(timing),
  };
}

/** Whether a run counts as CI having tested the commit. */
const passedRun = run => testedOwnTree(run) && run.gate === 'success' && run.tests === true;

/**
 * The state of the gate from the CI runs of one commit, each { event, status, gate, tests,
 * baseContained }: gate and tests as runChecks gives them (gate null while the run is going), and
 * baseContained, for a pull request run, whether the commit contains its base branch as it is now.
 * 'docs-only' means the runs of this tree that finished passed the gate without running the tests
 * (a documentation-only change range or an already-verified merge skip). 'untested' means CI ran
 * only on a different tree (the branch merged into a base it is behind).
 * @returns {'passed' | 'pending' | 'failed' | 'docs-only' | 'untested' | 'missing'}
 */
export function gateVerdict(runs) {
  const tested = runs.filter(testedOwnTree);
  if (tested.some(passedRun)) return 'passed';
  if (tested.some(run => run.status !== 'completed')) return 'pending';
  if (tested.length) return tested.every(run => run.gate === 'success') ? 'docs-only' : 'failed';
  return runs.length ? 'untested' : 'missing';
}

/** Whether the commit itself has any completed own-tree run that did not pass the Dependency gate. */
export function hasFailedOwnTreeRun(runs) {
  return runs.some(run => testedOwnTree(run) && run.status === 'completed' && run.gate !== 'success');
}

/**
 * Verifies whether a 2-parent merge commit M has the exact same Git tree as its second parent
 * (the PR head P2), P2 already contained the first parent P1 (behind_by === 0), and GitHub merged
 * a same-repo PR with head P2 into M. If all hold, any full-test CI run of that PR on P2 tested
 * the exact tree of M.
 */
export function mergedPrHeadCandidate(commit, secondParent, compare, pulls, repoFullName) {
  if (!repoFullName) return null;
  if (!commit || !Array.isArray(commit.parents) || commit.parents.length !== 2) return null;
  const parentSha = commit.parents[1]?.sha;
  const treeSha = commit.commit?.tree?.sha;
  if (!parentSha || !treeSha || secondParent?.sha !== parentSha || secondParent?.commit?.tree?.sha !== treeSha) return null;
  if (compare?.behind_by !== 0) return null;
  const pr = (pulls ?? []).find(candidate => (
    typeof candidate.merged_at === 'string'
    && !Number.isNaN(Date.parse(candidate.merged_at))
    && candidate.merge_commit_sha === commit.sha
    && candidate.head?.sha === parentSha
    && candidate.head?.repo?.full_name === repoFullName
    && Boolean(candidate.head?.ref)
    && Boolean(candidate.base?.ref)
    && candidate.number != null
  ));
  if (!pr) return null;
  return {
    parentSha,
    treeSha,
    prNumber: pr.number,
    headRef: pr.head.ref,
    baseRef: pr.base.ref,
    mergedAt: pr.merged_at,
  };
}

/**
 * Whether a completed CI run on a clean merge commit's PR head (P2) proves the identical tree
 * passed all tests. Accepts either an own-tree run on P2 or a pull_request run for the exact
 * merged PR branch and base created before the merge and matching the commit and tree SHAs.
 */
export function isVerifiedMergeParentRun(run, candidate) {
  if (!run || !candidate) return false;
  if (!candidate.parentSha || !candidate.treeSha) return false;
  if (run.status !== 'completed' || run.gate !== 'success' || run.tests !== true) return false;
  if (run.head_sha !== candidate.parentSha) return false;
  if (run.head_commit?.tree_id !== candidate.treeSha) return false;
  if (OWN_TREE_EVENTS.has(run.event)) return true;
  if (run.event !== 'pull_request') return false;
  if (!candidate.headRef || !candidate.baseRef || candidate.prNumber == null) return false;
  if (run.head_branch !== candidate.headRef) return false;
  const createdAt = typeof run.created_at === 'string' ? Date.parse(run.created_at) : Number.NaN;
  const mergedAt = typeof candidate.mergedAt === 'string' ? Date.parse(candidate.mergedAt) : Number.NaN;
  if (Number.isNaN(createdAt) || Number.isNaN(mergedAt) || createdAt > mergedAt) return false;
  if (Array.isArray(run.pull_requests) && run.pull_requests.length > 0) {
    const matchesPr = run.pull_requests.some(
      pr => pr?.number === candidate.prNumber && pr?.base?.ref === candidate.baseRef,
    );
    if (!matchesPr) return false;
  }
  return true;
}

async function github(path, env) {
  const response = await fetch(`${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub API ${path}: ${response.status} ${response.statusText}`);
  return response.json();
}

async function ciRuns(sha, env) {
  const { workflow_runs: runs } = await github(`actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&per_page=20`, env);
  // Whether the commit contains each base branch as it is now, asked once per base.
  const containsBase = new Map();
  const baseContained = ref => {
    if (!containsBase.has(ref)) {
      containsBase.set(ref, github(`compare/${encodeURIComponent(ref)}...${sha}`, env).then(diff => diff.behind_by === 0));
    }
    return containsBase.get(ref);
  };
  return Promise.all(runs.map(async run => {
    const base = run.event === 'pull_request' ? run.pull_requests?.[0]?.base?.ref : undefined;
    const facts = { event: run.event, status: run.status, url: run.html_url, baseContained: base ? await baseContained(base) : false };
    if (run.status !== 'completed') return { ...facts, gate: null, tests: false };
    const { jobs } = await github(`actions/runs/${run.id}/jobs?per_page=100`, env);
    return { ...facts, ...runChecks(jobs) };
  }));
}

/**
 * Checks whether `sha` is a clean merge commit whose exact Git tree already passed full CI on
 * its merged PR head commit (M^2). Returns `{ parentSha, prNumber, url }` or `null`.
 */
export async function findVerifiedMergeParentRun(sha, env) {
  if (!env.GITHUB_REPOSITORY) return null;
  const commit = await github(`commits/${sha}`, env);
  if (!Array.isArray(commit.parents) || commit.parents.length !== 2) return null;
  const [parent1, parent2] = commit.parents.map(parent => parent.sha);
  const [secondParent, compare, pulls] = await Promise.all([
    github(`commits/${parent2}`, env),
    github(`compare/${parent1}...${parent2}`, env),
    github(`commits/${parent2}/pulls?per_page=20`, env),
  ]);
  const candidate = mergedPrHeadCandidate(commit, secondParent, compare, pulls, env.GITHUB_REPOSITORY);
  if (!candidate) return null;
  const { workflow_runs: runs } = await github(`actions/workflows/${CI_WORKFLOW}/runs?head_sha=${candidate.parentSha}&per_page=20`, env);
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    const { jobs } = await github(`actions/runs/${run.id}/jobs?per_page=100`, env);
    const enriched = { ...run, ...runChecks(jobs) };
    if (isVerifiedMergeParentRun(enriched, candidate)) {
      return { parentSha: candidate.parentSha, prNumber: candidate.prNumber, url: run.html_url };
    }
  }
  return null;
}

export async function waitForCiGate(
  env,
  {
    fetchRuns = ciRuns,
    findMergeParentRun = findVerifiedMergeParentRun,
    sleep = ms => new Promise(done => setTimeout(done, ms)),
    now = () => Date.now(),
    log = console.log,
  } = {},
) {
  const sha = env.GITHUB_SHA;
  const deadline = now() + Number(env.CI_GATE_TIMEOUT_MINUTES ?? 25) * 60_000;
  // A push CI run may need a moment to appear after a merge; after that, no run means no CI.
  const missingDeadline = now() + 3 * 60_000;
  for (;;) {
    let runs = null;
    try {
      runs = await fetchRuns(sha, env);
    } catch (error) {
      log(`Reading CI failed, retrying: ${error.message}`);
    }
    const verdict = runs ? gateVerdict(runs) : 'pending';
    if (verdict === 'passed') {
      log(`CI passed the ${GATE_JOB} and the tests on ${sha}: ${runs.find(passedRun).url}`);
      return;
    }
    if (verdict === 'failed') {
      throw new Error(`CI did not pass the ${GATE_JOB} on ${sha}: ${runs.filter(testedOwnTree).map(run => run.url).join(' ')}`);
    }
    if (runs && !hasFailedOwnTreeRun(runs)) {
      try {
        const verifiedMerge = await findMergeParentRun(sha, env);
        if (verifiedMerge) {
          log(`CI already passed the ${GATE_JOB} and tests on identical-tree PR #${verifiedMerge.prNumber} head ${verifiedMerge.parentSha}: ${verifiedMerge.url}`);
          return;
        }
      } catch (error) {
        log(`Checking merged PR CI failed, continuing: ${error.message}`);
      }
    }
    if (verdict === 'docs-only' && now() > missingDeadline) {
      throw new Error(`CI ran no tests on ${sha}, a documentation-only change (${runs.filter(testedOwnTree).map(run => run.url).join(' ')}): run CI on it from Actions → CI → Run workflow, which runs every check.`);
    }
    if (verdict === 'untested' && now() > missingDeadline) {
      throw new Error(`CI tested ${sha} only merged into a base branch it is behind, not as it is (${runs.map(run => run.url).join(' ')}): update the branch with main, or run CI on it from Actions → CI → Run workflow.`);
    }
    if (verdict === 'missing' && now() > missingDeadline) {
      throw new Error(`No CI run for ${sha}: push the commit to main or open a pull request first.`);
    }
    if (now() > deadline) throw new Error(`CI has not finished on ${sha} in time.`);
    log(verdict === 'pending' ? `Waiting for CI on ${sha}...` : `Waiting for CI to start on ${sha}...`);
    await sleep(20_000);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  waitForCiGate(process.env).catch(error => {
    console.log(`::error::${error.message}`);
    process.exit(1);
  });
}
