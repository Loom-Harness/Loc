// A resource handle is an outer name: a param, a `let` or a field of the
// enclosing record of the same name shadows it, in the typing pass and in
// lowering alike.  An unshadowed name still resolves to the resource.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { ExprIR, WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { canonicalCreate } from "../../src/ir/util/canonical-lifecycle.js";
import { forEachContextExpr } from "../../src/ir/util/model-exprs.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CRUDISH = `
system Cargo {
  subdomain Core {
    context Ships has handlers {
      aggregate Ship is optimisticallyConcurrent, has crud {
        name: string
        st: string
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Ships, kind: state, use: primary }
  deployable api { platform: node, contexts: [Ships], dataSources: [st], port: 8000, serves: none
}
}
`;

const WORKFLOW = `
system Sys {
  subdomain Sales { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent { name: string }
    workflow Archive { create(salesFiles: string) {
      let blob = salesFiles.length
      let out = salesFiles
    } }
    workflow Keep { create(name: string) { salesFiles.put("k/" + name, name) } }
  } }
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "b" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState, salesFiles], port: 3000, serves: none
}
}
`;

async function enriched(src: string) {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(model));
}

describe("an inner name shadows a resource handle", () => {
  it("a crud create copying a param named like a resource is not a dropped body", async () => {
    const m = await enriched(CRUDISH);
    const diags = validateLoomModel(m);
    expect(diags.map((d) => d.code)).not.toContain("loom.lifecycle-body-dropped");
    const ship = m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
      (a) => a.name === "Ship",
    )!;
    const stAssign = (canonicalCreate(ship)?.statements ?? []).find(
      (s) => s.kind === "assign" && s.target.segments.join(".") === "st",
    );
    expect(stAssign).toBeDefined();
    const value = (stAssign as { value: ExprIR }).value;
    expect(value).toMatchObject({ kind: "ref", name: "st", refKind: "param" });
  });

  it("a workflow param named like a resource shadows it; elsewhere the resource still resolves", async () => {
    const m = await enriched(WORKFLOW);
    const ctx = m.systems[0]!.subdomains[0]!.contexts[0]!;
    const archive = ctx.workflows.find((w) => w.name === "Archive")!.statements;
    const out = archive.find(
      (s): s is Extract<WorkflowStmtIR, { kind: "expr-let" }> =>
        s.kind === "expr-let" && s.name === "out",
    )!;
    expect(out.expr).toMatchObject({ kind: "ref", name: "salesFiles", refKind: "param" });

    const keep = ctx.workflows.find((w) => w.name === "Keep")!.statements;
    expect(keep.some((s) => s.kind === "resource-call")).toBe(true);
  });

  it("a field of the enclosing record shadows it, in a guard, a criterion and a workflow", async () => {
    const m = await enriched(`
system S {
  subdomain D { context C has handlers {
    enum Phase { Waiting, Done }
    event Began { job: Job id }
    aggregate Job {
      state: Phase = Waiting
      create() { }
      operation finish() when state == Waiting { state := Done }
    }
    criterion Open of Job = state == Waiting
    workflow Track {
      job: Job id
      state: string
      create(e: Began) by e.job { job := e.job  state := "a"  let seen = state }
    }
  } }
  storage pg { type: postgres }
  resource state { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [state], port: 4000, serves: none }
}`);
    const ctx = m.systems[0]!.subdomains[0]!.contexts[0]!;
    const refs: string[] = [];
    forEachContextExpr(ctx, ({ expr }) => {
      if (expr.kind === "ref" && expr.name === "state") refs.push(expr.refKind);
    });
    expect(refs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(refs)).toEqual(new Set(["this-prop"]));
  });
});
