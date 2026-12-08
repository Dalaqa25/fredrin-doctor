#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cleanup } from '../src/cleanup.js';
import { doctor } from '../src/doctor.js';
import { init } from '../src/init.js';
import { c, renderReport } from '../src/report.js';

const HELP = `fredrin-doctor: is this repo ready for parallel Fredrin Workers?

Usage
  npx fredrin-doctor [path]            score agent-readiness 0-100 (default command)
  npx fredrin-doctor init [path]       write .fredrin/setup.sh + worktree-env helper
  npx fredrin-doctor cleanup [path]    release ports of worktrees that no longer exist

Options
  --json       machine-readable output
  --force      init: overwrite existing files
  --ci         init: also add a minimal GitHub Actions workflow
  --dry-run    cleanup: only list what would be released
  -h, --help   -v, --version
`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    force: { type: 'boolean' },
    ci: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

const COMMANDS = ['doctor', 'init', 'cleanup'];
const [cmd, target = '.'] = COMMANDS.includes(positionals[0]) ? positionals : ['doctor', ...positionals];
const print = (value, human) => console.log(opts.json ? JSON.stringify(value, null, 2) : human());

async function main() {
  if (opts.help) return console.log(HELP);
  if (opts.version) return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);

  if (cmd === 'doctor') {
    const result = doctor(target);
    return print(result, () => renderReport(result));
  }

  if (cmd === 'init') {
    const before = doctor(target).score;
    const result = { ...init(target, { force: opts.force, ci: opts.ci }), scoreBefore: before, scoreAfter: doctor(target).score };
    return print(result, () => [
      `${c.bold('fredrin-doctor init')}  ${result.path}  (${result.stack.label})`,
      ...result.actions.map((a) => `  ${(a.action === 'skipped' ? c.dim : c.green)(a.action.padEnd(11))} ${a.file}${a.note ? c.dim(`  ${a.note}`) : ''}`),
      `\nagent-readiness ${before} -> ${result.scoreAfter}. Next: commit .fredrin/, then run \`sh .fredrin/setup.sh\` in a worktree.`,
    ].join('\n'));
  }

  const result = await cleanup(target, { dryRun: opts['dry-run'] });
  print(result, () => {
    if (!result.orphans.length) return 'No orphaned worktrees in the port registry.';
    const verb = result.dryRun ? 'would release' : 'released';
    return [
      `${result.orphans.length} orphaned worktree${result.orphans.length > 1 ? 's' : ''} (${verb}):`,
      ...result.orphans.map((o) => `  port ${o.port}  ${o.worktree}`),
      ...(result.orphans.some((o) => o.drop.length)
        ? ['\nDatabases are never dropped for you. Review, then run:', ...result.orphans.flatMap((o) => o.drop.map((d) => `  ${d}`))]
        : []),
      result.dryRun ? c.dim('\nDry run: nothing changed. Re-run without --dry-run to release.') : '',
    ].join('\n');
  });
}

main().catch((err) => {
  console.error(`fredrin-doctor: ${err.message}`);
  process.exit(1);
});
