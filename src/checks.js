// Agent-readiness checks. Each returns { status: 'pass'|'warn'|'fail', message, fix, details }.
// Conventions come from fredrin.com/docs/parallel-worktrees and /docs/memory/writing.
import fs from 'node:fs';
import path from 'node:path';
import { run } from './project.js';

const pass = (message, details = []) => ({ status: 'pass', message, fix: null, details });
const warn = (message, fix, details = []) => ({ status: 'warn', message, fix, details });
const fail = (message, fix, details = []) => ({ status: 'fail', message, fix, details });

const INIT = 'npx fredrin-doctor init';
const SETUP = '.fredrin/setup.sh';
const CODE_FILE = /\.(m?[jt]sx?|cjs|cts|json|ya?ml|rb|py|prisma|toml)$/;
const NOT_APP_CODE = /(^|\/)(tests?|__tests__|spec|e2e|docs?|examples?|fixtures?|\.github|\.vscode|\.devcontainer|\.idea)\/|(^|\/)docker-compose[^/]*$|(^|\/)(package-lock|tsconfig)[^/]*\.json$|\.(test|spec)\.\w+$/;
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?):\/\/[^\s'"`)]+/;

function agentsText(p) {
  return ['AGENTS.md', 'CLAUDE.md'].map((f) => p.read(f)).filter(Boolean).join('\n');
}

export function checkAgentsFile(p) {
  const files = ['AGENTS.md', 'CLAUDE.md'].filter(p.has);
  if (!files.length) {
    return fail('no AGENTS.md or CLAUDE.md: every Worker starts blind', `${INIT} writes an AGENTS.md with run, test and port sections`);
  }
  const text = agentsText(p);
  const sections = {
    run: /^#+.*\b(run|develop|getting started|set ?up|install|quick ?start|commands|usage)/im.test(text)
      || /\b(npm run dev|pnpm dev|yarn dev|bun dev|bin\/dev|rails s(erver)?|runserver)\b/.test(text),
    test: /^#+.*\btest/im.test(text) || /\b(npm (run )?test|pnpm test|yarn test|pytest|rspec|rails test|vitest|jest)\b/.test(text),
    'ports/env': /\bports?\b/i.test(text) || /\.env\b|environment variables/i.test(text),
  };
  const missing = Object.keys(sections).filter((k) => !sections[k]);
  if (missing.length) {
    return warn(`${files.join(' + ')} has no ${missing.join(', ')} section`, `add a ${missing.join(' and ')} section to ${files[0]} with the exact command`);
  }
  if (text.includes('TODO(fredrin-doctor)')) return warn(`${files[0]} still has generated TODOs`, `fill in the TODO(fredrin-doctor) lines in ${files[0]}`);
  return pass(`${files.join(' + ')} covers run, test and ports/env`);
}

// A repo with no dev server and no database has nothing to give each worktree.
const needsIsolation = (p, scan) =>
  ['next', 'rails', 'django'].includes(p.stack.kind) || p.stack.prisma || scan.dbs.length + scan.ports.length > 0
  || p.packages.some(({ json }) => ['dev', 'start', 'serve'].some((s) => json.scripts?.[s]));

export function checkWorktreeInstructions(p, scan) {
  if (!needsIsolation(p, scan)) return pass('no dev server or database, nothing to isolate per worktree');
  const text = agentsText(p);
  if (!text) return fail('no agent instructions to tell Workers about worktrees', `${INIT} adds a "Parallel worktrees" section`);
  if (/\.fredrin\/setup\.sh|\bworktrees?\b/i.test(text)) return pass('agent instructions explain per-worktree setup');
  return warn(
    'agent instructions never mention worktrees or .fredrin/setup.sh',
    `add a "Parallel worktrees" section (${INIT} does): the desktop app does not run setup.sh, so this is its only automatic route`,
  );
}

// Patterns that make a setup script unsafe or slow to run twice, plus things `sh` cannot run.
const SETUP_RULES = [
  { re: /^#!.*\bbash\b|\[\[|^\s*source\s|^\s*function\s|<<<|&>|\$'|\w+=\(|\$\{\w+\/\//m, msg: 'written for bash, but Fredrin runs it with `sh` (dash on Debian/Ubuntu)', fix: 'stick to POSIX sh: [ ] instead of [[ ]], . instead of source' },
  { re: /pipefail/, msg: '`set -o pipefail` fails under older dash, the /bin/sh of Ubuntu 22.04', fix: 'use `set -eu`; Fredrin runs the script with sh' },
  { re: /^(?=[\s\S]*\b(cksum|md5|md5sum|sha\w*sum|shasum)\b)(?=[\s\S]*PORT)(?=[\s\S]*%)/, msg: 'derives PORT from a hash, and two worktrees can land on the same port', fix: `${INIT} --force swaps the hash for a locked port registry` },
  { re: /^(?!.*(\|\||&&|\/dev\/null)).*[^2&>]>>\s*\S/m, msg: 'appends with >>, which duplicates lines on every re-run', fix: 'write the whole file with > instead of appending' },
  { re: /^\s*mkdir\s+(?!.*-p)/m, msg: 'mkdir without -p fails when the folder exists', fix: 'use mkdir -p' },
  { re: /^\s*ln\s+-s(?!\S*f)\s/m, msg: 'ln -s without -f fails on re-run', fix: 'use ln -sf' },
  { re: /^(?!.*(\|\||grep|IF NOT EXISTS)).*\b(createdb|CREATE DATABASE)\b/im, msg: 'creates a database without checking it exists', fix: 'guard it (psql ... | grep -q 1 || createdb ...) or use db:prepare / prisma migrate deploy' },
  { re: /db:(create|setup|reset)\b|migrate (dev|reset)\b|--force-reset|--accept-data-loss/, msg: 'runs a create/reset/dev migration that fails or wipes data on re-run', fix: 'use bin/rails db:prepare or prisma migrate deploy, both safe to repeat' },
  { re: /^(?!.*(\|\||\[|test )).*\bgit clone\b/m, msg: 'git clone without an existence check', fix: 'guard it: [ -d dir ] || git clone ...' },
];
const INSTALL = /^\s*(npm (ci|install|i)|pnpm (i|install)|yarn( install)?|bun (i|install)|bundle install|pip3? install)\s*$/;

export function checkSetupScript(p, scan) {
  const text = p.read(SETUP);
  if (text === null && !needsIsolation(p, scan)) return pass(`no dev server or database, so no ${SETUP} needed`);
  if (text === null) {
    return fail(`no ${SETUP}: new worktrees share one port and one database`, `${INIT} generates one with a locked port registry`);
  }
  const issues = SETUP_RULES.filter((rule) => rule.re.test(text));
  if (!/^\s*set\s+-\w*e/m.test(text)) {
    issues.push({ msg: 'no `set -e`: a failed step is ignored and the Worker starts anyway', fix: 'add `set -eu` after the shebang' });
  }
  // An install line is guarded when it sits inside an if, or behind || / && on the same line.
  const lines = text.split('\n');
  const unguarded = lines.some((line, i) => INSTALL.test(line) && !/^\s*(if|then|else|elif)\b|then\s*$/.test(lines.slice(0, i).reverse().find((l) => l.trim()) || ''));
  if (unguarded) issues.push({ msg: 'reinstalls dependencies on every run (Fredrin allows 10 minutes)', fix: 'guard it: [ -d node_modules ] || npm ci' });
  if (p.stack.node && !text.includes('--dependencies')) {
    issues.push({ msg: 'never mentions --dependencies, so Fredrin will not re-run it after node_modules is removed', fix: 'handle "--dependencies" (Fredrin passes it only when the word appears in the script)' });
  }
  const details = issues.map((i) => i.msg);
  if (!(fs.statSync(path.join(p.root, SETUP)).mode & 0o111)) details.push('not executable (fine: Fredrin runs `sh .fredrin/setup.sh`; chmod +x for manual runs)');
  if (issues.length) return warn(`${SETUP} has ${issues.length} re-run risk${issues.length > 1 ? 's' : ''}`, issues[0].fix, details);
  return pass(`${SETUP} looks safe to re-run`, details);
}

export function checkEnvExample(p, scan) {
  if (p.has('.env.example')) {
    if (!p.tracked.has('.env.example')) return warn('.env.example exists but is not committed', 'git add .env.example: Fredrin copies the committed file into each worktree');
    return pass('.env.example is committed (Fredrin copies it to .env in new worktrees)');
  }
  const other = ['.env.sample', '.env.template', '.env.dist', '.env.local.example'].find(p.has);
  if (other) return warn(`${other} found, but Fredrin only copies .env.example`, `rename ${other} to .env.example`);
  if (!scan.usesEnv || !needsIsolation(p, scan)) return pass('no app environment to template');
  return fail('no .env.example: a fresh worktree has no idea which env vars it needs', 'commit a .env.example listing every variable with safe local defaults');
}

function ignoredPaths(p, candidates) {
  if (p.isGit) {
    const out = run('git', ['check-ignore', '--no-index', ...candidates], p.root).stdout;
    return new Set(out.split('\n').filter(Boolean));
  }
  const globs = (p.read('.gitignore') || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  const toRe = (g) => new RegExp(`^${g.replace(/^\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
  return new Set(candidates.filter((c) => globs.some((g) => toRe(g).test(c))));
}

export function checkGitignore(p) {
  const locals = ['.env.local', '.env.development.local', '.env.test.local'];
  const ignored = ignoredPaths(p, ['.env', ...locals]);
  const committed = ['.env', ...locals].filter((f) => p.tracked.has(f) && p.isGit);
  if (committed.some((f) => f !== '.env')) {
    return fail(`${committed.join(', ')} is committed`, 'git rm --cached it and rotate any secrets it held', committed);
  }
  const missing = locals.filter((f) => !ignored.has(f));
  if (missing.length) return fail(`${missing.join(', ')} not gitignored: per-worktree ports and DB names would get committed`, 'add `.env*.local` to .gitignore');
  if (!ignored.has('.env')) {
    const why = committed.length ? '.env is committed' : '.env is not gitignored';
    return warn(`${why}; Fredrin writes .env in every worktree from .env.example`, 'add `.env` to .gitignore and keep defaults in .env.example');
  }
  return pass('.env and .env*.local are gitignored');
}

/** One pass over package scripts and config/code files for hardcoded ports and databases. */
export function scanHardcoded(p) {
  const ports = [];
  const dbs = [];
  let usesEnv = false;
  for (const { file, json } of p.packages) {
    for (const [name, cmd] of Object.entries(json.scripts || {})) {
      const where = `${file} scripts.${name}`;
      const port = cmd.match(/(?:^|\s)(?:-p|--port)[=\s]+(\d{2,5})\b|\bPORT=(\d{2,5})\b|localhost:(\d{2,5})/);
      if (port) ports.push(`${where}: port ${port[1] || port[2] || port[3]}`);
      if (DB_URL.test(cmd)) dbs.push(`${where}: database URL`);
    }
  }
  for (const file of p.files) {
    if (!CODE_FILE.test(file) || NOT_APP_CODE.test(file) || path.basename(file) === 'package.json') continue;
    const text = p.read(file);
    if (!text || text.length > 200_000) continue;
    if (/process\.env|import\.meta\.env|ENV\[|ENV\.fetch|os\.environ|getenv|env\(/.test(text)) usesEnv = true;
    const url = text.match(DB_URL);
    if (url && !/[${<]/.test(url[0])) dbs.push(`${file}: ${url[0].replace(/\/\/[^@/]*@/, '//***@')}`);
    const listen = text.match(/\.listen\(\s*(\d{2,5})\s*[,)]/);
    if (listen) ports.push(`${file}: listen(${listen[1]})`);
    const configUrl = /(^|\/)[\w.-]*config\.[cm]?[jt]s$/.test(file) && text.match(/localhost:(\d{2,5})/);
    if (configUrl) ports.push(`${file}: localhost:${configUrl[1]}`);
    if (file.endsWith('config/database.yml') && !/sqlite/.test(text) && !/ENV/.test(text)) dbs.push(`${file}: fixed database names, no ENV`);
    if (file.endsWith('settings.py') && /'NAME':\s*['"]\w/.test(text) && !/environ|getenv|dj_database_url|env\(/.test(text)) dbs.push(`${file}: fixed DATABASES NAME`);
  }
  return { ports, dbs, usesEnv: usesEnv || p.files.some((f) => f.startsWith('.env')) };
}

export function checkHardcoded(p, scan) {
  const details = [...scan.dbs, ...scan.ports].slice(0, 8);
  const fix = 'read PORT and DATABASE_URL from the environment; `init` writes per-worktree values to .env.local';
  if (scan.dbs.length) return fail(`${scan.dbs.length} hardcoded database name/URL: every worktree hits the same database`, fix, details);
  if (scan.ports.length) return warn(`${scan.ports.length} hardcoded port${scan.ports.length > 1 ? 's' : ''}: parallel dev servers will hit EADDRINUSE`, fix, details);
  return pass('no hardcoded ports or database URLs found');
}

export function checkTestScript(p) {
  const root = p.packages.find((pkg) => pkg.file === 'package.json');
  const isReal = (cmd) => cmd && !/no test specified/.test(cmd);
  if (root && isReal(root.json.scripts?.test)) return pass(`test script: ${root.json.scripts.test}`);
  const nested = p.packages.filter((pkg) => isReal(pkg.json.scripts?.test));
  if (nested.length) return warn(`only workspace packages have a test script (${nested[0].file})`, 'add a root "test" script so Workers and CI have one command');
  const testFiles = p.files.some((f) => /(^|\/)(test|tests|spec)\/|(^|\/)tests?\.py$|_test\.py$|test_\w+\.py$/.test(f));
  if (!p.stack.node && (testFiles || /^test:/m.test(p.read('Makefile') || ''))) return pass('test suite found');
  return fail('no test command: a Worker cannot verify its own change', p.stack.node ? 'add a "test" script to package.json' : 'add a test suite and document the command in AGENTS.md');
}

export function checkCI(p) {
  const workflows = p.files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  if (workflows.length) {
    const texts = workflows.map(p.read).join('\n');
    if (!/pull_request/.test(texts)) return warn('GitHub workflows never run on pull_request, so PR cards show no checks', 'add `pull_request:` to the workflow triggers');
    if (!/\btest\b/i.test(texts)) return warn('CI runs on PRs but never runs tests', 'add a test step so Fredrin\'s merge-safety score has a real signal');
    return pass(`GitHub Actions runs on pull requests (${workflows.length} workflow${workflows.length > 1 ? 's' : ''})`);
  }
  const other = ['.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml', 'bitbucket-pipelines.yml', 'Jenkinsfile', '.buildkite/pipeline.yml'].find(p.has);
  if (other) return pass(`CI found (${other}); make sure it reports status checks to GitHub`);
  return warn('no CI: Fredrin\'s merge-safety score and Fix CI have no checks to use', `${INIT} --ci adds a minimal GitHub Actions workflow`);
}

export function checkLockfile(p) {
  const node = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'].filter(p.has);
  if (node.length > 1) return warn(`${node.length} lockfiles (${node.join(', ')}): Workers may pick the wrong package manager`, 'delete the lockfiles of package managers you do not use');
  const hasDeps = p.packages.some(({ json }) => Object.keys({ ...json.dependencies, ...json.devDependencies }).length);
  if (p.has('package.json') && !node.length && hasDeps) return fail('package.json without a lockfile: every worktree may resolve different versions', 'commit the lockfile your package manager writes');
  if (p.has('Gemfile') && !p.has('Gemfile.lock')) return fail('Gemfile without Gemfile.lock', 'run bundle install and commit Gemfile.lock');
  const py = ['poetry.lock', 'uv.lock', 'Pipfile.lock', 'pdm.lock', 'requirements.txt'].find(p.has);
  if ((p.has('pyproject.toml') || p.has('Pipfile')) && !py) return warn('Python project without a lockfile', 'commit poetry.lock, uv.lock or a pinned requirements.txt');
  const found = [...node, p.has('Gemfile.lock') && 'Gemfile.lock', py].filter(Boolean);
  return pass(found.length ? `lockfile: ${found.join(', ')}` : 'no dependencies, nothing to lock');
}

export const CHECKS = [
  { id: 'agents-file', title: 'AGENTS.md / CLAUDE.md', weight: 20, run: checkAgentsFile },
  { id: 'worktree-instructions', title: 'Worktree instructions', weight: 5, run: checkWorktreeInstructions },
  { id: 'setup-script', title: '.fredrin/setup.sh', weight: 15, run: checkSetupScript },
  { id: 'env-example', title: '.env.example', weight: 10, run: checkEnvExample },
  { id: 'gitignore', title: 'Env files gitignored', weight: 10, run: checkGitignore },
  { id: 'hardcoded', title: 'Hardcoded ports / DBs', weight: 15, run: checkHardcoded },
  { id: 'test-script', title: 'Test command', weight: 10, run: checkTestScript },
  { id: 'ci', title: 'CI checks', weight: 10, run: checkCI },
  { id: 'lockfile', title: 'Lockfile', weight: 5, run: checkLockfile },
];
