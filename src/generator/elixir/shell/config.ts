import { BOOT_DB_RETRY } from "../../_obs/boot-db-retry.js";
import { renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import type { EctoChain } from "../migrations-emit.js";

// ---------------------------------------------------------------------------
// Release shell files — the release env / server scripts and the
// `<App>.Release` migration task.  (The per-env `config/*.exs` files are
// emitted by `vanilla/shell-emit.ts`.)
// ---------------------------------------------------------------------------

export function renderRelEnv(appName: string): string {
  return `#!/bin/sh
# Auto-generated.

# Elixir release env — set env vars that differ between environments.
# Variables here override config/runtime.exs values.

# Uncomment to use a custom release name:
# export RELEASE_NAME="${appName}"
`;
}

export function renderRelServer(appName: string): string {
  // `#!/bin/sh` here is dash on Debian, which doesn't support
  // `pipefail`.  Drop that flag — `set -eu` is enough for a one-line
  // exec, and the path is rooted relative to the release directory
  // (which the Dockerfile copies into `/app/`, so the binary lives
  // at `/app/bin/<app>`, NOT `/app/<app>/bin/<app>`).
  //
  // Run pending Ecto migrations before booting the server.  The
  // per-backend database is created by the compose `db-init` SQL, but its
  // schema is empty on first boot — without this `eval` the server starts
  // against a tableless DB and every query 500s with `42P01 relation does
  // not exist`.  Mirrors the .NET backend's migrate-on-startup; the SQL
  // migrations under priv/repo/migrations ship inside the release.
  const migrate = `./bin/${appName} eval "${snakeToModule(appName)}.Release.migrate()"\n\n`;
  return `#!/bin/sh
# Auto-generated.
set -eu

${migrate}exec "./bin/${appName}" start
`;
}

/** Convert a snake_case OTP app name (`phoenix_api`) to its PascalCase
 *  module prefix (`PhoenixApi`) — local to keep `renderRelServer`'s single
 *  `appName` argument unchanged. */
function snakeToModule(appName: string): string {
  return appName
    .split("_")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
}

/** `lib/<app>/release.ex` — release task module.  `migrate/0` runs all
 *  pending Ecto migrations for every configured repo, chain by chain (the
 *  deployable's own chain, then each context's), each against its own
 *  `schema_migrations` in the chain's schema; invoked by
 *  `rel/overlays/bin/server` before the server starts so the schema exists on
 *  first boot, and by the project's `mix ecto.migrate` alias.  The canonical
 *  Phoenix-release migration pattern (mix tasks like `ecto.migrate` aren't
 *  available in a release). */
export function renderRelease(
  appName: string,
  appModule: string,
  chains: readonly EctoChain[],
): string {
  return `defmodule ${appModule}.Release do
  @moduledoc """
  Release task entry points.  \`migrate/0\` runs every pending Ecto
  migration for each configured repo, one migration chain at a time — each
  chain's folder under priv/repo/migrations, recorded in its own
  schema_migrations in the chain's schema; \`rel/overlays/bin/server\` calls
  it before booting so a fresh per-backend database gets its schema on first
  start (the migrations ship inside the release), and \`mix ecto.migrate\`
  is an alias for it.
  """
  @app :${appName}

  # The migration chains in apply order: each chain's folder under
  # priv/repo/migrations, and the schema (Ecto prefix) its schema_migrations
  # lives in.
  @chains [
${chains.map((c) => `    {${JSON.stringify(c.folder)}, ${JSON.stringify(c.schema)}}`).join(",\n")}
  ]

  require Logger

  # Boot-time DB-connect retry (the cross-backend BOOT_DB_RETRY policy): a
  # database that is not reachable YET surfaces as DBConnection.ConnectionError
  # on the first checkout; retry the whole with_repo run with capped
  # exponential backoff so a late db no longer kills the release on first boot.
  # A migration whose SQL fails raises something else and is never retried.
  @db_connect_max_attempts ${BOOT_DB_RETRY.maxAttempts}

  def migrate do
    load_app()

    for repo <- repos() do
      migrate_with_retry(repo, 1)
    end
  end

  defp migrate_with_retry(repo, attempt) do
    {:ok, _, _} = Ecto.Migrator.with_repo(repo, &migrate_repo/1)
  rescue
    error in DBConnection.ConnectionError ->
      if attempt >= @db_connect_max_attempts do
        reraise error, __STACKTRACE__
      else
        delay_ms = min(${BOOT_DB_RETRY.baseDelayMs} * Integer.pow(2, attempt - 1), ${BOOT_DB_RETRY.maxDelayMs})

        ${renderPhoenixLogCall("dbConnectRetry", [
          { name: "attempt", valueExpr: "attempt" },
          { name: "max_attempts", valueExpr: "@db_connect_max_attempts" },
          { name: "delay_ms", valueExpr: "delay_ms" },
          { name: "error", valueExpr: "Exception.message(error)" },
        ])}

        Process.sleep(delay_ms)
        migrate_with_retry(repo, attempt + 1)
      end
  end

  # Runs every pending migration for one repo, emitting the cross-backend
  # migration-lifecycle catalog events (observability.md) at the same level +
  # field names Hono/.NET/Java/Python emit, so a fresh DB boot surfaces the
  # same log stream regardless of backend.
  defp migrate_repo(repo) do
    chains =
      for {folder, schema} <- @chains do
        # Ecto keeps each chain's schema_migrations in the chain's schema, and
        # creates the table, not the schema.
        repo.query!(~s(CREATE SCHEMA IF NOT EXISTS "#{schema}"))
        {Path.join(Ecto.Migrator.migrations_path(repo), folder), schema}
      end

    all =
      Enum.flat_map(chains, fn {path, schema} ->
        Ecto.Migrator.migrations(repo, [path], prefix: schema)
      end)

    names = Map.new(all, fn {_status, version, name} -> {version, name} end)
    pending = Enum.count(all, fn {status, _version, _name} -> status == :down end)

    ${renderPhoenixLogCall("migrationsStarting", [{ name: "count", valueExpr: "pending" }])}

    applied =
      try do
        Enum.flat_map(chains, fn {path, schema} ->
          Ecto.Migrator.run(repo, [path], :up, all: true, prefix: schema)
        end)
      rescue
        error ->
          ${renderPhoenixLogCall("migrationFailed", [
            { name: "error", valueExpr: "Exception.message(error)" },
          ])}
          reraise error, __STACKTRACE__
      end

    for version <- applied do
      ${renderPhoenixLogCall("migrationApplied", [
        { name: "id", valueExpr: "version" },
        { name: "name", valueExpr: "Map.get(names, version)" },
      ])}
    end

    ${renderPhoenixLogCall("migrationsComplete", [{ name: "applied", valueExpr: "length(applied)" }])}
  end

  defp repos do
    Application.fetch_env!(@app, :ecto_repos)
  end

  defp load_app do
    Application.load(@app)
  end
end
`;
}
