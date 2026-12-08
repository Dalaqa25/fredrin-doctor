import { CHECKS, scanHardcoded } from './checks.js';
import { loadProject } from './project.js';

const CREDIT = { pass: 1, warn: 0.5, fail: 0 };

export function grade(score) {
  return score >= 80 ? 'ready' : score >= 50 ? 'needs work' : 'not ready';
}

/** Run every check against a repository and score it 0-100. */
export function doctor(root) {
  const project = loadProject(root);
  const scan = scanHardcoded(project);
  const checks = CHECKS.map(({ id, title, weight, run }) => ({ id, title, weight, ...run(project, scan) }));
  const score = Math.round(checks.reduce((sum, c) => sum + c.weight * CREDIT[c.status], 0));
  return { path: project.root, stack: project.stack, score, grade: grade(score), checks };
}
