// Loads what the checks need to know about a repository: its files, git state and stack.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.turbo', '.vercel', 'dist', 'build', 'out', 'coverage',
  'vendor', 'venv', '.venv', '__pycache__', 'tmp', 'log', 'public', 'storage',
]);
const NOT_THE_APP = /(^|\/)(tests?|fixtures?|examples?)\//; // sample projects inside the repo
const MAX_DEPTH = 4;
const MAX_FILES = 5000;

function walk(root) {
  const files = [];
  const visit = (dir, depth) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (files.length >= MAX_FILES) return;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && depth < MAX_DEPTH) visit(rel, depth + 1);
      } else {
        files.push(rel);
      }
    }
  };
  visit('', 0);
  return files;
}

export function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  return { code: res.status, stdout: (res.stdout || '').trim() };
}

export function loadProject(root) {
  root = path.resolve(root);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a directory: ${root}`);
  const files = walk(root);
  const fileSet = new Set(files);
  const has = (rel) => fileSet.has(rel);
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      return null;
    }
  };
  const isGit = run('git', ['rev-parse', '--is-inside-work-tree'], root).stdout === 'true';
  const tracked = isGit ? new Set(run('git', ['ls-files'], root).stdout.split('\n')) : new Set(files);

  const packages = files
    .filter((f) => path.basename(f) === 'package.json' && !NOT_THE_APP.test(f))
    .map((file) => {
      try {
        return { file, json: JSON.parse(read(file)) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const project = { root, files, has, read, isGit, tracked, packages };
  project.stack = detectStack(project);
  return project;
}

export function detectStack({ has, read, files, packages }) {
  const deps = new Set(packages.flatMap(({ json }) => Object.keys({ ...json.dependencies, ...json.devDependencies })));
  const packageManager = has('pnpm-lock.yaml') ? 'pnpm'
    : has('yarn.lock') ? 'yarn'
    : has('bun.lockb') || has('bun.lock') ? 'bun'
    : has('package.json') ? 'npm' : null;
  const prisma = deps.has('prisma') || deps.has('@prisma/client') || files.some((f) => f.endsWith('.prisma') && !NOT_THE_APP.test(f));

  let kind = 'generic';
  if (has('manage.py')) kind = 'django';
  else if (has('Gemfile') && (has('config/application.rb') || /['"]rails['"]/.test(read('Gemfile')))) kind = 'rails';
  else if (deps.has('next')) kind = 'next';
  else if (has('package.json')) kind = 'node';
  else if (has('pyproject.toml') || has('requirements.txt')) kind = 'python';

  const names = { next: 'Next.js', node: 'Node', rails: 'Rails', django: 'Django', python: 'Python', generic: 'generic' };
  const label = [names[kind], prisma && 'Prisma'].filter(Boolean).join(' + ') + (packageManager ? ` (${packageManager})` : '');
  return { kind, prisma, packageManager, label, node: Boolean(packageManager) };
}
