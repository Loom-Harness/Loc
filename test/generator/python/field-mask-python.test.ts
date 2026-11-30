// Python/FastAPI read-mask redaction (`mask unless`, authorization.md §5,
// M-T3.2 item 6). A masked aggregate emits a fail-closed `to_wire_masked`
// serializer (reads the ambient `current_user()` and redacts each masked field
// to `None` unless the predicate holds), its response DTO field admits null,
// and every read route routes through the masked serializer. Compile-verified
// separately (uv/ruff/mypy); this pins the emit shape.

import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { toWireMaskedMethod } from "../../../src/generator/python/repository-builder.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { aggregateWireMasked, responseMaskedFields } from "../../../src/ir/plan/mask-points.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
} from "../../../src/ir/types/loom-ir.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";

const SRC = `system S {
  user { id: string  role: string  permissions: string[] }
  subdomain M {
    permissions { unmask }
    context C {
      aggregate P with crudish {
        name: string
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
        homeAddress: string mask unless currentUser.permissions.contains(permissions.unmask)
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: python  contexts: [C]  dataSources: [st]  port: 8080  auth: required }
}`;

async function ctxAndAgg(): Promise<{ ctx: EnrichedBoundedContextIR; agg: EnrichedAggregateIR }> {
  const services = createDddServices(NodeFileSystem);
  const helper = parseHelper<Model>(services.Ddd);
  const doc = await helper(SRC, { validation: true });
  const loom = enrichLoomModel(lowerModel(doc.parseResult.value));
  const ctx = loom.systems.flatMap((s) => s.subdomains.flatMap((sd) => sd.contexts))[0]!;
  const agg = ctx.aggregates.find((a) => a.name === "P") as EnrichedAggregateIR;
  return { ctx, agg };
}

describe("mask unless — Python read redaction", () => {
  it("aggregateWireMasked / responseMaskedFields detect the masked field", async () => {
    const { ctx, agg } = await ctxAndAgg();
    expect(aggregateWireMasked(agg)).toBe(true);
    expect(responseMaskedFields(agg, ctx.payloads).map((f) => f.name)).toEqual([
      "salary",
      "homeAddress",
    ]);
  });

  it("emits a fail-closed to_wire_masked that redacts the field unless the predicate holds", async () => {
    const { ctx, agg } = await ctxAndAgg();
    const method = spellMarkers(toWireMaskedMethod(agg, ctx.payloads));
    expect(method).toContain("def to_wire_masked(self, root: P) -> dict[str, object]:");
    expect(method).toContain("_mask_user = current_user()");
    // fail-closed: unauthenticated OR failed predicate → redact to None.
    expect(method).toContain("if not (_mask_user is not None and (");
    // The predicate reads the narrowed `_mask_user` local, not the bare getter.
    expect(method).toContain('"m.unmask" in _mask_user.permissions');
    expect(method).toContain('d["salary"] = None');
    // The WIRE key, not the snake_cased Python attribute.  `to_wire` writes
    // `"homeAddress"`, so redacting `d["home_address"]` would add a second key
    // and leave the real one at its full value — the mask would do nothing for
    // every multi-word field name.  A single-word fixture cannot tell the two
    // apart, which is why this one is deliberately camelCase.
    expect(method).toContain('d["homeAddress"] = None');
    expect(method).not.toContain('d["home_address"] = None');
  });
});
