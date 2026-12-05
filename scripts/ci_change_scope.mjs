// Classifies the CI change range. A change to documentation or agent skills only skips the
// checks; the Dependency gate still runs and verifies the exemption. On a push to main, a clean
// merge commit whose exact Git tree already passed full CI on its merged PR head skips repeating
// the identical checks too. An unknown or empty range runs every check.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findVerifiedMergeParentRun } from './wait_for_ci_gate.mjs';

const DOCS_FILES = new Set(['README.md', 'DISCLAIMER.md']);
const DOCS_SUFFIXES = ['.md', '.rst', '.txt'];

/** Code, dependency files and workflows stay outside the exemption. */
export function isDocumentation(path) {
  return DOCS_FILES.has(path)
    || path.startsWith('.agents/')
    || (path.startsWith('docs/') && DOCS_SUFFIXES.some(suffix => path.endsWith(suffix)));
}

export function classify(paths) {
  if (!paths?.length) return { docs_only: false };
  return { docs_only: paths.every(isDocumentation) };
}

/** Only pull requests and branch pushes have a range; schedule and manual runs check everything. */
export function revisionRange(env) {
  if (env.EVENT_NAME === 'pull_request') {
    if (env.PR_BASE_SHA && env.PR_HEAD_SHA) return `${env.PR_BASE_SHA}...${env.PR_HEAD_SHA}`;
  } else if (env.EVENT_NAME === 'push' && (env.EVENT_REF ?? '').startsWith('refs/heads/')) {
    const before = env.BEFORE_SHA ?? '';
    if (before && before !== '0'.repeat(40) && env.CURRENT_SHA) return `${before}..${env.CURRENT_SHA}`;
  }
  return null;
}

function changedPaths(range) {
  if (!range) return null;
  try {
    return execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', range, '--'], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    console.log('Change range unavailable; running all checks.');
    return null;
  }
}

async function main(env) {
  const scope = classify(changedPaths(revisionRange(env)));
  let alreadyVerified = false;
  if (!scope.docs_only && env.EVENT_NAME === 'push' && env.EVENT_REF === 'refs/heads/main' && env.CURRENT_SHA && env.GITHUB_TOKEN && env.GITHUB_REPOSITORY) {
    try {
      const verified = await findVerifiedMergeParentRun(env.CURRENT_SHA, env);
      if (verified) {
        alreadyVerified = true;
        console.log(`Identical tree already verified by PR #${verified.prNumber} CI (${verified.parentSha}): ${verified.url}`);
      }
    } catch (error) {
      console.log(`Could not verify merged PR CI (${error.message}); running all checks.`);
    }
  }
  appendFileSync(env.GITHUB_OUTPUT, `docs_only=${scope.docs_only}\nalready_verified=${alreadyVerified}\n`);
  console.log(`Documentation-only exemption: ${scope.docs_only}`);
  console.log(`Already verified by identical-tree PR CI: ${alreadyVerified}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.env).catch(error => {
    console.error(error);
    process.exit(1);
  });
}
