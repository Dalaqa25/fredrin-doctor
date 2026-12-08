# fredrin-doctor

Is your repo ready for parallel [Fredrin](https://fredrin.com) Workers? `fredrin-doctor` scores it
from 0 to 100, tells you what to fix, and gives every git worktree its own port and database.

```sh
npx fredrin-doctor            # score the current repo
npx fredrin-doctor init --ci  # write .fredrin/setup.sh, the worktree helper and a CI workflow
npx fredrin-doctor cleanup --dry-run
```

Node 18+, plain ESM, zero dependencies, no build step.

## Why

Fredrin runs each ticket's Worker in its own git worktree. Its docs are candid about what that
does not cover ([Parallel worktrees](https://fredrin.com/docs/parallel-worktrees),
[Troubleshooting](https://fredrin.com/docs/troubleshooting)):

| Gap in Fredrin's docs | What fredrin-doctor does |
|---|---|
| A worktree "gives each ticket its own files, but not its own database or port" | `init` writes a `.fredrin/setup.sh` that sets `PORT` and per-worktree DB names in `.env.local` |
| With hash-derived ports, "two worktrees can occasionally land on the same port" | Ports come from a registry in `$(git rev-parse --git-common-dir)/fredrin-ports.json`, edited under an atomic `mkdir` lock, so a collision cannot happen. Ports already in use are skipped. |
| The desktop app does not run `.fredrin/setup.sh` | `init` adds a "Parallel worktrees" section to AGENTS.md telling Workers to run it |
| A failed setup does not block the Worker | `doctor` flags setup scripts that are unsafe to re-run, or that break under `sh` (Fredrin runs `sh .fredrin/setup.sh`, which is dash on Ubuntu) |
| Nothing drops databases for you | `cleanup` releases the ports of deleted worktrees and prints the `dropdb` commands. It never runs them. |
| The merge-safety score needs CI checks | `doctor` warns when there is no CI or no `pull_request` trigger. `init --ci` adds a minimal workflow. |

## `doctor` (default)

Detects the stack (Next.js/Node, Prisma, Rails, Django, generic) and runs 9 weighted checks.
A pass earns the full weight, a warn earns half and a fail earns nothing.

| Check | Weight | What it looks for |
|---|---|---|
| AGENTS.md / CLAUDE.md | 20 | exists, with run, test and ports/env sections |
| Worktree instructions | 5 | agent instructions mention worktrees or `.fredrin/setup.sh` |
| `.fredrin/setup.sh` | 15 | exists. Flags bash syntax, `pipefail`, hash-derived ports, `>>` appends, unguarded installs, `db:create`/`migrate dev`, and no `set -e` or `--dependencies` |
| `.env.example` | 10 | committed, because Fredrin copies it to `.env` in new worktrees |
| Env files gitignored | 10 | `.env` and `.env*.local` are ignored and not committed |
| Hardcoded ports / DBs | 15 | `-p 3000` in scripts, `listen(3000)`, literal DB URLs, fixed `database.yml`/`settings.py` names |
| Test command | 10 | a real `test` script (not npm's placeholder) or a test suite |
| CI checks | 10 | GitHub Actions runs tests on `pull_request` |
| Lockfile | 5 | exactly one lockfile |

Repos with no dev server and no database pass the setup and worktree checks, because there is
nothing to isolate. `--json` prints the same result as JSON for scripts and CI.

## `init`

Writes these files and never overwrites an existing one without `--force`:

- **`.fredrin/setup.sh`**: POSIX sh, idempotent, and stack-aware. For Node it installs only when
  `node_modules` is missing or Fredrin passes `--dependencies`. Prisma gets `migrate deploy` with
  the URLs passed inline, Rails gets `db:prepare`, and Django creates its database if needed.
- **`.fredrin/worktree-env.mjs`**: a standalone helper, adapted from an earlier `worktree-env.mjs` prototype. It:
  - allocates the port from the locked registry
  - starts `.env.local` from the main checkout's (where the real secrets live) or from `.env.example`
  - points local `DATABASE_URL`/`TEST_DATABASE_URL`/`DIRECT_URL` at `<app>_<worktree>_<hash>`, and leaves remote databases shared
  - moves app URLs such as `NEXTAUTH_URL` to the new port
  - prints variable names, never values, because setup output lands in Fredrin's job log
- **`.gitignore`**: appends `.env*.local` (and `.env`) if they are missing.
- **AGENTS.md**: appends the "Parallel worktrees" section, or creates a starter file.
- **`.github/workflows/ci.yml`**: written with `--ci`, only if the repo has no workflows yet.

Environment knobs: `FREDRIN_PORT_RANGE` (default `3100-3899`, Fredrin's range), `FREDRIN_APP`, and
`FREDRIN_DB_REWRITE=all` to rewrite non-local database URLs too.

## `cleanup`

Compares the registry with `git worktree list --porcelain`. Entries whose worktree is gone are
listed (`--dry-run`) or released. Databases are never dropped. Instead you get commands to review:

```
1 orphaned worktree (would release):
  port 43301  /work/shop-ticket-142

Databases are never dropped for you. Review, then run:
  dropdb --if-exists "shop_ticket_142_094db6"
```

## Sample output

From [`reports/`](reports/), run on three public repos (shallow clones, December 2026):

| Repo | Score | Top findings |
|---|---|---|
| [jaequery/sqrap](https://github.com/jaequery/sqrap) | 58 | no setup.sh, no test command, no CI; AGENTS.md has no test section or worktree notes |
| [shadcn-ui/taxonomy](https://github.com/shadcn-ui/taxonomy) | 45 | no AGENTS.md, no setup.sh, no tests, no CI |
| [boxyhq/saas-starter-kit](https://github.com/boxyhq/saas-starter-kit) | 53 | no AGENTS.md or setup.sh; port 4002 pinned in `dev`, `start` and Playwright config |

```
fredrin-doctor  saas-starter-kit
stack  Next.js + Prisma (npm)

 ✗ fail  AGENTS.md / CLAUDE.md  no AGENTS.md or CLAUDE.md: every Worker starts blind
                                fix: npx fredrin-doctor init writes an AGENTS.md with run, test and port sections
 ✗ fail  Worktree instructions  no agent instructions to tell Workers about worktrees
                                fix: npx fredrin-doctor init adds a "Parallel worktrees" section
 ✗ fail  .fredrin/setup.sh      no .fredrin/setup.sh: new worktrees share one port and one database
                                fix: npx fredrin-doctor init generates one with a locked port registry
 ✓ pass  .env.example           .env.example is committed (Fredrin copies it to .env in new worktrees)
 ✓ pass  Env files gitignored   .env and .env*.local are gitignored
 ! warn  Hardcoded ports / DBs  3 hardcoded ports: parallel dev servers will hit EADDRINUSE
                                - package.json scripts.dev: port 4002
                                - package.json scripts.start: port 4002
                                - playwright.config.ts: localhost:4002
                                fix: read PORT and DATABASE_URL from the environment; `init` writes per-worktree values to .env.local
 ✓ pass  Test command           test script: jest
 ✓ pass  CI checks              GitHub Actions runs on pull requests (1 workflow)
 ✓ pass  Lockfile               lockfile: package-lock.json

 agent-readiness  53/100  ###########---------  needs work
 5 pass, 1 warn, 3 fail
```

After `init`, saas-starter-kit scores 93. Three worktrees got ports 43300, 43301 and 43302, each
with its own database name in `DATABASE_URL` (same credentials and host). `NEXTAUTH_URL` and
`APP_URL` moved to the new ports too.

## Development

```sh
npm test   # node:test: fixture scoring, 10 concurrent allocators, real worktrees, cleanup
```

MIT licensed. Not affiliated with Fredrin.
