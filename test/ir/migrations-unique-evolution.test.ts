import { describe, expect, it } from "vitest";
import { emitDotnetMigrations } from "../../src/generator/dotnet/emit/migrations.js";
import { emitMigrations as emitEctoMigrations } from "../../src/generator/elixir/migrations-emit.js";
import { emitJavaMigrations } from "../../src/generator/java/emit/migrations.js";
import { emitPythonMigrations } from "../../src/generator/python/emit/migrations.js";
import { emitTypescriptMigrations } from "../../src/generator/typescript/emit/migrations.js";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import type {
  MigrationStep,
  MigrationsIR,
  SchemaSnapshot,
} from "../../src/ir/types/migrations-ir.js";
import type { MigrationWarning } from "../../src/system/migrations-builder.js";
import { buildLoomModel } from "../_helpers/index.js";
import { chainStore, contextDeltas } from "../_helpers/migration-chains.js";
import { theSystem } from "../_helpers/system-view.js";

// A `unique (…)` index follows a `softDeletable` flip.
//
// The derived index name (`<table>_<cols>_uq`) is a function of the table and
// the columns only, so adding or removing `softDeletable` keeps the name and
// changes just the partial-index predicate (`WHERE is_deleted = false`).  The
// diff used to pair indexes by name and stop there, so the flip emitted NO
// index step: the full unique survived the capability being added (a live
// row could never reuse a soft-deleted row's key), and the partial one
// survived the capability being dropped (live rows' keys stopped being
// unique against the formerly soft-deleted ones).  Postgres cannot alter an
// index predicate, so the rebuild is a DROP + CREATE.

function src(softDelete: boolean, migration = ""): string {
  return `
system Bank {
  subdomain Banking {
    context Accounts has handlers {
      aggregate Account${softDelete ? " is softDeletable" : ""} {
        number: string
        holder: string
        unique (number)
      }
    }
  }
  deployable api { platform: node, contexts: [Accounts], port: 3000, serves: none }
}
${migration}

language Domain { term Account { plural: Accounts } }
`;
}

// Adding `softDeletable` to a populated table needs its NOT NULL `is_deleted`
// filled — the backfill makes the add non-destructive.
const BACKFILL = `migration "soft" { Account.isDeleted := false }`;

async function baseline(softDelete: boolean): Promise<SchemaSnapshot> {
  const loom = await buildLoomModel(src(softDelete));
  return contextDeltas(theSystem(loom), chainStore(theSystem(loom), {}), {})[0]!.next;
}

async function evolve(
  v2: string,
  base: SchemaSnapshot,
  allowDestructive = false,
): Promise<{ mig: MigrationsIR; warnings: MigrationWarning[] }> {
  const loom = await buildLoomModel(v2);
  const warnings: MigrationWarning[] = [];
  const mig = contextDeltas(theSystem(loom), chainStore(theSystem(loom), { Banking: base }), {
    sqlSteps: loom.sqlMigrationSteps,
    renameIntents: loom.renameIntents,
    tableRenameIntents: loom.tableRenameIntents,
    backfillIntents: loom.backfillIntents,
    allowDestructive,
    warnings,
  })[0]!;
  // A generation's version is the chain's to assign; any one will do here.
  return { mig: { ...mig, version: "20260102000000" }, warnings };
}

const at = (steps: readonly MigrationStep[], pred: (s: MigrationStep) => boolean): number =>
  steps.findIndex(pred);

describe("unique index × softDeletable flip — the builder", () => {
  it("full → partial (softDeletable ADDED): drop + create the partial index, after `is_deleted` exists", async () => {
    const { mig, warnings } = await evolve(src(true, BACKFILL), await baseline(false));
    const drop = at(mig.steps, (s) => s.op === "dropIndex" && s.name === "accounts_number_uq");
    const add = at(mig.steps, (s) => s.op === "addIndex" && s.index.name === "accounts_number_uq");
    const col = at(mig.steps, (s) => s.op === "addColumn" && s.column.name === "is_deleted");
    expect(drop, "old full index dropped").toBeGreaterThan(-1);
    expect(add, "partial index created").toBeGreaterThan(-1);
    const added = mig.steps[add] as Extract<MigrationStep, { op: "addIndex" }>;
    expect(added.index.unique).toBe(true);
    expect(added.index.predicate).toBe("is_deleted = false");
    expect(drop).toBeLessThan(add);
    // The predicate names `is_deleted`, so the CREATE must follow its ADD COLUMN.
    expect(col).toBeGreaterThan(-1);
    expect(col).toBeLessThan(add);
    // A relaxation: every row the full index admitted, the partial one admits.
    expect(warnings).toEqual([]);
  });

  it("partial → full (softDeletable DROPPED): drop + create the full index, and warn — it tightens on populated data", async () => {
    const { mig, warnings } = await evolve(src(false), await baseline(true), true);
    const drop = at(mig.steps, (s) => s.op === "dropIndex" && s.name === "accounts_number_uq");
    const add = at(mig.steps, (s) => s.op === "addIndex" && s.index.name === "accounts_number_uq");
    const dropCol = at(mig.steps, (s) => s.op === "dropColumn" && s.name === "is_deleted");
    expect(drop).toBeGreaterThan(-1);
    expect(add).toBeGreaterThan(drop);
    const added = mig.steps[add] as Extract<MigrationStep, { op: "addIndex" }>;
    expect(added.index.predicate).toBeUndefined();
    // The partial index names `is_deleted`: it goes before the column does.
    expect(dropCol).toBeGreaterThan(drop);
    // Formerly soft-deleted rows now count — a stored duplicate fails the CREATE.
    expect(warnings.map((w) => w.code)).toEqual(["loom.migration-unique-on-existing-table"]);
    expect(warnings[0]!.message).toContain("accounts_number_uq");
  });

  it("an unchanged unique index emits no index step", async () => {
    const { mig } = await evolve(src(true), await baseline(true));
    expect(mig.steps.filter((s) => s.op === "dropIndex" || s.op === "addIndex")).toEqual([]);
  });

  it("the flip is not destructive on its own — no --allow-destructive needed for full → partial", async () => {
    // `evolve` passes allowDestructive=false; a destructive step would throw.
    await expect(evolve(src(true, BACKFILL), await baseline(false))).resolves.toBeDefined();
  });
});

describe("unique index × softDeletable flip — every backend's migration renderer", () => {
  const render = (mig: MigrationsIR): Record<string, string> => {
    const outputs: Record<string, Map<string, string>> = {
      drizzle: new Map(),
      ef: new Map(),
      flyway: new Map(),
      alembic: new Map(),
      ecto: new Map(),
    };
    emitTypescriptMigrations(
      [mig],
      outputs.drizzle!,
      systemTablesOf({ name: "api", platform: "node" }),
    );
    emitDotnetMigrations([mig], "Bank", outputs.ef!);
    emitJavaMigrations([mig], outputs.flyway!);
    emitPythonMigrations([mig], outputs.alembic!);
    emitEctoMigrations("bank", [mig], "Bank", outputs.ecto!);
    // The rebuilt index is created CONCURRENTLY in the generation's second,
    // non-transactional unit, so read each backend's files in apply order —
    // Flyway's by numeric version (`V<n>.1` before `V<n>.1.1`), the rest by name.
    const flyway = (p: string) => /V([\d.]+)__/.exec(p)![1]!.split(".").map(Number);
    const byFlyway = (a: string, b: string) => {
      const [x, y] = [flyway(a), flyway(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] ?? -1) - (y[i] ?? -1);
        if (d !== 0) return d;
      }
      return 0;
    };
    const out: Record<string, string> = {};
    for (const [backend, files] of Object.entries(outputs)) {
      const paths = [...files.keys()].filter((p) => !/db\/migrate\.ts$|\.json$/.test(p));
      paths.sort(backend === "flyway" ? byFlyway : undefined);
      out[backend] = paths.map((p) => files.get(p)!).join("\n");
    }
    return out;
  };

  it("full → partial: each backend drops the old index and creates the partial one", async () => {
    const { mig } = await evolve(src(true, BACKFILL), await baseline(false));
    for (const [backend, file] of Object.entries(render(mig))) {
      expect(file, `${backend}: migration names the index`).not.toBe("");
      if (backend === "ecto") {
        const drop = file.indexOf('drop index(:accounts, [], name: "accounts_number_uq"');
        const create = file.indexOf(
          'create index(:accounts, [:number], unique: true, where: "is_deleted = false", name: "accounts_number_uq"',
        );
        expect(drop, `${backend}: drop`).toBeGreaterThan(-1);
        expect(create, `${backend}: partial create`).toBeGreaterThan(drop);
      } else {
        const drop = file.search(/DROP INDEX \S*accounts_number_uq/);
        const create = file.search(
          /CREATE UNIQUE INDEX CONCURRENTLY \S*accounts_number_uq\S* ON \S+ \(\S*number\S*\) WHERE is_deleted = false/,
        );
        expect(drop, `${backend}: drop`).toBeGreaterThan(-1);
        expect(create, `${backend}: partial create`).toBeGreaterThan(drop);
      }
    }
  });

  it("partial → full: each backend drops the partial index and creates the full one", async () => {
    const { mig } = await evolve(src(false), await baseline(true), true);
    for (const [backend, file] of Object.entries(render(mig))) {
      expect(file, `${backend}: migration names the index`).not.toBe("");
      if (backend === "ecto") {
        const drop = file.indexOf('drop index(:accounts, [], name: "accounts_number_uq"');
        const create = file.indexOf(
          'create index(:accounts, [:number], unique: true, name: "accounts_number_uq"',
        );
        expect(drop, `${backend}: drop`).toBeGreaterThan(-1);
        expect(create, `${backend}: full create`).toBeGreaterThan(drop);
      } else {
        const drop = file.search(/DROP INDEX \S*accounts_number_uq/);
        const create = file.search(
          /CREATE UNIQUE INDEX CONCURRENTLY \S*accounts_number_uq\S* ON \S+ \(\S*number\S*\);/,
        );
        expect(drop, `${backend}: drop`).toBeGreaterThan(-1);
        expect(create, `${backend}: full create`).toBeGreaterThan(drop);
      }
    }
  });
});

// A global key turned per tenant (`unique (number) ignoring tenantOwned` →
// `unique (number)`, docs/tenancy.md → "Unique keys are per tenant"): the index
// gains `tenant_id`.  The new key is weaker than the old, so stored rows
// cannot violate it — no warning, nothing destructive.
function tenantSrc(global: boolean): string {
  return `
system Bank {
  user { id: guid  tenantId: string }
  subdomain Banking {
    tenancy using Org
    context Accounts has handlers {
      aggregate Org { name: string }
      aggregate Account is tenantOwned {
        number: string
        unique (number)${global ? " ignoring tenantOwned" : ""}
      }
    }
  }
  deployable api { platform: node, contexts: [Accounts], port: 3000, serves: none }
}

language Domain { term Org { plural: Orgs } term Account { plural: Accounts } }
`;
}

describe("unique index × per-tenant key — the builder", () => {
  it("global → per tenant: drop + create the tenant-led index, with no warning", async () => {
    const loom = await buildLoomModel(tenantSrc(true));
    const base = contextDeltas(theSystem(loom), chainStore(theSystem(loom), {}), {})[0]!.next;
    const { mig, warnings } = await evolve(tenantSrc(false), base);
    const drop = at(mig.steps, (s) => s.op === "dropIndex" && s.name === "accounts_number_uq");
    const add = at(
      mig.steps,
      (s) => s.op === "addIndex" && s.index.name === "accounts_tenant_id_number_uq",
    );
    expect(drop).toBeGreaterThan(-1);
    expect(add).toBeGreaterThan(-1);
    const added = mig.steps[add] as Extract<MigrationStep, { op: "addIndex" }>;
    expect(added.index.columns).toEqual(["tenant_id", "number"]);
    expect(warnings).toEqual([]);
  });

  it("per tenant → global tightens on populated data, and warns", async () => {
    const loom = await buildLoomModel(tenantSrc(false));
    const base = contextDeltas(theSystem(loom), chainStore(theSystem(loom), {}), {})[0]!.next;
    const { warnings } = await evolve(tenantSrc(true), base);
    expect(warnings.map((w) => w.code)).toEqual(["loom.migration-unique-on-existing-table"]);
  });
});
