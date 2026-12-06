// Generates categorized Markdown release notes for a web-v* tag from git commits.
// Uses only Node.js built-ins so web-release.yml stays Node-only with no extra actions.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PRIMARY_CATEGORIES = [
  'Features',
  'Bug Fixes',
  'Performance Improvements',
  'Documentation',
  'Other Changes',
];

const COLLAPSIBLE_CATEGORIES = ['Dependencies', 'Maintenance & Refactoring'];

const CATEGORY_HEADINGS = {
  Features: '✨ Novità',
  'Bug Fixes': '🐛 Correzioni',
  'Performance Improvements': '⚡ Prestazioni',
  Documentation: '📚 Documentazione',
  Dependencies: '📦 Dipendenze',
  'Maintenance & Refactoring': '🔧 Manutenzione e refactoring',
  'Other Changes': '📝 Altre modifiche',
};

const TYPE_MAPPING = {
  feat: 'Features',
  ui: 'Features',
  ux: 'Features',
  prompt: 'Features',
  fix: 'Bug Fixes',
  revert: 'Bug Fixes',
  perf: 'Performance Improvements',
  performance: 'Performance Improvements',
  docs: 'Documentation',
  dependencies: 'Dependencies',
  deps: 'Dependencies',
  chore: 'Maintenance & Refactoring',
  refactor: 'Maintenance & Refactoring',
  test: 'Maintenance & Refactoring',
  style: 'Maintenance & Refactoring',
  ci: 'Maintenance & Refactoring',
  build: 'Maintenance & Refactoring',
};

const DEPENDENCY_SCOPES = new Set(['deps', 'deps-dev', 'dependencies']);

const CONVENTIONAL_PATTERN = /^([a-zA-Z0-9_-]+)(?:\(([^)]+)\))?!?:\s*(.+)$/;

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

export function cleanTagName(tag) {
  return tag.startsWith('refs/tags/') ? tag.slice('refs/tags/'.length) : tag;
}

/** Parses `web-v1.16.0` or `v1.16.0` into numeric semver components, or null if unmatched. */
export function parseWebSemver(tag) {
  const clean = cleanTagName(tag);
  const match = /^(?:web-)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

const NUMERIC_IDENTIFIER = /^\d+$/;

function comparePrerelease(a, b) {
  const aParts = a.split('.');
  const bParts = b.split('.');
  const len = Math.min(aParts.length, bParts.length);

  for (let i = 0; i < len; i += 1) {
    const idA = aParts[i];
    const idB = bParts[i];
    if (idA === idB) continue;

    const aNum = NUMERIC_IDENTIFIER.test(idA);
    const bNum = NUMERIC_IDENTIFIER.test(idB);
    if (aNum && bNum) {
      const numA = BigInt(idA);
      const numB = BigInt(idB);
      if (numA !== numB) return numA < numB ? -1 : 1;
      continue;
    }
    if (aNum !== bNum) return aNum ? -1 : 1;
    return idA < idB ? -1 : 1;
  }

  return aParts.length - bParts.length;
}

export function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/** Picks the highest-version ancestor web-v* tag strictly lower than `currentTag`. */
export function selectPreviousTag(currentTag, mergedTags) {
  const cleanCurrent = cleanTagName(currentTag);
  const currentVer = parseWebSemver(cleanCurrent);
  const candidates = [];
  for (const raw of mergedTags) {
    const tag = cleanTagName(raw);
    if (!tag || tag === cleanCurrent) continue;
    const ver = parseWebSemver(tag);
    if (!ver) continue;
    if (currentVer && compareSemver(ver, currentVer) >= 0) continue;
    candidates.push({ tag, ver });
  }
  candidates.sort((a, b) => compareSemver(b.ver, a.ver));
  return candidates[0]?.tag ?? null;
}

export function getPreviousWebTag(currentTag) {
  const clean = cleanTagName(currentTag);
  try {
    const out = runGit(['tag', '--merged', clean, '--list', 'web-v*']);
    const tags = out ? out.split(/\r?\n/).filter(Boolean) : [];
    return selectPreviousTag(clean, tags);
  } catch {
    return null;
  }
}

const OUTER_QUOTES = ['"', "'", '`'];

export function sanitizeCommitMessage(msg) {
  let s = msg.trim();
  while (s.length > 0) {
    const before = s;
    if (s.startsWith('```') && s.endsWith('```') && s.length >= 6 && s.indexOf('```', 3) === s.length - 3) {
      s = s.slice(3, -3).trim();
    } else {
      for (const quote of OUTER_QUOTES) {
        if (s.startsWith(quote) && s.endsWith(quote) && s.length >= 2 && s.indexOf(quote, 1) === s.length - 1) {
          s = s.slice(1, -1).trim();
          break;
        }
      }
    }
    if (s === before) break;
  }
  return s;
}

export function shouldIgnoreCommit(msg) {
  const s = sanitizeCommitMessage(msg);
  if (!s) return true;
  if (/^[#._*=~\-\s]+$/.test(s)) return true;
  if (/^merge\s+(?:branch|pull request|remote-tracking branch)\b/i.test(s)) return true;
  return false;
}

function uncapitalizeFirst(text) {
  if (!text) return text;
  const firstSpace = text.indexOf(' ');
  const firstWord = firstSpace === -1 ? text : text.slice(0, firstSpace);
  if (firstWord.length > 1 && firstWord === firstWord.toUpperCase() && /[A-Z]/.test(firstWord)) {
    return text;
  }
  return text[0].toLowerCase() + text.slice(1);
}

function linkPlainTextIssues(text, repo, atStart) {
  return text.replace(/(^|[\s(])#(\d+)\b/g, (match, prefix, num, offset) => {
    if (prefix === '' && (!atStart || offset !== 0)) return match;
    return `${prefix}[#${num}](https://github.com/${repo}/pull/${num})`;
  });
}

function linkIssueReferences(text, repo) {
  if (!repo || !text.includes('#')) return text;

  let result = '';
  let plainStart = 0;
  let i = 0;
  const unmatchedTickLens = new Set();

  while (i < text.length) {
    if (text[i] !== '`') {
      i += 1;
      continue;
    }

    let tickEnd = i;
    while (tickEnd < text.length && text[tickEnd] === '`') tickEnd += 1;
    const tickLen = tickEnd - i;

    let closeEnd = -1;
    if (!unmatchedTickLens.has(tickLen)) {
      let j = tickEnd;
      while (j < text.length) {
        if (text[j] !== '`') {
          j += 1;
          continue;
        }
        let runEnd = j;
        while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
        if (runEnd - j === tickLen) {
          closeEnd = runEnd;
          break;
        }
        j = runEnd;
      }
      if (closeEnd === -1) unmatchedTickLens.add(tickLen);
    }

    if (closeEnd === -1) {
      i = tickEnd;
      continue;
    }

    if (i > plainStart) {
      result += linkPlainTextIssues(text.slice(plainStart, i), repo, plainStart === 0);
    }
    result += text.slice(i, closeEnd);
    i = closeEnd;
    plainStart = closeEnd;
  }

  if (plainStart < text.length) {
    result += linkPlainTextIssues(text.slice(plainStart), repo, plainStart === 0);
  }
  return result;
}

function classifyUnprefixedCommit(desc) {
  const lower = desc.trim().toLowerCase();
  const firstToken = lower.split(/\s+/)[0] ?? '';
  const word = firstToken.replace(/[^a-z]/g, '');

  if (lower.includes('readme') || ['doc', 'docs', 'documentation'].includes(word)) return 'Documentation';
  if (['fix', 'fixes', 'fixed', 'harden', 'prevent', 'resolve', 'correct', 'restore', 'patch'].includes(word)) return 'Bug Fixes';
  if (['perf', 'optimize', 'speedup', 'cache'].includes(word)) return 'Performance Improvements';
  if (['add', 'adds', 'added', 'implement', 'support', 'allow', 'introduce', 'improve', 'refresh'].includes(word)) return 'Features';
  if (['bump', 'bumps', 'dep', 'deps', 'dependency', 'dependencies'].includes(word)) return 'Dependencies';
  if (['refactor', 'clean', 'cleanup', 'chore', 'test', 'tests', 'ci', 'build', 'style', 'ignore', 'drop', 'remove', 'migrate'].includes(word)) {
    return 'Maintenance & Refactoring';
  }
  return 'Other Changes';
}

export function categorizeCommits(commits, repo = null) {
  const categories = {
    Features: [],
    'Bug Fixes': [],
    'Performance Improvements': [],
    Documentation: [],
    Dependencies: [],
    'Maintenance & Refactoring': [],
    'Other Changes': [],
  };

  for (const { hash, subject } of commits) {
    const cleaned = sanitizeCommitMessage(subject);
    if (shouldIgnoreCommit(cleaned)) continue;

    const commitRef = repo ? `([\`${hash}\`](https://github.com/${repo}/commit/${hash}))` : `(\`${hash}\`)`;
    const match = CONVENTIONAL_PATTERN.exec(cleaned);

    if (match) {
      const [, rawType, rawScope, rawDesc] = match;
      const type = rawType.toLowerCase();
      const scope = rawScope ? rawScope.trim() : '';
      const scopeLower = scope.toLowerCase();
      const desc = linkIssueReferences(uncapitalizeFirst(rawDesc.trim()), repo);

      let category = TYPE_MAPPING[type] ?? 'Other Changes';
      if ((type === 'build' || type === 'chore') && DEPENDENCY_SCOPES.has(scopeLower)) {
        category = 'Dependencies';
      }

      const label = scope && !DEPENDENCY_SCOPES.has(scopeLower) ? `**${scope}**: ` : '';
      categories[category].push(`- ${label}${desc} ${commitRef}`);
    } else {
      const category = classifyUnprefixedCommit(cleaned);
      const desc = linkIssueReferences(cleaned, repo);
      categories[category].push(`- ${desc} ${commitRef}`);
    }
  }

  return categories;
}

export function formatChangelog({ categories, repo, prevTag, currentTag, customBody = '', collapseMaintenance = true }) {
  const lines = [];

  if (customBody.trim()) {
    lines.push(customBody.trim());
    lines.push('');
  }

  let hasContent = false;
  let hasPrimaryContent = false;

  for (const category of PRIMARY_CATEGORIES) {
    const items = categories[category] ?? [];
    if (items.length === 0) continue;
    hasContent = true;
    hasPrimaryContent = true;
    lines.push(`### ${CATEGORY_HEADINGS[category]}`);
    for (const item of items) lines.push(item);
    lines.push('');
  }

  const collapsible = COLLAPSIBLE_CATEGORIES
    .map(category => [category, categories[category] ?? []])
    .filter(([, items]) => items.length > 0);

  if (collapsible.length > 0) {
    hasContent = true;
    const total = collapsible.reduce((sum, [, items]) => sum + items.length, 0);
    if (collapseMaintenance) {
      const hasDeps = (categories.Dependencies?.length ?? 0) > 0;
      const hasMaint = (categories['Maintenance & Refactoring']?.length ?? 0) > 0;
      const summaryLabel = hasDeps && hasMaint
        ? 'Manutenzione e dipendenze'
        : hasDeps
          ? 'Dipendenze'
          : 'Manutenzione e refactoring';
      const unit = total === 1 ? 'modifica' : 'modifiche';

      lines.push(hasPrimaryContent ? '<details>' : '<details open>');
      lines.push(`<summary>🛠️ <b>${summaryLabel}</b> (${total} ${unit})</summary>`);
      lines.push('');
      if (!hasPrimaryContent) {
        lines.push('*Questa release contiene solo aggiornamenti di manutenzione e dipendenze.*');
        lines.push('');
      }
      for (const [category, items] of collapsible) {
        lines.push(`### ${CATEGORY_HEADINGS[category]}`);
        for (const item of items) lines.push(item);
        lines.push('');
      }
      lines.push('</details>');
      lines.push('');
    } else {
      for (const [category, items] of collapsible) {
        lines.push(`### ${CATEGORY_HEADINGS[category]}`);
        for (const item of items) lines.push(item);
        lines.push('');
      }
    }
  }

  if (!hasContent) {
    lines.push('* Nessuna modifica rilevata.');
    lines.push('');
  }

  const cleanCurrent = cleanTagName(currentTag);
  if (repo && prevTag) {
    lines.push(`**Cronologia completa**: https://github.com/${repo}/compare/${prevTag}...${cleanCurrent}`);
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function getRepo(explicitRepo) {
  if (explicitRepo) return explicitRepo;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const url = runGit(['remote', 'get-url', 'origin']);
    const match = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(url);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function getCommitsForRange(currentTag, prevTag, maxCommits = 0) {
  const cleanCurrent = cleanTagName(currentTag);
  const range = prevTag ? `${prevTag}..${cleanCurrent}` : cleanCurrent;
  const effectiveMax = !prevTag && maxCommits === 0 ? 30 : maxCommits;
  const args = ['log', '--no-merges', '--format=%h\t%s'];
  if (effectiveMax > 0) args.push('-n', String(effectiveMax));
  args.push(range);

  const out = runGit(args);
  if (!out) return [];
  const commits = [];
  for (const line of out.split(/\r?\n/)) {
    const sep = line.indexOf('\t');
    if (sep === -1) continue;
    const hash = line.slice(0, sep);
    const subject = line.slice(sep + 1);
    if (!shouldIgnoreCommit(subject)) commits.push({ hash, subject });
  }
  return commits;
}

function parseCliArgs(argv) {
  const parsed = { tag: '', output: '', repo: null, customBody: '', maxCommits: 0, noCollapse: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag') parsed.tag = argv[++i] ?? '';
    else if (arg === '--output') parsed.output = argv[++i] ?? '';
    else if (arg === '--repo') parsed.repo = argv[++i] ?? null;
    else if (arg === '--custom-body') parsed.customBody = argv[++i] ?? '';
    else if (arg === '--max-commits') parsed.maxCommits = Number(argv[++i] ?? '0') || 0;
    else if (arg === '--no-collapse') parsed.noCollapse = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!parsed.tag) throw new Error('Missing required --tag argument');
  return parsed;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const cleanCurrent = cleanTagName(args.tag);
  const prevTag = getPreviousWebTag(cleanCurrent);
  const repo = getRepo(args.repo);
  const commits = getCommitsForRange(cleanCurrent, prevTag, args.maxCommits);
  const categories = categorizeCommits(commits, repo);
  const markdown = formatChangelog({
    categories,
    repo,
    prevTag,
    currentTag: cleanCurrent,
    customBody: args.customBody,
    collapseMaintenance: !args.noCollapse,
  });

  if (args.output) {
    writeFileSync(args.output, markdown, 'utf8');
    console.log(`Changelog written to ${args.output} (${prevTag ? `${prevTag}..` : ''}${cleanCurrent}, ${commits.length} commits)`);
  } else {
    process.stdout.write(markdown);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
