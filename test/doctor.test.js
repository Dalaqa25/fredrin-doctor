import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { doctor } from '../src/doctor.js';
import { init } from '../src/init.js';
import { CLI, tmpRepo } from './helpers.js';

const byId = (result) => Object.fromEntries(result.checks.map((c) => [c.id, c]));

test('a well-prepared Next.js + Prisma repo scores 100', () => {
  const result = doctor(tmpRepo('good'));
  assert.equal(result.stack.label, 'Next.js + Prisma (npm)');
  assert.deepEqual(result.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}: ${c.message}`), []);
  assert.equal(result.score, 100);
  assert.equal(result.grade, 'ready');
});

test('a bare repo with hardcoded port and database fails the key checks', () => {
  const result = doctor(tmpRepo('bad'));
  const checks = byId(result);
  for (const id of ['agents-file', 'setup-script', 'env-example', 'gitignore', 'hardcoded', 'test-script', 'lockfile']) {
    assert.equal(checks[id].status, 'fail', id);
  }
  assert.equal(checks.ci.status, 'warn');
  assert.match(checks.ci.message, /merge-safety score/);
  assert.ok(checks.hardcoded.details.some((d) => d.includes('schema.prisma') && d.includes('***@')), 'credentials are masked');
  assert.ok(checks.hardcoded.details.some((d) => d.includes('scripts.dev: port 3000')));
  assert.ok(checks.hardcoded.details.some((d) => d.includes('listen(3000)')));
  assert.ok(result.score <= 10, `score ${result.score}`);
  assert.equal(result.grade, 'not ready');
});

test('every non-passing check carries a one-line fix', () => {
  for (const fixture of ['good', 'bad']) {
    for (const check of doctor(tmpRepo(fixture)).checks) {
      assert.ok(['pass', 'warn', 'fail'].includes(check.status));
      if (check.status !== 'pass') assert.ok(check.fix && !check.fix.includes('\n'), check.id);
    }
  }
});

test('setup.sh heuristics catch bash-isms, hash ports and unguarded installs', () => {
  const repo = tmpRepo('good');
  fs.writeFileSync(path.join(repo, '.fredrin/setup.sh'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'sum=$(printf %s "$PWD" | cksum | cut -d " " -f 1)',
    'echo "PORT=$((3100 + sum % 800))" >> .env.local',
    'npm ci',
    'npx prisma migrate dev',
  ].join('\n'));
  const check = byId(doctor(repo))['setup-script'];
  assert.equal(check.status, 'warn');
  const details = check.details.join('\n');
  for (const want of [/bash/, /pipefail/, /hash/, />>/, /reinstalls/, /--dependencies/, /migration/]) assert.match(details, want);
});

test('init fixes the bad repo without overwriting anything', () => {
  const repo = tmpRepo('bad');
  const before = doctor(repo).score;
  const first = init(repo, { ci: true });
  const created = first.actions.filter((a) => a.action === 'created').map((a) => a.file);
  assert.deepEqual(created.sort(), ['.fredrin/setup.sh', '.fredrin/worktree-env.mjs', '.github/workflows/ci.yml', 'AGENTS.md']);
  assert.ok(fs.statSync(path.join(repo, '.fredrin/setup.sh')).mode & 0o100);
  const after = byId(doctor(repo));
  assert.equal(after['setup-script'].status, 'pass', after['setup-script'].details.join('; '));
  assert.equal(after.gitignore.status, 'pass');
  assert.equal(after['worktree-instructions'].status, 'pass');
  assert.ok(doctor(repo).score > before + 30);

  fs.writeFileSync(path.join(repo, '.fredrin/setup.sh'), '# mine\n');
  const second = init(repo, { ci: true });
  assert.ok(second.actions.every((a) => a.action === 'skipped'), JSON.stringify(second.actions));
  assert.equal(fs.readFileSync(path.join(repo, '.fredrin/setup.sh'), 'utf8'), '# mine\n');
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').match(/\.env\*\.local/g).length, 1);

  init(repo, { force: true });
  assert.match(fs.readFileSync(path.join(repo, '.fredrin/setup.sh'), 'utf8'), /worktree-env\.mjs/);
});

test('generated setup.sh is valid POSIX sh for every stack', () => {
  for (const fixture of ['good', 'bad', null]) {
    const repo = tmpRepo(fixture);
    init(repo, { force: true });
    for (const shell of ['sh', 'dash'].filter((sh) => fs.existsSync(`/bin/${sh}`))) {
      execFileSync(shell, ['-n', path.join(repo, '.fredrin/setup.sh')]);
    }
  }
});

test('--json prints the same result the API returns', () => {
  const repo = tmpRepo('bad');
  const out = JSON.parse(execFileSync('node', [CLI, repo, '--json'], { encoding: 'utf8' }));
  assert.equal(out.score, doctor(repo).score);
  assert.equal(out.checks.length, 9);
});
