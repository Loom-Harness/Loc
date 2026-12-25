// An `enum`'s VALUE SET is part of the schema, so narrowing one produces a
// migration.
//
// An enum persists as `TEXT` on every backend, so the set of legal values was
// invisible to `MigrationsIR` — `mapTypeToColumn` returned `{kind: "text"}` and
// the enum's identity was gone.  Two ordinary schema evolutions were therefore
// complete no-ops:
//
//   1. `skill: string` → `skill: Skill`   (tighten a loose column)
//   2. `enum Skill { physio, gp, dentist }` → `{ physio, gp }`  (delete a member)
//
// Both regenerated with `0 error(s), 0 warning(s)`, wrote NO migration file, and
// left the database accepting values the model had just outlawed — while the
// same generation's OpenAPI declared the field `$ref`-ed to the enum and the
// same generation's zod/pydantic client refused them.  The server served data
// its own published contract forbade; the generated client threw on it.
//
// The fix makes the value set a table-level `CHECK` (`CheckKind.enumValues`),
// so the ordinary check diff sees any change to it.  Added `NOT VALID`, which
// is what makes this safe to land on a populated database: already-stored rows
// are not re-checked (the deploy cannot fail on them), while every future
// INSERT/UPDATE is refused immediately.  Proved against a real Postgres:
// seeding `'dentist'`, narrowing the enum, then reading the row back (it
// survives) and re-inserting `'dentist'` (`ERROR: new row … violates check
// constraint "appts_skill_enum"`).
//
// All five backends carry it — the constraint names one real column, unlike
// the value-object null-consistency kind Phoenix correctly skips.

import { describe, expect, it } from "vitest";
import type { SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import { migrationIntents } from "../../src/system/migration-diff.js";
import {
  type MigrationDestructiveError,
  MigrationEnumNarrowedError,
  type MigrationShapeChangeError,
} from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { chainStore, contextDeltas } from "../_helpers/migration-chains.js";
import { theSystem } from "../_helpers/system-view.js";

const NODE = (decl: string, field: string) => `system M {
  subdomain S { context C has handlers {
    ${decl}
    aggregate Appt { label: string  skill: ${field}  note: string?  derived display: string = label }
  } }
  storage p { type: postgres }  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none }
}
language Domain { term Appt { plural: Appts } }
`;

const ENUM3 = "enum Skill { physio, gp, dentist }";

async function initialSql(src: string): Promise<string> {
  const files = await generateSystemFiles(src);
  const hit = [...files.entries()].find(([p]) => /(^|\/)migrations\/.*\.sql$/.test(p));
  expect(hit, "no initial migration emitted").toBeDefined();
  return hit![1];
}

/** Generate `v1`, keep its snapshot, then generate `v2` against it — the same
 *  two-generation shape `ddd generate system` performs over one output tree —
 *  and return the derived forward steps.  Derived under `allowDestructive`:
 *  these tests read the step SHAPE, and a narrowing is otherwise refused
 *  (the refusal is the `loom.migration-enum-narrowed` block below). */
async function evolve(v1: string, v2: string) {
  const first = contextDeltas(theSystem(await buildLoomModel(v1)), memorySnapshotStore());
  const store = memorySnapshotStore(
    Object.fromEntries(first.map((m) => [`${m.chain}:${m.module}`, m.next])) as Record<
      string,
      SchemaSnapshot
    >,
  );
  const second = contextDeltas(theSystem(await buildLoomModel(v2)), store, {
    allowDestructive: true,
  });
  return second.flatMap((m) => m.steps);
}

describe("an enum's value set reaches the schema", () => {
  it("a fresh table carries the value set as an inline CHECK", async () => {
    const sql = await initialSql(NODE(ENUM3, "Skill"));
    expect(sql).toContain(
      `CONSTRAINT "appts_skill_enum" CHECK ("skill" IN ('physio', 'gp', 'dentist'))`,
    );
    // Inline on a CREATE TABLE, so there is nothing to validate and no
    // `NOT VALID` — that qualifier belongs to the ALTER path only.
    expect(sql).not.toContain("NOT VALID");
  });

  it("a NULLABLE enum column spells the null arm", async () => {
    const sql = await initialSql(`system M {
      subdomain S { context C has handlers {
        ${ENUM3}
        aggregate Appt { label: string  skill: Skill?  derived display: string = label }
      } }
      storage p { type: postgres }  resource r { for: C, kind: state, use: p }
      deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none }
    }
language Domain { term Appt { plural: Appts } }
`);
    expect(sql).toContain(`CHECK ("skill" IS NULL OR "skill" IN ('physio', 'gp', 'dentist'))`);
  });

  it("a plain string column gets no check", async () => {
    const sql = await initialSql(NODE("", "string"));
    expect(sql).not.toContain("appts_skill_enum");
    expect(sql).not.toContain("CHECK");
  });

  it("an enum inside a flattened value object is covered too", async () => {
    const sql = await initialSql(`system M {
      subdomain S { context C has handlers {
        enum Country { nl, be }
        valueObject Address { line1: string  country: Country }
        aggregate Appt is optimisticallyConcurrent { label: string  shipTo: Address  derived display: string = label }
      } }
      storage p { type: postgres }  resource r { for: C, kind: state, use: p }
      deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none
}
    }
language Domain { term Appt { plural: Appts } }
`);
    // The VO flattens into `ship_to_line1` / `ship_to_country`; the enum leaf
    // is constrained under its flattened column name.
    expect(sql).toContain(
      `CONSTRAINT "appts_ship_to_country_enum" CHECK ("ship_to_country" IN ('nl', 'be'))`,
    );
  });

  it("a plain string NARROWED to an enum emits a migration", async () => {
    const steps = await evolve(NODE("", "string"), NODE(ENUM3, "Skill"));
    // The move that used to produce NOTHING.
    expect(steps.map((s) => s.op)).toContain("addCheck");
    const add = steps.find((s) => s.op === "addCheck") as Extract<
      (typeof steps)[number],
      { op: "addCheck" }
    >;
    expect(add.check.name).toBe("appts_skill_enum");
    expect(add.check.kind).toBe("enumValues");
    expect(add.check.expression).toBe(`"skill" IN ('physio', 'gp', 'dentist')`);
  });

  it("DELETING an enum member emits a migration", async () => {
    const steps = await evolve(NODE(ENUM3, "Skill"), NODE("enum Skill { physio, gp }", "Skill"));
    // Postgres cannot alter a constraint in place, so a narrowed value set is
    // a drop + re-add under the same name.
    expect(steps.map((s) => s.op)).toEqual(expect.arrayContaining(["dropCheck", "addCheck"]));
    const add = steps.find((s) => s.op === "addCheck") as Extract<
      (typeof steps)[number],
      { op: "addCheck" }
    >;
    expect(add.check.expression).toBe(`"skill" IN ('physio', 'gp')`);
    const drop = steps.find((s) => s.op === "dropCheck") as Extract<
      (typeof steps)[number],
      { op: "dropCheck" }
    >;
    // The drop carries the KIND so each backend skips exactly what it skips on
    // the add side (Ecto has no `if_exists` on `drop constraint`, so dropping
    // one it never created would fail the migration).
    expect(drop.kind).toBe("enumValues");
  });

  it("ADDING an enum member is still a migration, and a widening one", async () => {
    const steps = await evolve(NODE("enum Skill { physio, gp }", "Skill"), NODE(ENUM3, "Skill"));
    const add = steps.find((s) => s.op === "addCheck") as Extract<
      (typeof steps)[number],
      { op: "addCheck" }
    >;
    expect(add.check.expression).toBe(`"skill" IN ('physio', 'gp', 'dentist')`);
  });

  it("regenerating an UNCHANGED model emits no check churn", async () => {
    // The constraint is derived from the value set, so an unchanged model must
    // produce an empty diff — otherwise every regeneration would mint a
    // drop+add migration forever.
    const steps = await evolve(NODE(ENUM3, "Skill"), NODE(ENUM3, "Skill"));
    expect(steps).toEqual([]);
  });

  it("every backend that renders migrations carries the constraint", async () => {
    // Phoenix skips the value-object null-consistency kind (its leaf columns do
    // not exist on Ecto) — it must NOT skip this one, or the elixir app would
    // be the single backend whose database still accepted a deleted value.
    const ecto = await generateSystemFiles(
      NODE(ENUM3, "Skill").replace("platform: node", "platform: elixir design: coreComponents"),
    );
    const mig = [...ecto.entries()].find(([p]) => /priv\/repo\/migrations\/.*\.exs$/.test(p));
    expect(mig, "no Ecto migration emitted").toBeDefined();
    expect(mig![1]).toContain(
      String.raw`create constraint(:appts, :appts_skill_enum, check: "\"skill\" IN ('physio', 'gp', 'dentist')", prefix: "c")`,
    );
  });
});

// Removing a member while rows still hold it.  The re-added CHECK is
// `NOT VALID`, so the deploy would succeed — and then every backend that maps
// the stored string onto the enum fails to load such a row, while any UPDATE
// of it is refused by the new check.  The diff cannot see the rows, so the
// narrowing is breaking-for-data: refused until something says what the stored
// values become — a declared value rename, any `sql` step of the generation,
// or `--allow-destructive`.
describe("loom.migration-enum-narrowed", () => {
  async function evolveRefusals(
    v1: string,
    v2: string,
    opts: { allowDestructive?: boolean } = {},
  ): Promise<MigrationDestructiveError[]> {
    const first = contextDeltas(theSystem(await buildLoomModel(v1)), memorySnapshotStore());
    const store = memorySnapshotStore(
      Object.fromEntries(first.map((m) => [`${m.chain}:${m.module}`, m.next])) as Record<
        string,
        SchemaSnapshot
      >,
    );
    const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
    const next = await buildLoomModel(v2);
    contextDeltas(theSystem(next), store, {
      ...migrationIntents(next),
      destructiveRefusals: refusals,
      ...opts,
    });
    return refusals as MigrationDestructiveError[];
  }

  it("refuses an enum on a populated table losing a member, naming the rename", async () => {
    const refusals = await evolveRefusals(
      NODE(ENUM3, "Skill"),
      NODE("enum Skill { physio, gp }", "Skill"),
    );
    expect(refusals.map((r) => r.code)).toEqual(["loom.migration-enum-narrowed"]);
    expect(refusals[0]).toBeInstanceOf(MigrationEnumNarrowedError);
    const msg = refusals[0]!.message;
    expect(msg).toContain("enum check appts_skill_enum on existing table c.appts");
    expect(msg).toContain("no longer admits 'dentist' in column skill");
    expect(msg).toContain(`migration "rename-…" { Skill.dentist -> <one of physio, gp> }`);
  });

  it("throws the refusal when no sink collects it (what `ddd migrate add` hits)", async () => {
    const first = contextDeltas(
      theSystem(await buildLoomModel(NODE(ENUM3, "Skill"))),
      memorySnapshotStore(),
    );
    const store = memorySnapshotStore(
      Object.fromEntries(first.map((m) => [`${m.chain}:${m.module}`, m.next])) as Record<
        string,
        SchemaSnapshot
      >,
    );
    const next = await buildLoomModel(NODE("enum Skill { physio, gp }", "Skill"));
    expect(() => contextDeltas(theSystem(next), store, migrationIntents(next))).toThrow(
      MigrationEnumNarrowedError,
    );
  });

  it("a RENAMED member is a removal too (the stored rows hold the old spelling)", async () => {
    const refusals = await evolveRefusals(
      NODE(ENUM3, "Skill"),
      NODE("enum Skill { physio, gp, dental }", "Skill"),
    );
    expect(refusals.map((r) => r.code)).toEqual(["loom.migration-enum-narrowed"]);
    expect(refusals[0]!.message).toContain("no longer admits 'dentist'");
  });

  it("is released by a declared rename of the removed value", async () => {
    const v2 = `${NODE("enum Skill { physio, gp, dental }", "Skill")}
migration "rename-dentist" { Skill.dentist -> dental }`;
    expect(await evolveRefusals(NODE(ENUM3, "Skill"), v2)).toEqual([]);
  });

  it("a rename of ANOTHER value does not release it", async () => {
    const v2 = `${NODE("enum Skill { gp, dental }", "Skill")}
migration "rename-dentist" { Skill.dentist -> dental }`;
    const refusals = await evolveRefusals(NODE(ENUM3, "Skill"), v2);
    expect(refusals.map((r) => r.code)).toEqual(["loom.migration-enum-narrowed"]);
    expect(refusals[0]!.message).toContain("no longer admits 'physio'");
    expect(refusals[0]!.message).not.toContain("'dentist'");
  });

  it("is released by a `sql before` remap in the same generation", async () => {
    const v2 = `${NODE("enum Skill { physio, gp }", "Skill")}
migration "remap-dentist" { sql before "UPDATE c.appts SET skill = 'gp' WHERE skill = 'dentist'" }`;
    expect(await evolveRefusals(NODE(ENUM3, "Skill"), v2)).toEqual([]);
  });

  it("is released by a trailing `sql` remap too (the remapped row satisfies the new check)", async () => {
    const v2 = `${NODE("enum Skill { physio, gp }", "Skill")}
migration "remap-dentist" { sql "UPDATE c.appts SET skill = 'gp' WHERE skill = 'dentist'" }`;
    expect(await evolveRefusals(NODE(ENUM3, "Skill"), v2)).toEqual([]);
  });

  it("is acknowledged by --allow-destructive", async () => {
    expect(
      await evolveRefusals(NODE(ENUM3, "Skill"), NODE("enum Skill { physio, gp }", "Skill"), {
        allowDestructive: true,
      }),
    ).toEqual([]);
  });

  it("a WIDENING (a member added) is not refused", async () => {
    expect(
      await evolveRefusals(NODE("enum Skill { physio, gp }", "Skill"), NODE(ENUM3, "Skill")),
    ).toEqual([]);
  });

  it("an unchanged enum and a first generation are not refused", async () => {
    expect(await evolveRefusals(NODE(ENUM3, "Skill"), NODE(ENUM3, "Skill"))).toEqual([]);
    const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
    contextDeltas(theSystem(await buildLoomModel(NODE(ENUM3, "Skill"))), memorySnapshotStore(), {
      destructiveRefusals: refusals,
    });
    expect(refusals).toEqual([]);
  });
});

// Columns no `enumValues` CHECK constrains — an enum array (`TEXT[]`) and a
// projection read-model column — still store the enum's values, so losing a
// member there is breaking-for-data too.  The baseline's value set for them is
// the column's recorded `enumMembers`.
describe("loom.migration-enum-narrowed on an unchecked column", () => {
  const ARRAY_ONLY = (decl: string) => `system M {
  subdomain S { context C has handlers {
    ${decl}
    aggregate Appt { label: string  tags: Skill[] }
  } }
  storage p { type: postgres }  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none }
}
language Domain { term Appt { plural: Appts } }
`;
  const PROJECTION = (decl: string) => `system M {
  subdomain S { context C has handlers {
    ${decl}
    aggregate Appt { label: string  skill: Skill }
    event Booked { appt: Appt id  skill: Skill }
    projection SkillByAppt keyed by appt {
      appt: Appt id
      last: Skill
      on(e: Booked) { appt := e.appt  last := e.skill }
    }
  } }
  storage p { type: postgres }  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none }
}
language Domain { term Appt { plural: Appts } term SkillByAppt { plural: SkillByAppts } }
`;

  async function derive(v1: string, v2: string, opts: { allowDestructive?: boolean } = {}) {
    const first = contextDeltas(theSystem(await buildLoomModel(v1)), memorySnapshotStore());
    const store = memorySnapshotStore(
      Object.fromEntries(first.map((m) => [`${m.chain}:${m.module}`, m.next])) as Record<
        string,
        SchemaSnapshot
      >,
    );
    const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
    const next = await buildLoomModel(v2);
    const deltas = contextDeltas(theSystem(next), store, {
      ...migrationIntents(next),
      destructiveRefusals: refusals,
      ...opts,
    });
    return { refusals, steps: deltas.flatMap((d) => d.steps) };
  }

  it("refuses a member dropped from an enum only an array stores", async () => {
    const { refusals } = await derive(ARRAY_ONLY(ENUM3), ARRAY_ONLY("enum Skill { physio, gp }"));
    expect(refusals.map((r) => r.code)).toEqual(["loom.migration-enum-narrowed"]);
    const msg = refusals[0]!.message;
    expect(msg).toContain("enum Skill no longer has 'dentist'");
    expect(msg).toContain("column tags of existing table c.appts");
    expect(msg).toContain(`{ Skill.dentist -> <one of physio, gp> }`);
  });

  it("refuses a member dropped from a projection column", async () => {
    const { refusals } = await derive(PROJECTION(ENUM3), PROJECTION("enum Skill { physio, gp }"));
    expect(refusals.map((r) => r.code)).toEqual(["loom.migration-enum-narrowed"]);
    expect(refusals[0]!.message).toContain("enum check appts_skill_enum");
    expect(refusals[0]!.message).toMatch(
      /enum Skill no longer has 'dentist', which column last of existing table \S*skill_by_appt/,
    );
  });

  it("is released by a declared rename (which updates the array in place)", async () => {
    const v2 = `${ARRAY_ONLY("enum Skill { physio, gp, dental }")}
migration "rename-dentist" { Skill.dentist -> dental }`;
    const { refusals, steps } = await derive(ARRAY_ONLY(ENUM3), v2);
    expect(refusals).toEqual([]);
    expect(steps.some((s) => s.op === "sqlExec" && s.sql.includes("array_replace"))).toBe(true);
  });

  it("a member-only change still records a step, so the chain baseline moves", async () => {
    const widened = await derive(ARRAY_ONLY("enum Skill { physio, gp }"), ARRAY_ONLY(ENUM3));
    expect(widened.refusals).toEqual([]);
    expect(widened.steps).toEqual([
      { op: "sqlComment", comment: "enum Skill stored in c.appts.tags adds dentist" },
    ]);
    const narrowed = await derive(ARRAY_ONLY(ENUM3), ARRAY_ONLY("enum Skill { physio, gp }"), {
      allowDestructive: true,
    });
    expect(narrowed.refusals).toEqual([]);
    expect(narrowed.steps).toEqual([
      { op: "sqlComment", comment: "enum Skill stored in c.appts.tags drops dentist" },
    ]);
  });

  it("an unchanged model records nothing", async () => {
    const { refusals, steps } = await derive(ARRAY_ONLY(ENUM3), ARRAY_ONLY(ENUM3));
    expect(refusals).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("a baseline recorded without member lists is not compared", async () => {
    const first = contextDeltas(
      theSystem(await buildLoomModel(ARRAY_ONLY(ENUM3))),
      memorySnapshotStore(),
    );
    const legacy = Object.fromEntries(
      first.map((m) => [
        m.module,
        {
          ...m.next,
          tables: m.next.tables.map((t) => ({
            ...t,
            columns: t.columns.map(({ enumMembers: _, ...c }) => c),
          })),
        },
      ]),
    ) as Record<string, SchemaSnapshot>;
    const next = await buildLoomModel(ARRAY_ONLY("enum Skill { physio, gp }"));
    const refusals: (MigrationDestructiveError | MigrationShapeChangeError)[] = [];
    const deltas = contextDeltas(theSystem(next), chainStore(theSystem(next), legacy), {
      ...migrationIntents(next),
      destructiveRefusals: refusals,
    });
    expect(refusals).toEqual([]);
    expect(deltas.flatMap((d) => d.steps)).toEqual([]);
  });
});
