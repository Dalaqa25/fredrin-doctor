import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { allocate, dbName, parseEnv, readRegistry, withDatabase } from '../templates/worktree-env.mjs';
import { init } from '../src/init.js';
import { addWorktree, git, tmpRepo } from './helpers.js';

const HELPER = new URL('../templates/worktree-env.mjs', import.meta.url).href;
const RANGE = { ...process.env, FREDRIN_PORT_RANGE: '43100-43199' };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fredrin-ports-'));
const run = promisify(execFile);

test('10 concurrent processes never get the same port', async () => {
  const commonDir = tmpDir();
  const script = `import { allocate } from '${HELPER}';
    const entry = await allocate(process.argv[1], process.argv[2]);
    console.log(entry.port);`;
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      run('node', ['--input-type=module', '-e', script, commonDir, `/work/ticket-${i}`], { env: RANGE })),
  );
  const ports = results.map((r) => Number(r.stdout.trim()));
  assert.equal(new Set(ports).size, 10, `duplicates in ${ports}`);
  const registry = readRegistry(commonDir);
  assert.equal(Object.keys(registry.worktrees).length, 10);
  assert.ok(!fs.existsSync(path.join(commonDir, 'fredrin-ports.lock')), 'lock released');
});

test('allocation is stable for the same worktree', async () => {
  const commonDir = tmpDir();
  const first = await allocate(commonDir, '/work/a');
  const again = await allocate(commonDir, '/work/a');
  const other = await allocate(commonDir, '/work/b');
  assert.equal(again.port, first.port);
  assert.notEqual(other.port, first.port);
});

test('a lock left by a dead process is taken over', async () => {
  const commonDir = tmpDir();
  const lock = path.join(commonDir, 'fredrin-ports.lock');
  fs.mkdirSync(lock);
  const dead = spawn('node', ['-e', '']);
  await new Promise((resolve) => dead.on('exit', resolve));
  fs.writeFileSync(path.join(lock, 'pid'), String(dead.pid));
  const entry = await allocate(commonDir, '/work/a');
  assert.ok(entry.port >= 3100);
});

test('a port held by another process is skipped', async () => {
  const server = net.createServer().listen(43150);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const script = `import { allocate } from '${HELPER}';
      console.log((await allocate(process.argv[1], '/work/a')).port);`;
    const env = { ...process.env, FREDRIN_PORT_RANGE: '43150-43151' };
    const { stdout } = await run('node', ['--input-type=module', '-e', script, tmpDir()], { env });
    assert.equal(stdout.trim(), '43151');
  } finally {
    server.close();
  }
});

test('database names are unique per path and URLs keep their credentials', () => {
  assert.notEqual(dbName('My App', '/a/feature-x'), dbName('My App', '/b/feature-x'));
  assert.match(dbName('My App', '/a/feature-x'), /^my_app_feature_x_[0-9a-f]{6}$/);
  assert.equal(withDatabase('postgresql://u:p@localhost:5432/app?schema=public', 'app_x'), 'postgresql://u:p@localhost:5432/app_x?schema=public');
  assert.equal(withDatabase('postgresql://u:p@db.neon.tech/app', 'app_x'), null, 'remote databases stay shared');
  assert.equal(withDatabase('file:./dev.db', 'app_x'), null);
});

test('setup.sh gives two real worktrees their own port, database and app URL', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.env.example'), [
    'DATABASE_URL=postgresql://postgres:secret@localhost:5432/shop',
    'TEST_DATABASE_URL=postgresql://postgres:secret@localhost:5432/shop_test',
    'NEXTAUTH_URL=http://localhost:3000',
    'API_URL=http://localhost:8000',
    'APP_URL=http://localhost:4002',
    'STRIPE_KEY=sk_test_123',
  ].join('\n'));
  init(repo); // generic stack, so setup.sh installs nothing
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "scripts": { "dev": "next dev -p 4002" } }');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'setup');

  const envs = ['one', 'two'].map((name) => {
    const dir = addWorktree(repo, name);
    const out = execFileSync('sh', ['.fredrin/setup.sh'], { cwd: dir, env: RANGE, encoding: 'utf8' });
    assert.doesNotMatch(out, /secret|sk_test/, 'never prints values');
    execFileSync('sh', ['.fredrin/setup.sh'], { cwd: dir, env: RANGE }); // re-run is safe
    return parseEnv(fs.readFileSync(path.join(dir, '.env.local'), 'utf8'));
  });

  assert.notEqual(envs[0].PORT, envs[1].PORT);
  assert.notEqual(envs[0].WORKTREE_DB_NAME, envs[1].WORKTREE_DB_NAME);
  for (const env of envs) {
    assert.equal(env.DATABASE_URL, `postgresql://postgres:secret@localhost:5432/${env.WORKTREE_DB_NAME}`);
    assert.equal(env.TEST_DATABASE_URL, `postgresql://postgres:secret@localhost:5432/${env.WORKTREE_DB_NAME}_test`);
    assert.equal(env.NEXTAUTH_URL, `http://localhost:${env.PORT}`);
    assert.equal(env.APP_URL, `http://localhost:${env.PORT}`, 'port pinned in the dev script counts as the app port');
    assert.equal(env.API_URL, 'http://localhost:8000', 'other services keep their port');
    assert.equal(env.STRIPE_KEY, 'sk_test_123');
  }
  assert.ok(!fs.existsSync(path.join(repo, '.env.local')), 'main checkout untouched');
  assert.equal(Object.keys(readRegistry(path.join(repo, '.git')).worktrees).length, 2);
});
