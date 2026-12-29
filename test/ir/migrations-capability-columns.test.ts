import { describe, expect, it } from "vitest";
import type { MigrationStep, SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import { MigrationDestructiveError } from "../../src/system/migrations-builder.js";
import { canonicalSnapshot } from "../../src/system/snapshot.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";
import { chainStore, contextDeltas } from "../_helpers/migration-chains.js";
import { theSystem } from "../_helpers/system-view.js";

// #3229 follow-ups, on the migration builder:
//
//  1. A built-in capability added to a POPULATED table.  `softDeletable`'s
//     `is_deleted` is NOT NULL with no default, so adding the capability used
//     to be a destructive change (refused without `--allow-destructive`).  Its
//     value for every pre-existing row is unambiguously `false`, so the add now
//     carries `DEFAULT false` (dropped again in the same migration).
//     `tenantOwned`'s `tenant_id` and `auditable`'s stamps have no such value —
//     they keep refusing, with a line that names the capability and why.
//  2. A `unique (…)` a TPH CONCRETE declares itself reached no index (only the
//     base's keys were read).  It now lands on the shared table, partial on the
//     concrete's `kind`.

const signIn = "auth { provider: keycloak  enforcement: opt }";
const tenancyHead = `user { id: guid  tenantId: Org id }
  ${signIn}`;

function src(accountWith: string, opts: { tenancy?: boolean; auth?: boolean } = {}): string {
  return `
system Bank {
  ${
    opts.tenancy
      ? tenancyHead
      : opts.auth
        ? `user { id: guid }
  ${signIn}`
        : ""
  }
  subdomain Banking {
    ${opts.tenancy ? "tenancy using Org" : ""}
    context Accounts has handlers {
      ${opts.tenancy ? "aggregate Org has crud { name: string }\n     " : ""}
      aggregate Account ${accountWith} { number: string }
    }
  }
  deployable api { platform: node, contexts: [Accounts], port: 3000${opts.tenancy ? ", auth: required, tenant: user.tenantId" : opts.auth ? ", auth: required" : ""}, serves: none }
}

language Domain { term Account { plural: Accounts } }
`;
}

async function snapshotOf(source: string): Promise<SchemaSnapshot> {
  const loom = await buildLoomModel(source);
  return contextDeltas(theSystem(loom), chainStore(theSystem(loom), {}), {})[0]!.next;
}

async function evolve(v1: string, v2: string): Promise<readonly MigrationStep[]> {
  const base = await snapshotOf(v1);
  const loom = await buildLoomModel(v2);
  return contextDeltas(theSystem(loom), chainStore(theSystem(loom), { Banking: base }), {
    backfillIntents: loom.backfillIntents,
    allowDestructive: false,
  })[0]!.steps;
}

async function refusal(v1: string, v2: string): Promise<MigrationDestructiveError> {
  try {
    await evolve(v1, v2);
  } catch (e) {
    if (e instanceof MigrationDestructiveError) return e;
    throw e;
  }
  throw new Error("expected the destructive gate to refuse the migration");
}

describe("a capability added to a populated table", () => {
  it("softDeletable: `is_deleted` is added WITH DEFAULT false, which is then dropped — no flag needed", async () => {
    const steps = await evolve(src("has crud"), src("is softDeletable, has crud"));
    const add = steps.find((s) => s.op === "addColumn" && s.column.name === "is_deleted");
    expect(add?.op).toBe("addColumn");
    if (add?.op !== "addColumn") return;
    expect(add.column.nullable).toBe(false);
    expect(add.column.default, "the existing rows are backfilled `false`").toBe("false");
    const drop = steps.find((s) => s.op === "alterColumnDefault" && s.name === "is_deleted");
    expect(drop, "the transient default is dropped in the same migration").toMatchObject({
      to: undefined,
    });
    expect(steps.indexOf(drop!)).toBeGreaterThan(steps.indexOf(add));
  });

  it("softDeletable: a declared backfill block still wins over the capability default", async () => {
    const steps = await evolve(
      src("has crud"),
      `${src("is softDeletable, has crud")}\nmigration "soft" { Account.isDeleted := true }`,
    );
    // A constant block value rides the same add-WITH-DEFAULT pair, carrying the
    // block's value instead of the capability's.
    const add = steps.find((s) => s.op === "addColumn" && s.column.name === "is_deleted");
    expect(add).toMatchObject({ column: { default: "TRUE", nullable: false } });
    expect(steps.some((s) => s.op === "backfillColumn")).toBe(false);
    expect(steps.filter((s) => s.op === "alterColumnDefault" && s.name === "is_deleted")).toEqual([
      expect.objectContaining({ from: "TRUE", to: undefined }),
    ]);
  });

  it("the capability stamp never reaches the committed snapshot, and a fresh CREATE has no default", async () => {
    const snap = await snapshotOf(src("is softDeletable, has crud"));
    const accounts = snap.tables.find((t) => t.name === "accounts")!;
    const col = accounts.columns.find((c) => c.name === "is_deleted")!;
    expect(col.capability).toBe("softDeletable");
    expect(col.default).toBeUndefined();
    const json = JSON.stringify(canonicalSnapshot(snap));
    expect(json).not.toContain('"capability"');
    expect(json).not.toContain('"addColumnDefault"');
  });

  it("tenantOwned: still refused — Loom cannot know which tenant owns an existing row", async () => {
    const e = await refusal(
      src("has crud", { tenancy: true }),
      src("is tenantOwned, has crud", { tenancy: true }),
    );
    expect(e.code).toBe("loom.migration-destructive");
    expect(e.message).toContain(
      "accounts.tenant_id NOT NULL (no default) — contributed by `is tenantOwned`",
    );
    expect(e.message).toContain("cannot infer which tenant owns a row");
  });

  it("tenantOwned: the block names the owner, and a part takes its owner's tenant", async () => {
    const parts = `is tenantOwned has crud { contains cards: Card[]  entity Card { code: string }`;
    const src2 = (head: string): string =>
      src("@", { tenancy: true }).replace("@ { number: string }", `${head}  number: string }`);
    const steps = await evolve(
      src2(parts.replace("is tenantOwned ", "")),
      `${src2(parts)}\nmigration "own" { Account.tenant := "00000000-0000-4000-8000-0000000000a1" }`,
    );
    const at = (is: (s: MigrationStep) => boolean): number => steps.findIndex(is);
    const fill = steps.find((s) => s.op === "backfillColumn" && s.table === "card");
    expect(fill).toMatchObject({ column: "tenant_id", setNotNull: true });
    expect(fill?.op === "backfillColumn" && fill.valueSql).toMatch(/FROM .*"accounts" AS "owner"/);
    const key = at((s) => s.op === "addForeignKey" && s.table === "card");
    expect(steps[key]).toMatchObject({ outsideTransaction: true });
    expect(key).toBeGreaterThan(at((s) => s.op === "addIndex" && s.index.table === "accounts"));
  });

  it("timestamped / attributed: still refused — an existing row's times and author are unknown", async () => {
    const e = await refusal(
      src("has crud", { auth: true }),
      src("is timestamped, attributed, has crud", { auth: true }),
    );
    expect(e.code).toBe("loom.migration-destructive");
    expect(e.message).toContain(
      "accounts.created_at NOT NULL (no default) — contributed by `is timestamped`",
    );
    expect(e.message).toContain("creation and update times");
    expect(e.message).toContain(
      "accounts.created_by NOT NULL (no default) — contributed by `is attributed`",
    );
    expect(e.message).toContain("real author");
  });
});

const tph = (latheKey: boolean): string => `
system Shop {
  subdomain Floor {
    context Floor has handlers {
      abstract aggregate Machine is optimisticallyConcurrent {
        serial: string
        unique (serial)
      }
      aggregate Lathe extends Machine is optimisticallyConcurrent, has crud {
        model: string
        ${latheKey ? "unique (model)" : ""}
      }
      aggregate Press extends Machine is optimisticallyConcurrent, has crud { model: string }
    }
  }
  api FloorApi has routes(of: Floor)
  storage pg { type: postgres }
  resource st { for: Floor, kind: state, use: pg, inheritanceUsing: { Machine: sharedTable } }
  deployable api { platform: elixir design: coreComponents, contexts: [Floor], dataSources: [st], serves: FloorApi, port: 4000 }
}

language Domain { term Machine { plural: Machines } term Lathe { plural: Lathes } term Press { plural: Presses } }
`;

describe("a TPH concrete's own `unique (…)`", () => {
  it("lands on the shared table, partial on the concrete's kind, beside the base's full index", async () => {
    const snap = await snapshotOf(tph(true));
    const machines = snap.tables.find((t) => t.name === "machines")!;
    const uq = machines.indexes.filter((i) => i.unique);
    expect(uq.map((i) => [i.name, i.columns.join(","), i.predicate])).toEqual([
      ["machines_serial_uq", "serial", undefined],
      ["machines_lathe_model_uq", "model", "kind = 'Lathe'"],
    ]);
  });

  it("no concrete key → no extra index (the base's full index only)", async () => {
    const snap = await snapshotOf(tph(false));
    const machines = snap.tables.find((t) => t.name === "machines")!;
    expect(machines.indexes.filter((i) => i.unique).map((i) => i.name)).toEqual([
      "machines_serial_uq",
    ]);
  });

  it("the Ecto changeset names the concrete key's own index (so the 23505 maps to 409)", async () => {
    const files = await generateSystemFiles(tph(true));
    const out = [...files.entries()].find(([p]) => p.endsWith("lathe_changeset.ex"))?.[1] ?? "";
    expect(out).toContain('unique_constraint(:serial, name: "machines_serial_uq")');
    expect(out).toContain('unique_constraint(:model, name: "machines_lathe_model_uq")');
  });
});

// `versioned`'s `DEFAULT 1` used to be applied only by `tableForAggregate`, so
// the TPH shared table carried `version INTEGER NOT NULL` with no default —
// unlike a plain or TPC table.  Adding `version` to a populated TPH table (a
// database from before default versioning, M-T3.4) was NOT refused — the
// field's `.ddd` default `= 1` already rode the add-WITH-DEFAULT path — but
// that path then DROPPED the default, so the migrated table still disagreed
// with every other versioned table.  TPC concretes go through
// `tableForAggregate` and always had it.
describe("versioned on every table layout", () => {
  it("the TPH shared table's `version` is NOT NULL DEFAULT 1, like a plain or TPC table", async () => {
    const snap = await snapshotOf(tph(false));
    const version = snap.tables
      .find((t) => t.name === "machines")!
      .columns.find((c) => c.name === "row_version")!;
    expect(version).toMatchObject({
      nullable: false,
      default: "1",
      capability: "optimisticallyConcurrent",
    });
  });

  it("adding `version` to a populated TPH table keeps DEFAULT 1 (no transient-default drop)", async () => {
    const base = await snapshotOf(tph(false));
    const machines = base.tables.find((t) => t.name === "machines")!;
    machines.columns = machines.columns.filter((c) => c.name !== "row_version");
    const loom = await buildLoomModel(tph(false));
    const steps = contextDeltas(theSystem(loom), chainStore(theSystem(loom), { Floor: base }), {
      allowDestructive: false,
    })[0]!.steps;
    const add = steps.find((s) => s.op === "addColumn" && s.column.name === "row_version");
    expect(add).toMatchObject({ table: "machines", column: { nullable: false, default: "1" } });
    expect(
      steps.some((s) => s.op === "alterColumnDefault" && s.name === "row_version"),
      "the DEFAULT 1 is the column's own, not a transient backfill default",
    ).toBe(false);
  });
});
