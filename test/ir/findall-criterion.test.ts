// `Repo.findAll(<Criterion>)` from workflow bodies (criterion.md, use site 3).
//
// The call desugars to a `repo-run` of a synthetic `findAllBy<Criterion>`
// retrieval that the enrich pass materialises from the context's criteria — so
// it rides the existing retrieval pipeline on every backend with no new
// per-backend emitter and no grammar change.  These tests pin the lowering
// marker, the enrich synthesis, the validator surface, and the Hono output.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts, type WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const SYS = (wf: string, extra = ""): string => `
system S {
  subdomain Sales {
    context Orders has handlers {
      enum Status { Draft, Cancelled }
      aggregate Order { code: string  status: Status  region: string }
      aggregate Other { v: int }
      criterion ActiveOrder of Order = status != Cancelled
      criterion InRegion(rgn: string) of Order = region == rgn
      criterion AmbientOk of bool = true
      command C { region: string }
      ${extra}
      workflow W { create(c: C) { ${wf} } }
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: node  contexts: [Orders]  dataSources: [s]  serves: A  port: 3000 }
}
language Domain { term Order { plural: Orders } term Other { plural: Others } term W { plural: Ws } }
`;

async function enriched(wf: string, extra = "") {
  const { model } = await parseString(SYS(wf, extra), { validate: false });
  return enrichLoomModel(lowerModel(model));
}

async function codes(wf: string, extra = "", answers = ""): Promise<string[]> {
  const source = SYS(wf, extra).replace("create(c: C)", `create(c: C)${answers}`);
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => /findall/.test(d.code ?? ""))
    .map((d) => `${d.severity}:${d.code}`);
}

function primaryStmts(m: Awaited<ReturnType<typeof enriched>>): WorkflowStmtIR[] {
  const ctx = allContexts(m)[0]!;
  return ctx.workflows[0]!.creates[0]!.statements;
}

describe("Repo.findAll(<Criterion>) — lowering + enrich", () => {
  it("lowers to a repo-run marked synthCriterion, naming the retrieval findAllBy<Criterion>", async () => {
    const m = await enriched(`let xs = Order.all(ActiveOrder)`);
    const run = primaryStmts(m).find((s) => s.kind === "repo-run");
    expect(run).toBeDefined();
    if (run?.kind !== "repo-run") throw new Error("expected repo-run");
    expect(run.synthCriterion).toEqual({ name: "ActiveOrder" });
    expect(run.retrievalName).toBe("findAllByActiveOrder");
    expect(run.aggName).toBe("Order");
  });

  it("enrich materialises the synthetic retrieval from the criterion (params + where + criterionRef)", async () => {
    const m = await enriched(`let xs = Order.all(InRegion(c.region))`);
    const ret = allContexts(m)[0]!.retrievals.find((r) => r.name === "findAllByInRegion");
    expect(ret).toBeDefined();
    // Params carried through from the criterion, candidate is the aggregate,
    // and the criterionRef keeps reifying backends calling the predicate fn.
    expect(ret?.params.map((p) => p.name)).toEqual(["rgn"]);
    expect(ret?.targetType).toEqual({ kind: "entity", name: "Order", declKind: "aggregate" });
    expect(ret?.criterionRef?.name).toBe("InRegion");
    expect(ret?.criterionRef?.args.map((a) => (a.kind === "ref" ? a.name : "?"))).toEqual(["rgn"]);
  });

  it("dedupes the synthetic retrieval across repeated call sites", async () => {
    const m = await enriched(
      `let a = Order.all(ActiveOrder)
       let b = Order.all(ActiveOrder)`,
    );
    const matches = allContexts(m)[0]!.retrievals.filter((r) => r.name === "findAllByActiveOrder");
    expect(matches).toHaveLength(1);
  });
});

describe("Repo.findAll(<Criterion>) — validation", () => {
  it("an answered list warns unless it is paged", async () => {
    const answered = (page: string) =>
      codes(`let xs = Order.all(ActiveOrder${page}) return xs`, "", ": Order[]");
    expect(await answered(", page: { offset: 0, limit: 10 }")).toEqual([]);
    expect(await answered("")).toEqual(["warning:loom.findall-no-page"]);
  });

  it("a list the body works through itself needs every row, so it does not warn", async () => {
    expect(await codes(`let xs = Order.all(ActiveOrder)`)).toEqual([]);
    expect(await codes(`let xs = Order.all(ActiveOrder) return xs.count()`, "", ": int")).toEqual(
      [],
    );
  });

  it("rejects an unknown criterion, a non-aggregate candidate, and arity mismatch", async () => {
    // `all(x)` reads `x` as a criterion only when the context declares one by
    // that name (`language/repo-query-arg.ts`); any other reference names a
    // retrieval, so an undeclared name is refused as an unknown retrieval.
    const { model } = await parseString(SYS(`let xs = Order.all(Nope)`), { validate: false });
    const unknown = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.workflow-run-unknown-retrieval",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0]!.message).toContain("names no criterion or retrieval 'Nope'");
    expect(await codes(`let xs = Order.all(AmbientOk)`)).toContain(
      "error:loom.findall-criterion-mismatch",
    );
    // `ActiveOrder` is `of Order`, but `Others` is a repo for `Other`.
    expect(await codes(`let xs = Other.all(ActiveOrder)`)).toContain(
      "error:loom.findall-criterion-mismatch",
    );
    expect(await codes(`let xs = Order.all(InRegion)`)).toContain(
      "error:loom.findall-criterion-arity",
    );
  });
});

describe("Repo.findAll(<Criterion>) — Hono emission", () => {
  it("emits the reified predicate fn, the run method, and the workflow call", async () => {
    const files = await generateSystemFiles(SYS(`let regional = Order.all(InRegion(c.region))`));
    const repo = [...files].find(([k]) => /order\.repository\.ts$/.test(k))?.[1] ?? "";
    const wf = [...files].find(([k]) => /\.workflow\.ts$/.test(k))?.[1] ?? "";
    expect(repo).toContain("const inRegionCriterion = (rgn: string) =>");
    expect(repo).toContain("async findInRegion(rgn: string, page?:");
    expect(repo).toContain(".where(inRegionCriterion(rgn))");
    expect(wf).toContain("const regional = await orders.findInRegion(c.region);");
  });
});
