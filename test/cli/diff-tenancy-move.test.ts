import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// `ddd diff` on a context move that changes an aggregate's tenancy, run through
// the real CLI.  A move step keeps the table's rows; whether the move is safe
// depends on the `tenant_id` column the two contexts disagree on:
//   - shared → `has multitenancy` adds `tenant_id NOT NULL`, and Loom cannot
//     know which tenant owns a row written before, so the move is
//     breaking-for-data until a backfill line says what the rows hold;
//   - `has multitenancy` → shared drops `tenant_id`, breaking-for-data;
//   - a hand-written `is tenantOwned` moving into a `has multitenancy` context
//     keeps its column and is compatible;
//   - a move between two databases of one deployable is refused, so no
//     `SET SCHEMA` is rendered against a database that never held the table.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(path.resolve(here, "..", ".."), "bin", "cli.js");

/** A tenancy system with a shared `Leases` context and a multitenant
 *  `Ledgers` context; `secondDb` puts `Ledgers` on a second storage of the
 *  same deployable. */
const model = (leases: string, ledgers: string, migration = "", secondDb = false) =>
  withPlurals(`${migration}
system Mv {
  roles { admin }
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == admin }
    }
    context Leases has handlers {
      aggregate Keep has crud { code: string }
      ${leases}
    }
    context Ledgers has handlers, multitenancy {
      aggregate Book has crud { code: string }
      ${ledgers}
    }
  }
  api CoreApi has routes(of: Core)
  storage primary { type: postgres }${secondDb ? "\n  storage second { type: postgres }" : ""}
  resource directoryState { for: Directory, kind: state, use: primary }
  resource leasesState { for: Leases, kind: state, use: primary }
  resource ledgersState { for: Ledgers, kind: state, use: ${secondDb ? "second" : "primary"} }
  deployable d {
    platform: node
    contexts: [Directory, Leases, Ledgers]
    dataSources: [directoryState, leasesState, ledgersState]
    serves: CoreApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}
`);

const LEASE = "aggregate Lease has crud { code: string }";
const ENTRY = "aggregate Entry has crud { code: string }";
const TENANTED = "aggregate Tenanted is tenantOwned has crud { code: string }";
const TENANTED_BARE = "aggregate Tenanted has crud { code: string }";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Report {
  breakingForData: boolean;
  migrations: {
    module: string;
    class: string;
    destructive: boolean;
    steps: { op: string; sql: string }[];
  }[];
}

function run(old: string, next: string, json: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-diff-tenancy-"));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, "old.ddd"), asRoot(old));
  fs.writeFileSync(path.join(dir, "app.ddd"), asRoot(next));
  const args = ["diff", "app.ddd", "--baseline", "old.ddd", ...(json ? ["--json"] : [])];
  const r = spawnSync("node", [cli, ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function diffJson(old: string, next: string): { status: number; report: Report } {
  const r = run(old, next, true);
  return { status: r.status, report: JSON.parse(r.stdout) as Report };
}

const sqlOf = (report: Report, module: string): string =>
  (report.migrations.find((m) => m.module === module)?.steps ?? []).map((s) => s.sql).join("\n");

// Each test spawns the CLI; on a loaded machine one spawn can take tens of
// seconds.
const SPAWNING = { timeout: 180_000 };

describe("ddd diff — a context move that changes tenancy", SPAWNING, () => {
  it("shared → `has multitenancy` adds tenant_id: breaking-for-data", () => {
    const { status, report } = diffJson(
      model(LEASE, ""),
      model("", LEASE, 'migration "split" { Leases.Lease -> Ledgers.Lease }'),
    );
    expect(status).toBe(1);
    expect(report.breakingForData).toBe(true);
    const ledgers = report.migrations.find((m) => m.module === "Ledgers")!;
    expect(ledgers.class).toBe("breaking-for-data");
    expect(sqlOf(report, "Ledgers")).toContain(
      'ALTER TABLE "leases"."leases" SET SCHEMA "ledgers"',
    );
    expect(sqlOf(report, "Ledgers")).toContain('ADD COLUMN "tenant_id"');
  });

  it("the same move with a tenant backfill is compatible", () => {
    const { status, report } = diffJson(
      model(LEASE, ""),
      model(
        "",
        LEASE,
        'migration "split" { Leases.Lease -> Ledgers.Lease\n  Lease.tenant := "00000000-0000-4000-8000-0000000000a1" }',
      ),
    );
    expect(status).toBe(0);
    expect(report.breakingForData).toBe(false);
    expect(report.migrations.every((m) => m.class === "compatible")).toBe(true);
    expect(sqlOf(report, "Ledgers")).toContain(
      `ALTER TABLE "ledgers"."leases" ADD COLUMN "tenant_id" UUID NOT NULL DEFAULT '00000000-0000-4000-8000-0000000000a1'`,
    );
  });

  it("`has multitenancy` → shared drops tenant_id: breaking-for-data", () => {
    const { status, report } = diffJson(
      model("", ENTRY),
      model(ENTRY, "", 'migration "split" { Ledgers.Entry -> Leases.Entry }'),
    );
    expect(status).toBe(1);
    expect(report.breakingForData).toBe(true);
    const leases = report.migrations.find((m) => m.module === "Leases")!;
    expect(leases.class).toBe("breaking-for-data");
    expect(sqlOf(report, "Leases")).toContain(
      'ALTER TABLE "ledgers"."entries" SET SCHEMA "leases"',
    );
    expect(sqlOf(report, "Leases")).toContain('DROP COLUMN "tenant_id"');
  });

  it("a tenant-owned aggregate moving into `has multitenancy` keeps tenant_id: compatible", () => {
    const { status, report } = diffJson(
      model(TENANTED, ""),
      model("", TENANTED_BARE, 'migration "split" { Leases.Tenanted -> Ledgers.Tenanted }'),
    );
    expect(status).toBe(0);
    expect(report.breakingForData).toBe(false);
    const sql = sqlOf(report, "Ledgers");
    expect(sql).toContain('ALTER TABLE "leases"."tenanteds" SET SCHEMA "ledgers"');
    expect(sql).not.toContain("tenant_id");
  });

  it("a move to another database of the same deployable is refused, with no SET SCHEMA", () => {
    const r = run(
      model(TENANTED, "", "", true),
      model("", TENANTED_BARE, 'migration "split" { Leases.Tenanted -> Ledgers.Tenanted }', true),
      false,
    );
    expect(r.status).toBe(2);
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out).toContain("loom.migration-move-across-deployable-databases");
    expect(out).not.toContain("SET SCHEMA");
  });
});
