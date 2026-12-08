# AGENTS.md

fredrin-doctor: a zero-dependency Node 18+ CLI, plain ESM, no build step.

## Run

- `node bin/fredrin-doctor.js [path]` (doctor), `init`, `cleanup --dry-run`.
- No install step: there are no dependencies. Keep it that way.

## Test

- `npm test` runs `node:test` over `test/*.test.js`. Fixtures live in `test/fixtures/`.

## Ports and env

- Nothing listens on a port. Tests allocate from 43100-43199 via `FREDRIN_PORT_RANGE`
  and create temp git repos, so they are safe to run in parallel worktrees.

## Where things live

- `src/checks.js`: every doctor check and its weight. One function per check.
- `templates/worktree-env.mjs`: the port registry and `.env.local` writer. It is copied
  verbatim into user repos, so it must stay standalone (Node built-ins only).
- `src/init.js`: generated `setup.sh`, AGENTS.md section and CI workflow.

## Traps

- Fredrin runs `.fredrin/setup.sh` with `sh`, not bash. Generated scripts must pass `sh -n`.
- Never print `.env` values: setup output lands in Fredrin's job log.
