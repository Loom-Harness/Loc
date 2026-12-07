import { chainHistories } from "../../../ir/plan/migration-chains.js";
import type { MigrationStep, MigrationsIR } from "../../../ir/types/migrations-ir.js";
import type { SystemIR } from "../../../ir/types/system.js";
import { splitTransactionalSteps } from "../../../ir/util/migration-steps.js";
import { snake } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { BOOT_DB_RETRY } from "../../_obs/boot-db-retry.js";
import {
  CHAIN_MANIFEST,
  chainFolder,
  renderChainManifest,
} from "../../_persistence/chain-folders.js";
import { NO_TRANSACTION_MARKER, renderPgStep, splitPgStatements } from "../../sql-pg.js";
import { PY_FILES, PYM } from "../layout.js";

// ---------------------------------------------------------------------------
// Python migration emitter — the Drizzle-runtime-migrator pattern with
// the shared Postgres DDL renderer (`sql-pg.ts`, bit-identical with
// Hono/.NET):
//
//   migrations/<chain folder>/<version>_<module>_<name>.sql
//                                one per MigrationsIR, one folder per chain
//   migrations/chains.json       the chains in apply order, with the schema
//                                each chain's history lives in
//   app/platform/db/migrate.py            boot-time runner (emitted by the
//                                orchestrator)
//
// Statements are separated by the `--> statement-breakpoint` sentinel.
// Unlike node-postgres, asyncpg can't run multi-statement strings, so
// each step's rendered SQL is ALSO split into individual statements at
// generation time — every breakpoint chunk is exactly one statement.
//
// Application: `run_migrations()` (called from the FastAPI lifespan) walks
// the chains in manifest order — the deployable's own chain, then one per
// context — and for each creates its `_migrations` tracking table in the
// chain's schema (a context's history in the context's schema, so it moves
// with the context), applies its pending files in filename order, and
// records each tag.  Consecutive pending files share
// one transaction; a file marked `-- migrate:no-transaction` (a generation's
// `CREATE INDEX CONCURRENTLY` unit) runs alone on an autocommit
// connection.  Out of band: `python -m app.platform.db.migrate`.
// ---------------------------------------------------------------------------

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

/** Same module-qualified tag the Hono emitter uses — every module's first
 *  generation is named "Initial", and the module keeps the filename saying
 *  which one it is. */
function migrationTag(version: string, module: string, name: string): string {
  return `${version}_${snake(module)}_${snake(name)}`;
}

export function emitPythonMigrations(
  migrations: MigrationsIR[],
  out: Map<string, string>,
  sys?: Pick<SystemIR, "subdomains" | "deployables" | "dataSources">,
): void {
  const render = (steps: readonly MigrationStep[]): string =>
    steps.flatMap((s) => splitPgStatements(renderPgStep(s))).join(`\n${STATEMENT_BREAKPOINT}\n`);
  const chains = chainHistories(sys, migrations);
  if (chains.length === 0) return;
  for (const h of chains) {
    const dir = `migrations/${chainFolder(h)}`;
    for (const m of h.migrations) {
      const tag = migrationTag(m.version, m.module, m.name);
      const { transactional, nonTransactional } = splitTransactionalSteps(m.steps);
      if (transactional.length > 0) out.set(`${dir}/${tag}.sql`, `${render(transactional)}\n`);
      // The non-transactional unit (`CREATE INDEX CONCURRENTLY`): `<tag>_concurrent`
      // sorts right after `<tag>`, and the marker line tells `run_migrations` to
      // apply it on an autocommit connection.
      if (nonTransactional.length > 0) {
        out.set(
          `${dir}/${tag}_concurrent.sql`,
          `${NO_TRANSACTION_MARKER}\n${render(nonTransactional)}\n`,
        );
      }
    }
  }
  out.set(`migrations/${CHAIN_MANIFEST}`, renderChainManifest(chains));
}

/** `.parent` per folder between the migration runner and the project root. */
const PROJECT_ROOT_FROM_MIGRATE = ".parent".repeat(PY_FILES.dbMigrate.split("/").length);

export const MIGRATE_PY = `"""Boot-time migration runner.  Auto-generated.

Applies the migration chains migrations/${CHAIN_MANIFEST} lists, in order —
the deployable's own chain, then one per context.  Each chain's pending SQL
files apply in filename order, its applied tags tracked in its own
"<schema>".${RUNTIME_TABLES.migrations} (the Drizzle-runtime-migrator
pattern), so a context's history moves with the context.  Out of band:
\`python -m ${PYM.dbMigrate}\`.
"""

import asyncio
import json
import time
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from ${PYM.dbEngine} import engine
from ${PYM.obsLog} import log

MIGRATIONS_DIR = Path(__file__).resolve()${PROJECT_ROOT_FROM_MIGRATE} / "migrations"

_BREAKPOINT = "--> statement-breakpoint"

# Boot-time DB-connect retry (the cross-backend BOOT_DB_RETRY policy): a
# database that is not reachable YET — connection refused, DNS not resolvable,
# "the database system is starting up" — is retried with capped exponential
# backoff before the migration run, so a late db no longer kills the container
# on first boot.  A migration whose SQL fails is never retried.
_DB_CONNECT_MAX_ATTEMPTS = ${BOOT_DB_RETRY.maxAttempts}
_DB_CONNECT_BASE_DELAY_MS = ${BOOT_DB_RETRY.baseDelayMs}
_DB_CONNECT_MAX_DELAY_MS = ${BOOT_DB_RETRY.maxDelayMs}


async def wait_for_db(target: AsyncEngine = engine) -> None:
    attempt = 1
    while True:
        try:
            async with target.connect() as conn:
                await conn.execute(text("SELECT 1"))
            return
        except (OSError, OperationalError, InterfaceError) as exc:
            if attempt >= _DB_CONNECT_MAX_ATTEMPTS:
                raise
            delay_ms = min(_DB_CONNECT_BASE_DELAY_MS * 2 ** (attempt - 1), _DB_CONNECT_MAX_DELAY_MS)
            log(
                "warn",
                "db_connect_retry",
                attempt=attempt,
                max_attempts=_DB_CONNECT_MAX_ATTEMPTS,
                delay_ms=delay_ms,
                error=str(exc),
            )
            await asyncio.sleep(delay_ms / 1000)
            attempt += 1


# First line of a file that must run outside a transaction: a generation's
# CREATE INDEX CONCURRENTLY unit, which Postgres refuses inside a transaction
# block.  Its statements are written to be re-runnable, so a failed file is
# simply retried whole on the next boot.
_NO_TRANSACTION = "${NO_TRANSACTION_MARKER}"


def _in_transaction(sql: str) -> bool:
    return not sql.lstrip().startswith(_NO_TRANSACTION)


def _ledger(schema: str) -> str:
    quoted = schema.replace('"', '""')
    return f'"{quoted}".${RUNTIME_TABLES.migrations}'


async def _apply(conn: AsyncConnection, ledger: str, tag: str, sql: str) -> None:
    started = time.monotonic()
    try:
        for statement in sql.split(_BREAKPOINT):
            stmt = "\\n".join(
                line for line in statement.strip().splitlines() if line.strip() != _NO_TRANSACTION
            ).strip()
            if stmt:
                await conn.execute(text(stmt))
        await conn.execute(text(f"INSERT INTO {ledger} (tag) VALUES (:tag)"), {"tag": tag})
    except Exception as exc:  # noqa: BLE001 — log + re-raise to abort boot
        log("error", "migration_failed", id=tag, name=tag, error=str(exc))
        raise
    log(
        "info",
        "migration_applied",
        id=tag,
        name=tag,
        duration_ms=round((time.monotonic() - started) * 1000, 3),
    )


def _chains() -> list[dict[str, str]]:
    manifest = MIGRATIONS_DIR / "${CHAIN_MANIFEST}"
    if not manifest.is_file():
        return []
    chains: list[dict[str, str]] = json.loads(manifest.read_text())["chains"]
    return chains


async def _pending(target: AsyncEngine, chain: dict[str, str]) -> list[tuple[str, str]]:
    files = sorted((MIGRATIONS_DIR / chain["folder"]).glob("*.sql"))
    ledger = _ledger(chain["schema"])
    quoted = chain["schema"].replace('"', '""')
    async with target.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{quoted}"'))
        await conn.execute(
            text(
                f"CREATE TABLE IF NOT EXISTS {ledger} ("
                "tag TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
            )
        )
        rows = (await conn.execute(text(f"SELECT tag FROM {ledger}"))).all()
    applied = {row[0] for row in rows}
    return [(f.stem, f.read_text()) for f in files if f.stem not in applied]


async def _run_chain(target: AsyncEngine, ledger: str, pending: list[tuple[str, str]]) -> None:
    count = 0
    while count < len(pending):
        tag, sql = pending[count]
        if not _in_transaction(sql):
            async with target.connect() as raw:
                conn = await raw.execution_options(isolation_level="AUTOCOMMIT")
                await _apply(conn, ledger, tag, sql)
            count += 1
            continue
        # Consecutive transactional files share one transaction.
        end = count
        while end < len(pending) and _in_transaction(pending[end][1]):
            end += 1
        async with target.begin() as conn:
            for batch_tag, batch_sql in pending[count:end]:
                await _apply(conn, ledger, batch_tag, batch_sql)
        count = end


async def run_migrations(target: AsyncEngine = engine) -> None:
    chains = _chains()
    if not chains:
        return
    await wait_for_db(target)
    pending = [(chain, await _pending(target, chain)) for chain in chains]
    # Catalog migration-lifecycle events (observability.md) — same
    # event names + level Hono/.NET emit so a cross-backend log
    # consumer pivots on one identity.
    log("info", "migrations_starting", count=sum(len(p) for _, p in pending))
    for chain, chain_pending in pending:
        await _run_chain(target, _ledger(chain["schema"]), chain_pending)
    log("info", "migrations_complete", applied=sum(len(p) for _, p in pending))


if __name__ == "__main__":
    asyncio.run(run_migrations())
`;
