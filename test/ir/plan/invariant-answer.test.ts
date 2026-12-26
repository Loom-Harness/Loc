// Who broke an aggregate's invariant (`src/ir/plan/invariant-answer.ts`), and
// how the rules of an entry state it.  What the served app answers is the
// `invariant-answer` wire golden's.

import { describe, expect, it } from "vitest";
import { entryRules } from "../../../src/ir/plan/entry-rules.js";
import { entrySurface, httpEntries } from "../../../src/ir/plan/entry-surface.js";
import { invariantBreakIsDefect } from "../../../src/ir/plan/invariant-answer.js";
import type { BoundedContextIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { theSystem } from "../../_helpers/system-view.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

const SYSTEM = (members: string): string => `
system S { subdomain D { context C has handlers {
  aggregate Box is optimisticallyConcurrent {
    n: int
    m: int
    invariant n >= 0
    create(n: int, m: int) { }
    ${members}
  }
} }
api A has routes(of: D)
storage p { type: postgres }
resource r { for: C, kind: state, use: p }
deployable d { platform: node contexts: [C] dataSources: [r] serves: A port: 4000 } }
language Domain { term Box { plural: Boxes } }`;

async function defects(members: string): Promise<Record<string, boolean>> {
  const loom = await buildLoomModel(SYSTEM(members));
  const agg = (theSystem(loom) as SystemIR).subdomains[0]!.contexts[0]!.aggregates[0]!;
  return Object.fromEntries(
    [...(agg.creates ?? []), ...agg.operations].map((o) => [o.name, invariantBreakIsDefect(o)]),
  );
}

describe("invariantBreakIsDefect", () => {
  it("refuses the input of a create and of an update that stores its members", async () => {
    expect(await defects("operation update(n: int, m: int) { patch(n, m) }")).toEqual({
      create: false,
      update: false,
    });
  });

  it("keeps an update's precondition from making it a computing body", async () => {
    const found = await defects(
      "operation update(n: int, m: int) { precondition m > 0  patch(n, m) }",
    );
    expect(found.update).toBe(false);
  });

  it("calls a break after any other body a defect", async () => {
    const found = await defects(`
      operation update(n: int, m: int) { patch(n, m)  m := n * 2 }
      operation set(n: int) { n := n }
      operation take(by: int) { n := n - by }`);
    expect(found).toMatchObject({ update: true, set: true, take: true });
  });
});

describe("an entry's invariants", () => {
  it("say who can break them, through the handler that calls the operation too", async () => {
    const loom = await buildLoomModel(corpusSourceFor("invariant-answer", "node"));
    const sys = theSystem(loom) as SystemIR;
    const d = sys.deployables[0]!;
    const contexts: BoundedContextIR[] = sys.subdomains.flatMap((s) => s.contexts);
    const entries = httpEntries(entrySurface({ deployable: d, contexts, sys }));
    const at = (path: string) => {
      const e = entries.find((x) => x.trigger.method === "post" && x.trigger.path === path);
      if (!e) throw new Error(`no post ${path}`);
      const [i] = entryRules(e, { sys, contexts }).saves[0]!.invariants;
      return { refuses: i!.refuses, defect: i!.defect };
    };
    expect(at("/api/carts")).toEqual({ refuses: true, defect: false });
    expect(at("/api/carts/{id}/update")).toEqual({ refuses: true, defect: false });
    expect(at("/api/carts/{id}/take")).toEqual({ refuses: false, defect: true });
    expect(at("/api/take-all")).toEqual({ refuses: false, defect: true });
  });
});
