import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { cleanup } from '../src/cleanup.js';
import { allocate, readRegistry } from '../templates/worktree-env.mjs';
import { addWorktree, git, tmpRepo } from './helpers.js';

test('cleanup releases worktrees that are gone and only prints DB drop commands', async () => {
  const repo = tmpRepo();
  const commonDir = path.join(repo, '.git');
  const kept = addWorktree(repo, 'kept');
  const removed = addWorktree(repo, 'removed');
  const deleted = addWorktree(repo, 'deleted');
  for (const dir of [kept, removed, deleted]) await allocate(commonDir, dir, { db: `app_${path.basename(dir)}`, dbs: [`app_${path.basename(dir)}`] });
  await allocate(commonDir, '/nowhere/old-ticket', { dbs: [] });

  git(repo, 'worktree', 'remove', removed);
  fs.rmSync(deleted, { recursive: true }); // gone from disk, git still lists it as prunable

  const dry = await cleanup(repo, { dryRun: true });
  assert.deepEqual(dry.orphans.map((o) => o.worktree).sort(), [deleted, removed, '/nowhere/old-ticket'].sort());
  assert.equal(dry.released, 0);
  assert.equal(Object.keys(readRegistry(commonDir).worktrees).length, 4, 'dry run changes nothing');
  assert.ok(dry.orphans.find((o) => o.worktree === removed).drop[0].startsWith('dropdb --if-exists'));

  const real = await cleanup(kept, { dryRun: false }); // works from any worktree of the repo
  assert.equal(real.released, 3);
  assert.deepEqual(Object.keys(readRegistry(commonDir).worktrees), [kept]);
  assert.equal((await cleanup(repo)).orphans.length, 0);
});
