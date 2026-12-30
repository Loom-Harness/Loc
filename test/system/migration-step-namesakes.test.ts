// A column step of a migration block names its aggregate or enum with the context where
// several contexts declare the name:
//
//   migration "deal"  { Sales.Kind.offer -> deal }
//   migration "total" { Sales.Order.total := 0 }
//
// The bare name is refused there, and the advice of a refused generation spells the step
// so that it is accepted.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { lowerProject } from "../../src/ir/lower/lower.js";
import type { SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { loadProject } from "../../src/language/project-loader.js";
import { migrationIntents } from "../../src/system/migration-diff.js";
import { canonicalSnapshot, memorySnapshotStore } from "../../src/system/snapshot.js";
import { buildLoomModel } from "../_helpers/index.js";
import { contextDeltas } from "../_helpers/migration-chains.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

const context = (name: string, values: string, fields = "") => `
    context ${name} has handlers {
      enum Kind { ${values} }
      aggregate Order has crud { title: string  kind: Kind  ${fields} }
    }`;

const SYS = (contexts: string, names: readonly string[], steps = "") => `system M {
  subdomain S {${contexts}
  }
  storage p { type: postgres }
  ${names.map((n) => `resource r${n} { for: ${n}, kind: state, use: p }`).join("\n  ")}
  deployable api { platform: node, contexts: [${names.join(", ")}], resources: [${names.map((n) => `r${n}`).join(", ")}], port: 3000, serves: none }
}
language Domain { term Order { plural: Orders } }
${steps}`;

const BILLING = context("Billing", "offer, invoice");
const TWO = ["Billing", "Sales"];
const both = (sales: string, steps = "") => SYS(BILLING + sales, TWO, steps);
const OLD = context("Sales", "offer, sale");
const RENAMED = context("Sales", "deal, sale");

/** The statements of the second generation, by the schema they write to, and its refusals. */
async function evolve(v1: string, v2: string, allowDestructive = false) {
  const heads: Record<string, SchemaSnapshot> = {};
  const store = memorySnapshotStore(heads);
  const m1 = await buildLoomModel(v1);
  for (const d of contextDeltas(theSystem(m1), store, migrationIntents(m1)))
    heads[`${d.chain}:${d.module}`] = canonicalSnapshot(d.next);
  const m2 = await buildLoomModel(v2);
  const refusals: Error[] = [];
  const deltas = contextDeltas(theSystem(m2), store, {
    ...migrationIntents(m2),
    ...(allowDestructive ? { allowDestructive } : { destructiveRefusals: refusals as never }),
  });
  return {
    steps: deltas.flatMap((d) => d.steps),
    refusals: refusals.map((r) => r.message).join("\n"),
  };
}

describe("a column step that names its context", () => {
  it("parses in each form and prints as written", async () => {
    const steps = [
      "Sales.Kind.offer -> deal",
      "Sales.Order.name -> title",
      'Billing.Order.title := "none"',
    ];
    const src = both(RENAMED, `migration "m" { ${steps.join(", ")} }`);
    expect(parseErrorsOf(src)).toEqual([]);
    const { model, errors } = await parseString(src);
    expect(errors).toEqual([]);
    const block = model.members.find((m) => m.$type === "Migration");
    for (const s of steps) expect(printStructural(block!)).toContain(s);
  });

  it("leaves a table move and a bare step as they were", async () => {
    const src = both(OLD, 'migration "m" { Old.Order -> Sales.Order }');
    const { model } = await parseString(src);
    const block = model.members.find((m) => m.$type === "Migration");
    expect(block).toMatchObject({ steps: [{ $type: "TableRename", fromContext: "Old" }] });
  });

  it("renames the value in the rows of that context alone", async () => {
    const { steps, refusals } = await evolve(
      both(OLD),
      both(RENAMED, 'migration "deal" { Sales.Kind.offer -> deal }'),
    );
    expect(refusals).toBe("");
    const updates = steps.flatMap((s) => (s.op === "sqlExec" ? [s.sql] : []));
    expect(updates).toEqual([`UPDATE "sales"."orders" SET "kind" = 'deal' WHERE "kind" = 'offer'`]);
  });

  it("fills the column of that context's aggregate, judged by its own fields", async () => {
    const { steps, refusals } = await evolve(
      both(OLD),
      both(
        context("Sales", "offer, sale", "total: int"),
        'migration "total" { Sales.Order.total := 0 }',
      ),
    );
    expect(refusals).toBe("");
    expect(steps.filter((s) => s.op === "addColumn")).toMatchObject([
      { schema: "sales", table: "orders", column: { name: "total", default: "0" } },
    ]);
  });

  it("counts two steps of one declaration, not of one name", async () => {
    const twice = async (steps: string) =>
      (await parseString(both(OLD, `migration "m" { ${steps} }`))).errors.join("\n");
    expect(await twice("Sales.Order.name -> title, Billing.Order.name -> title")).toBe("");
    expect(await twice('Sales.Order.title := "a", Billing.Order.title := "b"')).toBe("");
    expect(await twice("Sales.Kind.old -> sale, Billing.Kind.old -> invoice")).toBe("");
    expect(await twice("Sales.Order.name -> title, Sales.Order.name -> kind")).toContain(
      "Sales.Order.name",
    );
    expect(await twice("Sales.Kind.old -> sale, Sales.Kind.old -> offer")).toContain("Sales.Kind");
  });
});

describe("a bare name two contexts declare", () => {
  it.each([
    "Kind.old -> offer",
    'Order.title := "none"',
    "Order.name -> title",
  ])("is refused with both spellings: %s", async (step) => {
    const { errors } = await parseString(both(OLD, `migration "m" { ${step} }`));
    const name = step.split(".")[0];
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`\`Billing.${name}\` or \`Sales.${name}\``);
  });

  it("is refused where an enum and an aggregate share it", async () => {
    const src = SYS(
      `
    context A has handlers { enum Kind { x, y }  aggregate Order has crud { kind: Kind } }
    context B has handlers { aggregate Kind has crud { title: string } }`,
      ["A", "B"],
      'migration "m" { Kind.old -> x }',
    );
    expect((await parseString(src)).errors.join("\n")).toContain("`A.Kind` or `B.Kind`");
  });
});

describe("a bare name the system declares itself", () => {
  it.each(["first", "last"])("means that enum, declared %s", async (where) => {
    const root = "enum Kind { rooted }";
    const model = both(OLD, 'migration "m" { Kind.old -> rooted }');
    const { errors } = await parseString(
      where === "first" ? `${root}\n${model}` : `${model}\n${root}`,
    );
    expect(errors.join("\n")).not.toMatch(/ambiguous|not a value of enum/);
  });

  it("means that enum, declared in another file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-step-"));
    try {
      const step = 'migration "m" { Kind.old -> rooted }';
      writeFileSync(join(dir, "main.ddd"), `import "./shared.ddd"\n${both(OLD, step)}`);
      writeFileSync(join(dir, "shared.ddd"), "enum Kind { rooted }");
      const { shared } = createDddServices(NodeFileSystem).Ddd;
      const { all } = await loadProject(URI.file(join(dir, "main.ddd")), shared);
      const said = all.flatMap((d) => (d.diagnostics ?? []).map((x) => x.message));
      expect(said.join("\n")).not.toMatch(/is declared by several|not a value of enum/);
      const loom = lowerProject(all.map((d) => d.parseResult.value as Model));
      expect(loom.enumValueRenameIntents).toMatchObject([{ enum: "Kind", to: "rooted" }]);
      expect(loom.enumValueRenameIntents[0]!.context).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the advice of a refused generation", () => {
  const narrowed = /migration "rename-…" \{ (\S+) -> /;

  it("spells the enum with its context, which is then accepted", async () => {
    const { refusals } = await evolve(both(OLD), both(RENAMED));
    expect(narrowed.exec(refusals)?.[1]).toBe("Sales.Kind.offer");
  });

  it("spells the aggregate of a missing backfill with its context", async () => {
    const more = both(context("Sales", "offer, sale", "next: Order id"));
    await expect(evolve(both(OLD), more, true)).rejects.toThrow(
      /\{ Sales\.Order\.next := <value> \}/,
    );
  });

  it("spells a subtype of a shared table with its context", async () => {
    const shared = (optional: string) =>
      both(
        `
    context Sales has handlers {
      abstract aggregate Party { name: string }
      aggregate Order extends Party has crud { code: string${optional} }
    }`,
      ).replace(
        "for: Sales, kind: state",
        "for: Sales, kind: state, inheritanceUsing: { Party: sharedTable }",
      );
    const { refusals } = await evolve(shared("?"), shared(""));
    expect(refusals).toContain("{ Sales.Order.<field> := <value> }");
  });

  it("spells it bare where one context declares it", async () => {
    const one = (c: string) => SYS(c, ["Sales"]);
    const { refusals } = await evolve(one(OLD), one(RENAMED));
    expect(narrowed.exec(refusals)?.[1]).toBe("Kind.offer");
  });
});
