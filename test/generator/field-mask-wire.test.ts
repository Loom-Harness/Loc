// Node/Hono read-mask serializer (`mask unless`, authorization.md §5,
// M-T3.2 item 6). The emitter machinery is exercised in isolation (the feature
// is still compile-gated end-to-end via `loom.field-mask-unsupported`, so a full
// generated project can't yet reach it): lower + enrich a `mask unless` model,
// then assert the wire projection carries the predicate and the emitters produce
// a fail-closed serializer + a nullable response field.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { aggregateWireMasked, responseMaskedFields } from "../../src/ir/plan/mask-points.js";
import type { EnrichedAggregateIR, PayloadIR } from "../../src/ir/types/loom-ir.js";
import { wireMask } from "../../src/ir/util/mask-of.js";
import { responseWireFor } from "../../src/ir/util/response-wire.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const SRC = `system S {
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    permissions { unmask }
    context C has handlers {
      aggregate P is optimisticallyConcurrent, has crud {
        name: string
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080  auth: required }
}`;

let payloads: readonly PayloadIR[] = [];
async function maskedAgg(): Promise<EnrichedAggregateIR> {
  const { model } = await parseString(SRC, { validate: false });
  const ir = enrichLoomModel(lowerModel(model));
  for (const s of ir.systems)
    for (const sd of s.subdomains)
      for (const c of sd.contexts) {
        const p = c.aggregates.find((a) => a.name === "P");
        if (p) {
          payloads = c.payloads;
          return p as EnrichedAggregateIR;
        }
      }
  throw new Error("aggregate P not found");
}

/** {@link SRC} served by an api, the shape `ddd generate` accepts. */
const SERVED = SRC.replace("  storage db", "  api A has routes(of: M)\n  storage db").replace(
  "port: 8080",
  "serves: A  port: 8080",
);

describe("mask unless — node wire serializer", () => {
  it("propagates maskUnless onto the wire field", async () => {
    const agg = await maskedAgg();
    const salary = responseWireFor(payloads, agg).find((wf) => wf.name === "salary");
    expect(salary && wireMask(salary)).toBeDefined();
    // A non-masked field carries no predicate.
    const name = responseWireFor(payloads, agg).find((wf) => wf.name === "name");
    expect(name && wireMask(name)).toBeUndefined();
  });

  it("aggregateWireMasked / responseMaskedFields detect the masked field", async () => {
    const agg = await maskedAgg();
    expect(aggregateWireMasked(agg)).toBe(true);
    expect(responseMaskedFields(agg, payloads).map((wf) => wf.name)).toEqual(["salary"]);
  });

  it("the serializer answers null for a caller the predicate refuses, and changes nothing", async () => {
    const files = await generateSystemFiles(SERVED);
    const text = [...files].find(([p]) => p.endsWith("/p.wire.ts"))![1];
    const js = ts
      .transpileModule(text.slice(text.indexOf("export function")), {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      })
      .outputText.replace(/^export /gm, "");
    // The kit's marks return their argument.
    const { pWire, pSnapshot } = new Function(
      "wire",
      "snapshot",
      `${js}\nreturn { pWire, pSnapshot };`,
    )(
      (v: unknown) => v,
      (v: unknown) => v,
    );
    const row = Object.freeze({ id: "1", name: "Ada", salary: 5, rowVersion: 1 });
    const may = { id: "u", role: "r", permissions: ["m.unmask"] };
    expect(pWire(row, may)).toEqual(row);
    expect(pWire(row, { ...may, permissions: [] })).toEqual({ ...row, salary: null });
    // Fail-closed: no caller at all.
    expect(pWire(row, null)).toEqual({ ...row, salary: null });
    expect(pSnapshot(row)).toEqual(row);
  });
});

describe("mask unless — node response schema", () => {
  it("admits the redacted null as `.nullish()`, so the field is not in the OpenAPI required set", async () => {
    const files = await generateSystemFiles(SERVED);
    const routes = [...files.entries()].find(([p]) => p.endsWith("/p.routes.ts"))?.[1];
    expect(routes).toBeDefined();
    // Every backend leaves a nullable response property out of `required`; a
    // `.nullable()` (present-but-null) spelling would keep it required on node.
    expect(routes).toContain("salary: z.number().nullish(),");
    expect(routes).not.toMatch(/salary: z\.number\(\)\.nullable\(\)/);
  });
});
