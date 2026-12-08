import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const CLI = path.join(ROOT, 'bin/fredrin-doctor.js');

export const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** A temp git repo with one commit, seeded from a fixture folder (or empty). */
export function tmpRepo(fixture) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fredrin-doctor-')));
  if (fixture) fs.cpSync(path.join(ROOT, 'test/fixtures', fixture), dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture');
  return dir;
}

export function addWorktree(repo, name) {
  const dir = path.join(path.dirname(repo), `${path.basename(repo)}-${name}`);
  git(repo, 'worktree', 'add', '-q', '-b', name, dir);
  return fs.realpathSync(dir);
}
