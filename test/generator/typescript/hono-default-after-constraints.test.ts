// Regression: a create field with BOTH a default and min/max invariants
// must render `.min(...).max(...).default(...)` — the `.default(...)` last.
//
// `z.coerce.number().default(3)` returns a `ZodDefault`, which no longer
// exposes `.min` / `.max`.  Emitting `.default(3).min(1)` is a type error
// that poisons the whole request object's inferred type, so every
// `body.<field>` collapses to `unknown` in the route handler.  The default
// is now applied after the single-field invariant chain.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
  system Sys {
    subdomain Ops {
      context Ops has handlers {
        aggregate Widget is optimisticallyConcurrent, has crud {
          name: string
          rating: int = 3
          invariant rating >= 1
          invariant rating <= 5
        }
      }
    }
    api TheApi has routes(of: Ops)
    storage primary { type: postgres }
    resource opsState { for: Ops, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Ops]
      resources: [opsState]
      port: 3000
      serves: TheApi
}
  }
`;

async function routesFile(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  const path = [...files.keys()].find((k) => k.endsWith("/widget.schemas.ts"));
  expect(path, "widget.schemas.ts not emitted").toBeDefined();
  return files.get(path!)!;
}

describe("Hono create schema — default applied after min/max", () => {
  it("renders .min().max().default(), never .default().min()", async () => {
    const routes = await routesFile();
    expect(routes).toContain(
      'rating: z.number().int().openapi({ format: "int32" })' +
        '.refine((v: any) => v >= 1, { message: "Rating must be at least 1", params: { code: "field.min", values: {"min":1} } })' +
        '.refine((v: any) => v <= 5, { message: "Rating must be at most 5", params: { code: "field.max", values: {"max":5} } })' +
        ".openapi({ minimum: 1, maximum: 5 }).default(3)",
    );
    // `[^\n]`, not `[^,]`: both the published `{ format: "int32" }` and the
    // per-bound `{ message: … }` put commas in the chain, and a comma-excluding
    // class would stop at the first one — turning this NEGATIVE assertion
    // vacuous instead of failing it.
    expect(routes).not.toMatch(/rating:[^\n]*\.default\([^)]*\)\.(?:min|max|refine)\(/);
  });
});
