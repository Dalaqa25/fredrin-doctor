#!/bin/sh
set -eu
node .fredrin/worktree-env.mjs
if [ "${1:-}" = --dependencies ] || [ ! -d node_modules ]; then
  npm ci
fi
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local)" npx prisma migrate deploy
