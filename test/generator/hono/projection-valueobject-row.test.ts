// node/Hono — a `valueobject` field on a FOLDED PROJECTION's read model.
//
// The shared phase-⑨ `MigrationsIR` spreads a value-object field into one column
// per leaf (`st: Stamp { atTime, who }` → `st_at_time` / `st_who`), and both node
// adapters name the row PROPS the same way (`stAtTime` / `stWho`) — while the
// response DTO declares the value object NESTED, which is what java's
// `StampResponse` and .NET's / python's response records publish too.
//
// The node folded-projection emitter bridged neither half, so a `.ddd` that
// validates `0 error(s), 0 warning(s)` emitted a project that does not compile:
//
//   * the fold wrote `state.st = e.st` — a prop the row type does not have
//     (`TS2339`), because the row holds the LEAVES;
//   * the response schema said `st: StampSchema.nullish()` with `StampSchema`
//     declared nowhere in the tree (`TS2304`).
//
// The WORKFLOW emitter had already grown the second half (`workflowSchemaSeeds`,
// #2864 D4 — a workflow whose state carried an enum named an undeclared
// `ClaimStateSchema`); the projection emitter never did.  Same "one emitter of
// two got the fix" shape as #3072.
//
// Silent on every gate: nothing in the corpus carries a value object on a folded
// projection, so no tier ever compiled or booted one.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../../../src/ir/lower/lower.js";
import { isFlattenedValueObject, voLeaves } from "../../../src/ir/plan/value-object-columns.js";
import { withColumnNaming } from "../../../src/ir/util/column-name.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const SOURCE = (persistence = ""): string => `
system V {
  subdomain S {
    context C has handlers {
      valueObject Stamp { atTime: datetime  who: string }
      valueObject Audit { made: Stamp  note: string? }
      aggregate Order has crud {
        customerId: string
        operation place() {
          emit OrderPlaced {
            orderRef: id,
            st: Stamp { atTime: now(), who: "a" },
            au: Audit { made: Stamp { atTime: now(), who: "b" }, note: "n" }
          }
        }
      }
      event OrderPlaced { orderRef: Order id, st: Stamp, au: Audit }
      projection OrderBoard keyed by orderRef {
        orderRef: Order id
        st: Stamp = Stamp { atTime: now(), who: "" }
        seen: Stamp?
        au: Audit = Audit { made: Stamp { atTime: now(), who: "" }, note: "" }
        on(e: OrderPlaced) { st := e.st  seen := e.st  au := e.au }
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource state { for: C, kind: state, use: pg }
  deployable d {
    platform: node${persistence}
    contexts: [C]
    dataSources: [state]
    serves: A
    port: 4000
  }
}
language Domain { term Order { plural: Orders } term OrderBoard { plural: OrderBoards } }
`;

describe("node folded projection — a value-object row field", () => {
  // Both adapters flatten to the SAME row props, so both halves must agree for
  // both; the emitted route text is identical, which is the point.
  for (const [label, persistence] of [
    ["drizzle", ""],
    ["mikroorm", " { persistence: mikroorm }"],
  ] as const) {
    describe(label, () => {
      it("declares the value-object schemas its response DTO references", async () => {
        const proj = (await generateSystemFiles(SOURCE(persistence))).get("d/host/projections.ts")!;
        // The TS2304 half: the DTO names these, so the file must declare them —
        // including `Audit`, reachable only as a sibling, and `Stamp`, reachable
        // BOTH directly and through `Audit`.
        expect(proj).toContain("const StampSchema = z.object({");
        expect(proj).toContain("const AuditSchema = z.object({");
        expect(proj).toContain("  st: StampSchema,");
        expect(proj).toContain("  au: AuditSchema,");
        // A nested value object's schema references its child's, so the child
        // must be declared FIRST or the const is used before initialisation.
        expect(proj.indexOf("const StampSchema")).toBeLessThan(proj.indexOf("const AuditSchema"));
      });

      it("rebuilds the nest in the row's wire object, and canonicalises a datetime leaf", async () => {
        const files = await generateSystemFiles(SOURCE(persistence));
        const wire = files.get("d/host/projections.wire.ts")!;
        const iso = (at: string) => `(${at}! as Date).toISOString().replace(/\\.000Z$/, "Z")`;
        // An optional one is null when never written: absent exactly when every leaf
        // it requires is NULL (`absenceProbe`).  A required one is always there: the
        // fold seeds it, and a migration that adds the field fills the stored rows.
        expect(wire).toContain(`st: { atTime: ${iso("r.stAtTime")}, who: r.stWho! }`);
        expect(wire).toContain(
          `seen: r.seenAtTime == null && r.seenWho == null ? null : { atTime: ${iso("r.seenAtTime")}, who: r.seenWho! }`,
        );
        // Nested, and not double-guarded.
        expect(wire).toContain(
          `au: { made: { atTime: ${iso("r.auMadeAtTime")}, who: r.auMadeWho! }, note: `,
        );
        // The spread cannot serve this shape: it would ship the LEAF props and no
        // `st` at all.
        expect(wire).not.toMatch(/\.\.\.r(ow)?\b/);
        // Both routes project through the wire function, not just the by-key one.
        expect(files.get("d/host/projections.ts")!).toContain(
          "Math.ceil(total / pageSize) }, orderBoardWire)",
        );
        expect(files.get("d/c/dispatch.ts")!).toContain("return orderBoardWire(result);");
      });
    });
  }

  it("a projection with no value object declares no value-object schema", async () => {
    const proj = (
      await generateSystemFiles(`
system N {
  subdomain S {
    context C has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customerId: string
        operation place() { emit OrderPlaced { orderRef: id, at: now() } }
      }
      event OrderPlaced { orderRef: Order id, at: datetime }
      projection Plain keyed by orderRef {
        orderRef: Order id
        at: datetime?
        on(e: OrderPlaced) { at := e.at }
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource state { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [state]  serves: A  port: 4000 }
}
language Domain { term Order { plural: Orders } term Plain { plural: Plains } }
`)
    ).get("d/host/projections.ts")!;
    expect(proj).not.toContain("Schema = z.object({");
  });

  // The DRIFT PIN.  `voLeaves` mirrors a column layout owned by two other
  // emitters (`drizzleColumnLinesForName` in `emit/schema.ts`,
  // `columnsForType` in `emit/mikroorm-entities.ts`).  A mirror with no gate is
  // the defect this file exists for, one level down — so the leaf names are
  // checked against the props those emitters ACTUALLY emit, for both adapters.
  it("derives exactly the leaf props the two column emitters emit", async () => {
    const { model } = await parseString(SOURCE(), { validate: false });
    const sys = enrichLoomModel(mergeLoomModels([lowerModel(model)])).systems[0]!;
    const ctx = sys.subdomains.flatMap((sd) => sd.contexts).find((c) => c.name === "C")!;
    const board = ctx.projections.find((p) => p.name === "OrderBoard")!;

    const derived = new Set<string>();
    for (const f of board.stateFields) {
      if (!isFlattenedValueObject(f.type, ctx)) continue;
      for (const l of withColumnNaming("reference-id", () => voLeaves(f.name, f.type, ctx)))
        derived.add(l.prop);
    }
    expect([...derived].sort()).toEqual([
      "auMadeAtTime",
      "auMadeWho",
      "auNote",
      "seenAtTime",
      "seenWho",
      "stAtTime",
      "stWho",
    ]);

    // …and the same names really are the emitted row props, on each adapter.
    const drizzle = (await generateSystemFiles(SOURCE())).get("d/c/schema.ts")!;
    const table = drizzle.slice(drizzle.indexOf("orderBoards = "));
    const mikro = (await generateSystemFiles(SOURCE(" { persistence: mikroorm }"))).get(
      "d/host/entities.ts",
    )!;
    const entity = mikro.slice(mikro.indexOf("class OrderBoardRow"));
    for (const prop of derived) {
      expect(table, `drizzle column prop ${prop}`).toContain(`${prop}: `);
      expect(entity, `mikro entity prop ${prop}`).toContain(`${prop}!: `);
    }
  });
});
