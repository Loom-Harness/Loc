// `is optimisticallyConcurrent` capability → the aggregate's enriched `wireShape` carries a
// synthetic `version` field with `token` access.  Token access is what routes
// it (via the existing wire-projection matrix, wire-projection.test.ts): present
// on API reads, dropped from create/update input bodies, carried into
// `updatePreconditions()` (the client echoes it as the optimistic-lock guard).
// This test pins the INTEGRATION point — that the prelude capability actually
// contributes a `version: int token` field to the wire shape — since the
// projection matrix itself is proven generically elsewhere.

import { describe, expect, it } from "vitest";
import {
  forApiRead,
  forCreateInput,
  forUpdateInput,
  updatePreconditions,
} from "../../src/ir/enrich/wire-projection.js";
import type { AggregateIR, LoomModel } from "../../src/ir/types/loom-ir.js";
import { buildHostedModel, buildLoomModel, responseRows } from "../_helpers/index.js";

const source = (cap: string) => `
  system Shop {
    subdomain Sales {
      context Ordering {
        aggregate Customer ${cap} {
          email: string
          name: string
          operation update(newName: string) { name := newName }
        }
      }
    }
  }
`;

function customerOf(loom: LoomModel): AggregateIR {
  for (const s of loom.systems) {
    for (const m of s.subdomains) {
      for (const c of m.contexts) {
        const agg = c.aggregates.find((a) => a.name === "Customer");
        if (agg) return agg;
      }
    }
  }
  throw new Error("Customer aggregate not found");
}

describe("optimisticallyConcurrent capability — wireShape version token", () => {
  it("contributes a `version` field with token access to the wire shape", async () => {
    const loom = await buildHostedModel(source("is optimisticallyConcurrent"));
    const agg = customerOf(loom);
    const version = responseRows(loom, agg).find((f) => f.name === "rowVersion");
    expect(version, "version wire field").toBeDefined();
    expect(version!.access).toBe("token");
    expect(version!.type).toEqual({ kind: "primitive", name: "int" });
    expect(version!.source).toBe("property");
  });

  it("routes version onto API reads, off create/update bodies, into preconditions", async () => {
    const loom = await buildHostedModel(source("is optimisticallyConcurrent"));
    const agg = customerOf(loom);
    // The declared response rows; the create/update/precondition filters read the
    // field's access class, so they apply to these rows as to any wire list.
    const wire = responseRows(loom, agg);
    const has = (fs: { name: string }[]) => fs.some((f) => f.name === "rowVersion");

    expect(has(forApiRead(wire)), "read includes version").toBe(true);
    expect(has(forCreateInput(wire)), "create drops version").toBe(false);
    expect(has(forUpdateInput(wire)), "update drops version").toBe(false);
    expect(has(updatePreconditions(wire)), "precondition carries version").toBe(true);
  });

  it("gives a plain aggregate no version (opt-in)", async () => {
    const loom = await buildHostedModel(source(""));
    const agg = customerOf(loom);
    expect(responseRows(loom, agg).some((f) => f.name === "rowVersion")).toBe(false);
    expect(agg.capabilities ?? []).not.toContain("optimisticallyConcurrent");
  });

  it("marks the aggregate as carrying the capability", async () => {
    const agg = customerOf(await buildLoomModel(source("is optimisticallyConcurrent")));
    expect(agg.capabilities ?? []).toContain("optimisticallyConcurrent");
  });
});
