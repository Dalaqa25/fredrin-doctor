// `cleanup`: release registry entries whose worktree is gone. Databases are never dropped;
// the commands are printed so a person can decide (Fredrin does not drop them either).
import fs from 'node:fs';
import { gitContext, readRegistry, release } from '../templates/worktree-env.mjs';
import { run } from './project.js';

function liveWorktrees(root) {
  // A worktree git still lists but whose folder is gone ("prunable") counts as orphaned.
  const live = new Set();
  for (const line of run('git', ['worktree', 'list', '--porcelain'], root).stdout.split('\n')) {
    const dir = line.startsWith('worktree ') && line.slice('worktree '.length);
    if (dir && fs.existsSync(dir)) live.add(fs.realpathSync(dir));
  }
  return live;
}

const dropCommands = (entry) => (entry.dbs || []).map((db) => `dropdb --if-exists "${db}"`);

export async function cleanup(root, { dryRun = false } = {}) {
  let commonDir;
  try {
    ({ commonDir } = gitContext(root));
  } catch {
    throw new Error(`not a git repository: ${root}`);
  }
  const live = liveWorktrees(root);
  const orphans = Object.entries(readRegistry(commonDir).worktrees)
    .filter(([worktree]) => !live.has(worktree))
    .map(([worktree, entry]) => ({ worktree, port: entry.port, dbs: entry.dbs || [], drop: dropCommands(entry) }));
  if (!dryRun && orphans.length) await release(commonDir, orphans.map((o) => o.worktree));
  return { registry: commonDir, dryRun, released: dryRun ? 0 : orphans.length, orphans };
}
