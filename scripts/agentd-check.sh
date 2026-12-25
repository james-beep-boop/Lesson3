#!/usr/bin/env bash
#
# The check agentd runs after each coder round: `check_cmd = "scripts/agentd-check.sh"` under
# `[repos.lesson3]` in ~/.agentd/config.toml. Nothing else calls it.
#
# It runs lint, the type check and the unit tests, as the agentd check always has. When agentd gives
# the check its own Postgres (`coder_postgres`, sets AGENTD_DATABASE_URL and PGHOST) it also runs the
# integration tests against that database. Without the database it stops after the three checks.
set -euo pipefail

# Run from the repo root, whatever folder agentd or a person started it in.
cd "$(dirname "${BASH_SOURCE[0]}")/.."

scripts/in-deps.sh npm run lint
scripts/in-deps.sh npx tsc --noEmit -p tsconfig.json
scripts/in-deps.sh --network none -- npm run test:unit

if [ -z "${AGENTD_DATABASE_URL:-}" ]; then
  exit 0
fi

# agentd's database is a Unix socket in the folder $PGHOST. The container gets that folder at the
# same path, so a URL that names it (`?host=`) reaches the socket. The container needs no network.
rc=0
start=$SECONDS
scripts/in-deps.sh --network none -e AGENTD_DATABASE_URL -v "$PGHOST:$PGHOST" -- npm run test:int || rc=$?
echo "agentd-check: test:int took $((SECONDS - start)) s (agentd's database)"
exit "$rc"
