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
//     `isDeleted: bool = false` makes `is_deleted` a NOT NULL column with
//     `DEFAULT FALSE`, which is also the right value for every existing row, so
//     adding the capability is not a destructive change.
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
  it("softDeletable: `is_deleted` is added with its default, which fills the existing rows — no flag needed", async () => {
    const steps = await evolve(src("has crud"), src("is softDeletable, has crud"));
    const add = steps.find((s) => s.op === "addColumn" && s.column.name === "is_deleted");
    expect(add?.op).toBe("addColumn");
    if (add?.op !== "addColumn") return;
    expect(add.column.nullable).toBe(false);
    expect(add.column.default, "the existing rows are backfilled `false`").toBe("FALSE");
    expect(
      steps.some((s) => s.op === "alterColumnDefault" && s.name === "is_deleted"),
      "the default is the column's own, not a transient backfill default",
    ).toBe(false);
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
      expect.objectContaining({ from: "TRUE", to: "FALSE" }),
    ]);
  });

  it("the capability stamp never reaches the committed snapshot, and a fresh CREATE has the same default", async () => {
    const snap = await snapshotOf(src("is softDeletable, has crud"));
    const accounts = snap.tables.find((t) => t.name === "accounts")!;
    const col = accounts.columns.find((c) => c.name === "is_deleted")!;
    expect(col.capability).toBe("softDeletable");
    expect(col.default).toBe("FALSE");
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
  deployable api { platform: elixir design: coreComponents, contexts: [Floor], resources: [st], serves: FloorApi, port: 4000 }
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

describe("the version counter of a root table", () => {
  const SEEN = "is optimisticallyConcurrent, has crud";
  const COUNTER = { name: "row_version", type: { kind: "int" }, nullable: false, default: "1" };

  const withShape = (source: string, clause: string): string =>
    source.replace("serves: none }", "serves: none, resources: [rows] }").replace(
      "  deployable api",
      `  storage db { type: postgres }
  resource rows { for: Accounts, kind: state, use: db${clause} }
  deployable api`,
    );
  const SHAPES = {
    relational: "",
    embedded: ", shape: { Account: embedded }",
    document: ", shape: { Account: document }",
  };
  const on = (platform: string, source: string): string =>
    source.replace("platform: node", `platform: ${platform}`);
  const without = (s: SchemaSnapshot): SchemaSnapshot => ({
    ...s,
    tables: s.tables.map((t) => ({
      ...t,
      columns: t.columns.filter((c) => c.name !== "row_version"),
    })),
  });
  const counters = (s: SchemaSnapshot) =>
    s.tables.map((t) => [t.name, t.columns.filter((c) => c.name === "row_version").length]);

  it.each(
    Object.entries(SHAPES),
  )("%s: is one NOT NULL column with a default, and `optimisticallyConcurrent` neither adds nor drops it", async (_shape, clause) => {
    const hidden = withShape(src("has crud"), clause);
    const seen = withShape(src(SEEN), clause);
    for (const source of [hidden, seen]) {
      const snapshot = await snapshotOf(source);
      expect(counters(snapshot)).toEqual([["accounts", 1]]);
      expect(snapshot.tables[0]!.columns).toContainEqual(expect.objectContaining(COUNTER));
    }
    // A document gains its copy of the field; the table stays as it is.
    const altered = (steps: readonly MigrationStep[]) => steps.filter((s) => s.op !== "sqlExec");
    expect(altered(await evolve(hidden, seen))).toEqual([]);
    expect(altered(await evolve(seen, hidden))).toEqual([]);
  });

  it("a chain recorded before the counter gains it by a column with a default, no flag needed", async () => {
    const source = src("has crud");
    const before = without(await snapshotOf(source));
    const loom = await buildLoomModel(source);
    const { steps } = contextDeltas(
      theSystem(loom),
      chainStore(theSystem(loom), { Banking: before }),
      {
        allowDestructive: false,
      },
    )[0]!;
    expect(steps).toEqual([
      expect.objectContaining({
        op: "addColumn",
        table: "accounts",
        column: expect.objectContaining(COUNTER),
      }),
    ]);
  });

  it("a frozen host has the column for the capability alone", async () => {
    expect(counters(await snapshotOf(on("python", src("has crud"))))).toEqual([["accounts", 0]]);
    expect(counters(await snapshotOf(on("python", src(SEEN))))).toEqual([["accounts", 1]]);
  });

  it("a context that moves between a frozen host and node keeps the column the capability gave it", async () => {
    expect(await evolve(on("python", src(SEEN)), src(SEEN))).toEqual([]);
    expect(await evolve(src(SEEN), on("python", src(SEEN)))).toEqual([]);
  });

  it("one without the capability gains it on node, and gives it up only past the gate", async () => {
    expect(await evolve(on("python", src("has crud")), src("has crud"))).toEqual([
      expect.objectContaining({
        op: "addColumn",
        table: "accounts",
        column: expect.objectContaining(COUNTER),
      }),
    ]);
    const error = await refusal(src("has crud"), on("python", src("has crud")));
    expect(error.message).toContain("DROP COLUMN accounts.row_version");
  });

  it("a shared table whose counter was one subtype's own gets it on every row", async () => {
    const source = withShape(src("has crud"), ", inheritanceUsing: { Pet: sharedTable }").replace(
      "aggregate Account has crud { number: string }",
      `abstract aggregate Pet { name: string }
      aggregate Dog extends Pet is optimisticallyConcurrent { barks: bool }
      aggregate Cat extends Pet { lives: int }`,
    );
    const before = await snapshotOf(source);
    const held = before.tables[0]!.columns.find((c) => c.name === "row_version")!;
    held.nullable = true;
    const loom = await buildLoomModel(source);
    const { steps } = contextDeltas(
      theSystem(loom),
      chainStore(theSystem(loom), { Banking: before }),
      { allowDestructive: false },
    )[0]!;
    expect(steps).toEqual([
      expect.objectContaining({
        op: "backfillColumn",
        column: "row_version",
        valueSql: "1",
        onlyNull: true,
        setNotNull: true,
      }),
    ]);
  });

  it.each([
    ["the base", "abstract aggregate Pet is optimisticallyConcurrent", "aggregate Dog extends Pet"],
    [
      "a concrete",
      "abstract aggregate Pet",
      "aggregate Dog extends Pet is optimisticallyConcurrent",
    ],
    ["nothing", "abstract aggregate Pet", "aggregate Dog extends Pet"],
  ])("a shared table has one, where %s has the capability", async (_who, base, dog) => {
    const source = withShape(src("has crud"), ", inheritanceUsing: { Pet: sharedTable }").replace(
      "aggregate Account has crud { number: string }",
      `${base} { name: string }
      ${dog} { barks: bool }
      aggregate Cat extends Pet { lives: int }`,
    );
    const snapshot = await snapshotOf(source);
    expect(counters(snapshot)).toEqual([["pet", 1]]);
    expect(snapshot.tables[0]!.columns).toContainEqual(expect.objectContaining(COUNTER));
  });
});
