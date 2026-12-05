import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// The static web build needs no backend: the runner builds it once (vite.web.e2e.config.ts, the web
// build plus the e2e-modules entry some specs import) and
// serves it with vite preview. Chromium only — this is not Safari or an iPad.
// A second build carries a made-up Google client ID: the drive*.spec.ts tests run on it, with
// Google answered by page.route; the OAuth route sends the login back to the build's /drive-auth page.
// When --project selects a subset, only the bundle(s) and preview server(s) needed by those projects
// are built and started.
const portOffset = Number.parseInt(process.env.E2E_PORT_OFFSET ?? '0', 10);
const port = 4300 + portOffset;
const drivePort = 4350 + portOffset;
const E2E_GOOGLE_CLIENT_ID = '123456789-abc.apps.googleusercontent.com';
const cache = path.join(import.meta.dirname, 'node_modules', '.cache', 'el-sbobinator-e2e');
const dist = path.join(cache, `dist-web-${portOffset}`);
const driveDist = path.join(cache, `dist-web-drive-${portOffset}`);
const vite = path.join(import.meta.dirname, 'node_modules', 'vite', 'bin', 'vite.js');
// Playwright matches the whole path: only the file name counts, a checkout folder may say "drive".
const DRIVE_SPECS = /(?:^|[\\/])drive[^\\/]*\.spec\.ts$/;
// Frame-by-frame layout measurements: with other workers busy, dropped frames look like jumps.
// They run alone, after the other projects (a focused run of these files can skip those with --no-deps).
const TIMING_SPECS = /(?:^|[\\/])processing_transitions\.spec\.ts$/;
// Locally at most three workers, fewer on small machines or when memory is short; --workers
// overrides it. On a 12-thread, 16 GB PC (2026-11-22, whole suite): 2 workers 5.4 min, CPU at most
// 56% for 90% of the run; 3 workers 4.0 min, 77%, never saturated; 4 workers 3.3 min, 93%,
// saturated at times, the load that made the desktop lag. On GitHub's 4-vCPU ubuntu-latest runners,
// 3 workers leave one vCPU of headroom while cutting wall time vs Playwright's 2-worker default
// (web-timing-chromium still forces workers: 1 in its own job/project).
const localWorkers = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4), Math.floor(os.freemem() / 2 ** 30)));

const PROJECT_SPECS = [
  { name: 'web-chromium', dependencies: [] as readonly string[], server: 'main' as const },
  { name: 'web-drive-chromium', dependencies: [] as readonly string[], server: 'drive' as const },
  { name: 'web-timing-chromium', dependencies: ['web-chromium', 'web-drive-chromium'] as readonly string[], server: 'main' as const },
] as const;

function matchesProjectPattern(projectName: string, pattern: string): boolean {
  const lowerName = projectName.toLocaleLowerCase();
  const lowerPattern = pattern.toLocaleLowerCase();
  if (!lowerPattern.includes('*')) return lowerName === lowerPattern;
  const escaped = lowerPattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${escaped}$`).test(lowerName);
}

/**
 * Resolves Playwright's --project / --no-deps CLI flags to the preview servers needed for this run.
 * Mirrors Playwright's case-insensitive '*' wildcard matching and expands project dependencies
 * unless --no-deps is set; falls back to starting both servers if any selector does not match cleanly.
 */
export function requiredE2eServers(argv: readonly string[]): { needMain: boolean; needDrive: boolean } {
  const all = { needMain: true, needDrive: true };
  const patterns: string[] = [];
  let noDeps = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--no-deps') {
      noDeps = true;
    } else if (arg.startsWith('--project=')) {
      const value = arg.slice('--project='.length);
      if (!value) return all;
      patterns.push(value);
    } else if (arg === '--project') {
      let count = 0;
      while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        patterns.push(argv[++i]);
        count++;
      }
      if (count === 0) return all;
    }
  }
  if (patterns.length === 0) return all;

  const active = new Set<string>();
  for (const pattern of patterns) {
    const matched = PROJECT_SPECS.filter(spec => matchesProjectPattern(spec.name, pattern));
    if (matched.length === 0) return all;
    for (const spec of matched) active.add(spec.name);
  }

  if (!noDeps) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const name of [...active]) {
        const spec = PROJECT_SPECS.find(item => item.name === name);
        for (const dep of spec?.dependencies ?? []) {
          if (!active.has(dep)) {
            active.add(dep);
            changed = true;
          }
        }
      }
    }
  }

  let needMain = false;
  let needDrive = false;
  for (const name of active) {
    const spec = PROJECT_SPECS.find(item => item.name === name);
    if (spec?.server === 'main') needMain = true;
    if (spec?.server === 'drive') needDrive = true;
  }
  return { needMain, needDrive };
}

const { needMain, needDrive } = requiredE2eServers(process.argv.slice(2));

function build(outDir: string, clientId: string | undefined) {
  const env = { ...process.env };
  delete env.EL_SBOBINATOR_GOOGLE_CLIENT_ID;
  // No Sentry: the tests never send reports, and "Segnala un problema" writes an email.
  delete env.EL_SBOBINATOR_SENTRY_DSN;
  if (clientId) env.EL_SBOBINATOR_GOOGLE_CLIENT_ID = clientId;
  execFileSync(process.execPath, [vite, 'build', '--config', 'vite.web.e2e.config.ts', '--outDir', outDir, '--logLevel', 'error'], {
    cwd: import.meta.dirname,
    stdio: 'inherit',
    env,
  });
}

if (process.env.TEST_WORKER_INDEX === undefined && !process.env.VITEST) {
  if (needMain) build(dist, undefined);
  if (needDrive) build(driveDist, E2E_GOOGLE_CLIENT_ID);
}

// Vite 8.4 refuses a second `vite preview` of the same project; the two builds above need two servers.
// Older Vite has no lock and rejects the unknown flag, hence the version check.
const [viteMajor, viteMinor] = (JSON.parse(readFileSync(path.join(import.meta.dirname, 'node_modules', 'vite', 'package.json'), 'utf8')) as { version: string }).version
  .split('.')
  .map(Number);
const bypassLock = viteMajor > 8 || (viteMajor === 8 && viteMinor >= 4) ? ' --bypass-lock' : '';

const preview = (outDir: string, servedPort: number) => ({
  command: `"${process.execPath}" "${vite}" preview --config vite.web.config.ts --outDir "${outDir}" --port ${servedPort} --strictPort${bypassLock}`,
  url: `http://localhost:${servedPort}`,
  reuseExistingServer: false,
  timeout: 30000,
});

export default defineConfig({
  testDir: './e2e/web',
  outputDir: `test-results-web-${portOffset}`,
  timeout: 45000,
  expect: { timeout: 10000 },
  // Each test gets a fresh browser context, so localStorage never leaks between tests.
  fullyParallel: true,
  workers: process.env.CI ? 3 : localWorkers,
  retries: 0,
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'web-chromium', testIgnore: [DRIVE_SPECS, TIMING_SPECS], use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${port}` } },
    { name: 'web-drive-chromium', testMatch: DRIVE_SPECS, use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${drivePort}` } },
    {
      name: 'web-timing-chromium',
      testMatch: TIMING_SPECS,
      dependencies: ['web-chromium', 'web-drive-chromium'],
      workers: 1,
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${port}` },
    },
  ],
  webServer: [
    ...(needMain ? [preview(dist, port)] : []),
    ...(needDrive ? [preview(driveDist, drivePort)] : []),
  ],
});
