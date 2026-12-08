// Terminal rendering. Colors only on a TTY, and never when NO_COLOR is set.
import path from 'node:path';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
export const c = { green: paint(32), yellow: paint(33), red: paint(31), dim: paint(2), bold: paint(1) };

const STYLE = {
  pass: { icon: '✓', color: c.green },
  warn: { icon: '!', color: c.yellow },
  fail: { icon: '✗', color: c.red },
};

export function renderReport(result) {
  const relative = path.relative(process.cwd(), result.path);
  const shown = relative.startsWith('..') ? result.path : relative || '.';
  const out = ['', `${c.bold('fredrin-doctor')}  ${shown}`, `${c.dim('stack')}  ${result.stack.label}`, ''];
  const width = Math.max(...result.checks.map((check) => check.title.length));
  for (const check of result.checks) {
    const { icon, color } = STYLE[check.status];
    out.push(` ${color(`${icon} ${check.status}`)}  ${check.title.padEnd(width)}  ${check.message}`);
    const indent = ' '.repeat(width + 11);
    for (const detail of check.details) out.push(c.dim(`${indent}- ${detail}`));
    if (check.fix) out.push(`${indent}${c.dim('fix:')} ${check.fix}`);
  }
  const filled = Math.round(result.score / 5);
  const color = result.score >= 80 ? c.green : result.score >= 50 ? c.yellow : c.red;
  const counts = ['pass', 'warn', 'fail'].map((s) => `${result.checks.filter((x) => x.status === s).length} ${s}`).join(', ');
  out.push('', ` ${c.bold('agent-readiness')}  ${color(`${result.score}/100`)}  ${color('#'.repeat(filled))}${c.dim('-'.repeat(20 - filled))}  ${color(result.grade)}`);
  out.push(c.dim(` ${counts}`), '');
  return out.join('\n');
}
