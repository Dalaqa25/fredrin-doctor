# AGENTS.md

## Run

- `npm ci`, then `npm run dev`

## Test

- `npm test`

## Ports and env

- The dev server reads `PORT`. Secrets live in `.env.local`, see `.env.example`.

## Parallel worktrees

If `.env.local` is missing, run `sh .fredrin/setup.sh` from the worktree root.
