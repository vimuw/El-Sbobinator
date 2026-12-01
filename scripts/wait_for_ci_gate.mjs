// Waits until CI (build.yml) has passed its Dependency gate on this exact commit. Staging and
// the web release deploy only a commit that CI has already tested (the build, the unit tests and
// the browser suite), instead of running the same tests a second and a third time.
// The gate passes once a CI run that tested this commit's own tree has a successful "Dependency
// gate" job and its test jobs ("Lint and Test" and every shard of the browser tests) succeeded;
// it fails when every such run has finished without that, or when none appears.
// The Dependency gate also passes a documentation-only change, whose test jobs are skipped: such a
// run tested nothing (the code commits before it may never have passed CI), so it does not count.
// A manual run (Actions → CI → Run workflow) has no change range and runs every check.
// A push, schedule or manual (workflow_dispatch) run tests the commit itself. A pull request run
// tests refs/pull/N/merge, the branch merged into its base as the base was then: it counts only when
// the commit already contains the base branch as it is now. The base only moves forward, so the base
// the run merged was then already in the commit, and the merge has the commit's own tree. A branch
// behind its base, or a pull request from a fork (the API names no base), needs a fresh run: update
// the branch, or run CI on it from Actions.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_JOB = 'Dependency gate';
// build.yml's test jobs: the unit tests, and the browser tests named "<prefix> (shard/shards)".
export const CHECKS_JOB = 'Lint and Test';
export const WEB_CHECKS_JOB = 'Web site build and browser tests';
const CI_WORKFLOW = 'build.yml';

// The events whose run checks out the commit itself (head_sha is the tree it tested).
const OWN_TREE_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch']);

/** Whether a CI run tested the commit's own tree: see the top of the file. */
export function testedOwnTree(run) {
  return OWN_TREE_EVENTS.has(run.event) || (run.event === 'pull_request' && run.baseContained === true);
}

/**
 * What a finished CI run's jobs, each { name, conclusion }, show: gate is the conclusion of its
 * Dependency gate job (null when there is none), and tests whether its unit tests and every shard of
 * its browser tests succeeded. The shard count comes from the names, so more shards are all required.
 */
export function runChecks(jobs) {
  const gate = jobs.find(job => job.name === GATE_JOB)?.conclusion ?? null;
  const unit = jobs.filter(job => job.name === CHECKS_JOB);
  const web = jobs.filter(job => job.name.startsWith(`${WEB_CHECKS_JOB} (`));
  const shards = web.map(job => /\((\d+)\/(\d+)\)$/.exec(job.name)).map(match => match && { shard: Number(match[1]), of: Number(match[2]) });
  const of = shards[0]?.of;
  const everyShard = shards.length > 0 && shards.every(shard => shard && shard.of === of && shard.shard >= 1 && shard.shard <= of)
    && new Set(shards.map(shard => shard.shard)).size === of;
  const passed = list => list.length > 0 && list.every(job => job.conclusion === 'success');
  return { gate, tests: passed(unit) && passed(web) && everyShard };
}

/** Whether a run counts as CI having tested the commit. */
const passedRun = run => testedOwnTree(run) && run.gate === 'success' && run.tests === true;

/**
 * The state of the gate from the CI runs of one commit, each { event, status, gate, tests,
 * baseContained }: gate and tests as runChecks gives them (gate null while the run is going), and
 * baseContained, for a pull request run, whether the commit contains its base branch as it is now.
 * 'docs-only' means the runs of this tree that finished passed the gate without running the tests
 * (a documentation-only change range). 'untested' means CI ran only on a different tree (the branch
 * merged into a base it is behind).
 * @returns {'passed' | 'pending' | 'failed' | 'docs-only' | 'untested' | 'missing'}
 */
export function gateVerdict(runs) {
  const tested = runs.filter(testedOwnTree);
  if (tested.some(passedRun)) return 'passed';
  if (tested.some(run => run.status !== 'completed')) return 'pending';
  if (tested.length) return tested.every(run => run.gate === 'success') ? 'docs-only' : 'failed';
  return runs.length ? 'untested' : 'missing';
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

async function main(env) {
  const sha = env.GITHUB_SHA;
  const deadline = Date.now() + Number(env.CI_GATE_TIMEOUT_MINUTES ?? 25) * 60_000;
  // A push CI run may need a moment to appear after a merge; after that, no run means no CI.
  const missingDeadline = Date.now() + 3 * 60_000;
  for (;;) {
    let runs = null;
    try {
      runs = await ciRuns(sha, env);
    } catch (error) {
      console.log(`Reading CI failed, retrying: ${error.message}`);
    }
    const verdict = runs ? gateVerdict(runs) : 'pending';
    if (verdict === 'passed') {
      console.log(`CI passed the ${GATE_JOB} and the tests on ${sha}: ${runs.find(passedRun).url}`);
      return;
    }
    if (verdict === 'failed') {
      throw new Error(`CI did not pass the ${GATE_JOB} on ${sha}: ${runs.filter(testedOwnTree).map(run => run.url).join(' ')}`);
    }
    if (verdict === 'docs-only' && Date.now() > missingDeadline) {
      throw new Error(`CI ran no tests on ${sha}, a documentation-only change (${runs.filter(testedOwnTree).map(run => run.url).join(' ')}): run CI on it from Actions → CI → Run workflow, which runs every check.`);
    }
    if (verdict === 'untested' && Date.now() > missingDeadline) {
      throw new Error(`CI tested ${sha} only merged into a base branch it is behind, not as it is (${runs.map(run => run.url).join(' ')}): update the branch with main, or run CI on it from Actions → CI → Run workflow.`);
    }
    if (verdict === 'missing' && Date.now() > missingDeadline) {
      throw new Error(`No CI run for ${sha}: push the commit to main or open a pull request first.`);
    }
    if (Date.now() > deadline) throw new Error(`CI has not finished on ${sha} in time.`);
    console.log(verdict === 'pending' ? `Waiting for CI on ${sha}...` : `Waiting for CI to start on ${sha}...`);
    await new Promise(done => setTimeout(done, 20_000));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.env).catch(error => {
    console.log(`::error::${error.message}`);
    process.exit(1);
  });
}
