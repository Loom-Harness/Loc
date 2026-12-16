import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// Regression: a strict `>` / `<` numeric invariant on a NON-integer field
// (decimal / money) must emit a TRUE EXCLUSIVE wire/changeset bound on every
// backend — not the `n±1` inclusive fold, which the classifier only applies
// soundly to integer fields.  `weight > 0.5` on a decimal field previously
// emitted `z.number().min(1.5)` (and the .NET / Java / Ecto / pydantic
// equivalents), rejecting every valid value in the open interval (0.5, 1.5).
//
// The aggregate carries both a decimal field with strict bounds and an
// integer field with a strict bound, so each backend's assertions double as
// the byte-identical-integer control: `qty > 4` must still fold to the
// inclusive `>= 5` form the trick has always produced.
// ---------------------------------------------------------------------------

const DDL = (platform: string, port: number) => `
system Demo {
  subdomain S {
    context C with scaffoldHandlers {
      aggregate Parcel with crudish {
        weight: decimal
        qty: int
        invariant weight > 0.5
        invariant weight < 2.0
        invariant qty > 4
      }
      repository ParcelRepo for Parcel { }
    }
  }
  api ParcelApi with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable svc { platform: ${platformSource(platform)} contexts: [C] serves: ParcelApi dataSources: [cState] port: ${port} }
}
`;

async function filesFor(platform: string, port: number): Promise<Map<string, string>> {
  return await generateSystemFiles(DDL(platform, port));
}

function findFile(files: Map<string, string>, re: RegExp): string {
  const hit = [...files.entries()].find(([k]) => re.test(k));
  if (!hit) throw new Error(`no file matching ${re} — have:\n${[...files.keys()].join("\n")}`);
  return hit[1];
}

describe("strict numeric bound on a decimal field emits an exclusive validator", () => {
  it("zod (node/Hono): `.gt(0.5)` / `.lt(2)`, integer bound stays `.min(5)`", async () => {
    const files = await filesFor("node", 3000);
    const routes = findFile(files, /parcel\.routes\.ts$/i);
    expect(routes).toContain(
      '.refine((v: any) => v > 0.5, { message: "Weight must be greater than 0.5", params: { code: "field.greater-than", values: {"min":0.5} } })',
    );
    expect(routes).toContain(
      '.refine((v: any) => v < 2, { message: "Weight must be less than 2", params: { code: "field.less-than", values: {"max":2} } })',
    );
    expect(routes).toContain(".openapi({ exclusiveMinimum: 0.5, exclusiveMaximum: 2 })");
    // No inclusive decimal fold leaked through.
    expect(routes).not.toContain("v >= 1.5");
    // Integer strict bound is byte-identical to the legacy inclusive fold.
    expect(routes).toContain(
      '.refine((v: any) => v >= 5, { message: "Qty must be at least 5", params: { code: "field.min", values: {"min":5} } })',
    );
  });
});
