#!/usr/bin/env bash
# Context-integration runtime e2e (test-placement.md, Phase 3b) — RUN the emitted
# per-context integration test for one backend against a real Postgres.
#
# Generates the `shop.ddd` fixture for the given backend's platform, then invokes
# that backend's NATIVE test runner over the emitted `*IntegrationTest*` file so
# the create → operation (mutate + persist) → find (read back) round-trip
# actually executes end-to-end.  This is the tier the per-PR compile gates are
# structurally blind to: `tsc --noEmit` / `mix compile` / `gradle testClasses`
# prove the test compiles, not that it round-trips through the DB.
#
# The node leg also runs `gated.ddd`: a generated test acts through the gated functions,
# as the user it names (D-GATED-WRITES), and `blocks.ddd`: a reaction it starts enters
# another tenant.  It runs every fixture on both persistence adapters.
#
# Usage:   scripts/context-integration-e2e.sh <node|python|dotnet|java|elixir>
# Env:     PG_HOST (default 127.0.0.1), PG_PORT (default 5432) — the Postgres the
#          URL-driven backends read; the elixir leg uses config/test.exs
#          (localhost:5432) + `mix ecto.create`, so it needs Postgres on 5432.
set -euo pipefail

BACKEND="${1:?usage: context-integration-e2e.sh <backend>}"
PG_HOST="${PG_HOST:-127.0.0.1}"
PG_PORT="${PG_PORT:-5432}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURE="$REPO_ROOT/test/e2e/fixtures/context-integration/shop.ddd"

OUT="$(mktemp -d)/proj"
DDD="$(mktemp).ddd"
# Swap the deployable platform for this backend; everything else is neutral.
# An elixir deployable renders a LiveView ui, so it names its design pack.
DESIGN=""
if [ "$BACKEND" = "elixir" ]; then DESIGN=" design: coreComponents"; fi
sed "s/platform: node/platform: ${BACKEND}${DESIGN}/" "$FIXTURE" > "$DDD"
node "$REPO_ROOT/bin/cli.js" generate system "$DDD" -o "$OUT"
APP="$OUT/api"
cd "$APP"

libpq_url="postgres://postgres:postgres@${PG_HOST}:${PG_PORT}/app"

case "$BACKEND" in
  node)
    npm install
    TEST_DATABASE_URL="$libpq_url" npx vitest run test/ordering.integration.test.ts
    # `gated.ddd`: the tests run as their own user, through the gated functions.  Then each
    # fixture on MikroORM, whose connection, runner and transaction the emitted test
    # spells apart.  Each project has its own database, because each migrates the one it
    # is given.
    node_suite() { # <fixture> <persistence> <context> <database>
      local ddd proj
      ddd="$(mktemp).ddd"
      proj="$(mktemp -d)/proj"
      sed "s/platform: node/platform: node { persistence: $2 }/" "$(dirname "$FIXTURE")/$1.ddd" > "$ddd"
      node "$REPO_ROOT/bin/cli.js" generate system "$ddd" -o "$proj"
      cd "$proj/api"
      npm install
      npx tsc --noEmit -p .
      DATABASE_URL="$libpq_url" node -e '
        const { Client } = require("pg");
        const name = process.argv[1];
        (async () => {
          const c = new Client({ connectionString: process.env.DATABASE_URL });
          await c.connect();
          await c.query(`DROP DATABASE IF EXISTS ${name}`);
          await c.query(`CREATE DATABASE ${name}`);
          await c.end();
        })();' "$4"
      TEST_DATABASE_URL="${libpq_url%/app}/$4" npx vitest run "test/$3.integration.test.ts"
    }
    node_suite gated drizzle till gated
    node_suite gated mikroorm till gated_mikro
    node_suite shop mikroorm ordering shop_mikro
    node_suite blocks drizzle people blocks
    node_suite blocks mikroorm people blocks_mikro
    ;;
  python)
    uv sync
    TEST_DATABASE_URL="postgresql+asyncpg://postgres:postgres@${PG_HOST}:${PG_PORT}/app" \
      uv run pytest tests/test_ordering_integration.py
    ;;
  dotnet)
    # ConnString() converts the libpq URL to an Npgsql keyword string.
    TEST_DATABASE_URL="$libpq_url" dotnet test Tests/Api.Tests/Api.Tests.csproj
    ;;
  java)
    # @DynamicPropertySource parses TEST_DATABASE_URL into spring.datasource.*.
    TEST_DATABASE_URL="$libpq_url" gradle --no-daemon test
    ;;
  elixir)
    # config/test.exs drives the datasource (localhost:5432, DB api_test); the
    # sandbox rolls back per test after `mix ecto.create && mix ecto.migrate`.
    # The Hex/rebar INSTALL retries too — shell twin of `mixLocalInstall()`.
    # One un-retried `builds.hex.pm/installs/hex.csv` fetch per run cost the
    # pairwise elixir leg 17 of 25 cases under concurrent load.
    mix local.hex --force >/dev/null \
      || { echo "loom-retry: mix local.hex failed, attempt 2 of 3 after 5s";  sleep 5;  mix local.hex --force >/dev/null; } \
      || { echo "loom-retry: mix local.hex failed, attempt 3 of 3 after 20s"; sleep 20; mix local.hex --force >/dev/null; }
    mix local.rebar --force >/dev/null \
      || { echo "loom-retry: mix local.rebar failed, attempt 2 of 3 after 5s";  sleep 5;  mix local.rebar --force >/dev/null; } \
      || { echo "loom-retry: mix local.rebar failed, attempt 3 of 3 after 20s"; sleep 20; mix local.rebar --force >/dev/null; }
    # Bounded retry on the hex FETCH only — hex.pm's transient 500s
    # ("Package fetch failed and no cached copy available") have killed whole
    # CI cells.  Everything below it must keep failing fast.  Shell twin of
    # test/e2e/support/mix-retry.ts.
    mix deps.get \
      || { echo "loom-retry: mix deps.get failed, attempt 2 of 3 after 5s";  sleep 5;  mix deps.get; } \
      || { echo "loom-retry: mix deps.get failed, attempt 3 of 3 after 20s"; sleep 20; mix deps.get; }
    MIX_ENV=test mix ecto.create
    MIX_ENV=test mix ecto.migrate
    MIX_ENV=test mix test test/ordering_integration_test.exs
    ;;
  *)
    echo "unknown backend: $BACKEND" >&2
    exit 2
    ;;
esac
