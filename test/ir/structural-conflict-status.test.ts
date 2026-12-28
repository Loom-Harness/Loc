// M-T3.4(a) — the structural-conflict built-ins (`UniquenessConflict` /
// `ConcurrencyConflict` / `Disallowed` / `Referenced`, expressible-builtins
// §3) route their HTTP status through the SAME `httpStatus <Error> <Code>`
// override path as user errors. Absent an override each resolves to 409 (the
// hardcoded literal every backend used to emit); an override retargets BOTH the
// runtime arm and the OpenAPI declaration, so the two can no longer drift.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { writeOutRefusals } from "../_helpers/declared-refusals.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

// An Order with a `unique` key (→ UniquenessConflict) and a `when`-gated
// operation (→ Disallowed), surfaced by an api that can carry `httpStatus`
// overrides.
const SYS = (apiBody: string) => `
  system Shop {
    subdomain Sales {
      context Shop has handlers {
        enum OrderStatus { Draft, Shipped, Cancelled }
        aggregate Order is optimisticallyConcurrent, has crud {
          code: string
          status: OrderStatus
          unique (code)
          operation cancel() when this.status != Shipped && this.status != Cancelled {
            status := Cancelled
          }
        }
      }
    }
    api SalesApi has routes(of: Sales) ${apiBody}
    storage pg { type: postgres }
    resource shopState { for: Shop, kind: state, use: pg }
    deployable api { platform: node, contexts: [Shop], dataSources: [shopState], port: 4000, serves: SalesApi }
  }
`;

const fold = async (apiBody: string) => {
  const { model } = await parseString(SYS(apiBody), { validate: false });
  return enrichLoomModel(lowerModel(model)).systems[0]!.structuralErrorStatuses;
};

describe("structural-conflict status — app-wide fold (enrichment)", () => {
  it("defaults every structural conflict to 409 when no `httpStatus` override is declared", async () => {
    expect(await fold("")).toEqual({
      UniquenessConflict: 409,
      ConcurrencyConflict: 409,
      Disallowed: 409,
      Referenced: 409,
    });
  });

  it("applies a `httpStatus <StructuralConflict> <Code>` override, leaving the rest at 409", async () => {
    expect(
      await fold("{ httpStatus UniquenessConflict -> 422 httpStatus Disallowed -> 423 }"),
    ).toEqual({
      UniquenessConflict: 422,
      ConcurrencyConflict: 409,
      Disallowed: 423,
      Referenced: 409,
    });
  });
});

describe("structural-conflict status — Hono route translation", () => {
  const errorAnswers = async (apiBody: string) => {
    const files = await generateSystemFiles(SYS(apiBody));
    return [...files.entries()].find(([p]) => p.endsWith("platform/error-answers.ts"))?.[1] ?? "";
  };

  const apiRoutes = async (apiBody: string) => {
    const files = await generateSystemFiles(SYS(apiBody));
    const routes = [...files.entries()].find(([p]) => p.endsWith("sales-api/routes.ts"))?.[1];
    return writeOutRefusals(routes ?? "");
  };

  it("emits the hardcoded 409 for the unique + when arms with no override (byte-identical default)", async () => {
    const routes = await errorAnswers("");
    expect(routes).toContain(
      'return problem(409, "Conflict", "A resource with these values already exists.", "problem.unique-conflict");',
    );
    expect(routes).toContain(
      'return problem(409, "Disallowed", err.message, "problem.state-gate");',
    );
    // The when-gated operation route declares 409 in OpenAPI (unchanged default).
    expect(await apiRoutes("")).toMatch(/409: \{ description: "Conflict"/);
  });

  it("retargets both the runtime arm and the OpenAPI declaration under an override", async () => {
    const routes = await errorAnswers(
      "{ httpStatus UniquenessConflict -> 422 httpStatus Disallowed -> 423 }",
    );
    // Runtime arms move to the overridden status.
    expect(routes).toContain(
      'return problem(422, "Conflict", "A resource with these values already exists.", "problem.unique-conflict");',
    );
    expect(routes).toContain(
      'return problem(423, "Disallowed", err.message, "problem.state-gate");',
    );
    // The `problem` helper's status union widens to exactly the emitted set.
    // Versioning is default-on (M-T3.4), so the update path's ConcurrencyConflict
    // arm keeps 409 in the union (only Uniqueness/Disallowed were overridden).
    // 400 is absent: the domain floor is 422 (RS-15) and this handler emits no
    // malformed-body arm, so the union carries no member it never uses —
    // `error-status-tiers.test.ts` gates that invariant generically.
    expect(routes).toMatch(/const problem = \(status: 403 \| 404 \| 409 \| 422 \| 423 \| 500,/);
    // The when-gated operation route declares 423 (Disallowed) in OpenAPI, with
    // its real reason phrase.
    expect(
      await apiRoutes("{ httpStatus UniquenessConflict -> 422 httpStatus Disallowed -> 423 }"),
    ).toMatch(/423: \{ description: "Locked"/);
  });
});

describe("structural-conflict status — reserved-name guard (validator)", () => {
  const warnings = async (contextBody: string): Promise<string[]> => {
    const src = `
      system Shop {
        subdomain Sales {
          context Shop has handlers {
            ${contextBody}
            aggregate Order is optimisticallyConcurrent { code: string }
          }
        }
        api SalesApi has routes(of: Sales)
        storage pg { type: postgres }
        resource shopState { for: Shop, kind: state, use: pg }
        deployable api { platform: node, contexts: [Shop], dataSources: [shopState], port: 4000, serves: SalesApi }
      }
    `;
    const { model } = await parseString(src, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.reserved-structural-error-name")
      .map((d) => d.message);
  };

  it("warns when a user `error` collides with a structural-conflict built-in name", async () => {
    const w = await warnings("error UniquenessConflict { field: string }");
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("UniquenessConflict");
    expect(w[0]).toContain("reserved");
  });

  it("is silent for a non-colliding user error name", async () => {
    expect(await warnings("error OutOfStock { sku: string }")).toEqual([]);
  });
});
