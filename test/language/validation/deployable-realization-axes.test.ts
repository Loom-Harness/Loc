import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseHelper } from "../../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// D-REALIZATION-AXES — the `platform: <name> { … }` block carries the one
// realization axis, `persistence:`.  This is DSL-surface + validation only:
// the grammar admits the block, lowering normalizes the default, and the
// validator enforces R1 (out-of-menu, against the live adapter menu).  Every
// menu is stub-free, so any out-of-menu value is rejected as "not available".
// Each backend has one directory layout, so the block takes no layout clause.
// ---------------------------------------------------------------------------

async function parse(source: string) {
  const services = createDddServices(NodeFileSystem);
  const doc = await parseHelper(services.Ddd)(source, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    model: doc.parseResult.value as Model,
  };
}

const sys = (platformClause: string) => `
  system S {
    subdomain M { context C { } }
    deployable api { platform: ${platformClause}${platformClause.startsWith("elixir") ? " design: coreComponents" : ""}, contexts: [C], port: 3000, serves: none }
  }
`;

describe("realization axes — grammar admits the block", () => {
  it("parses a `persistence:` block (values gated by validator, not parser)", async () => {
    const { errors, model } = await parse(sys("dotnet { persistence: efcore }"));
    expect(errors).toEqual([]);
    expect(model).toBeDefined();
  });

  it("parses a trailing-comma block", async () => {
    const { errors } = await parse(sys("dotnet { persistence: efcore, }"));
    expect(errors).toEqual([]);
  });

  it("refuses a `directoryLayout:` clause — the layout is not a knob", async () => {
    // Each backend has one layout; the clause is gone from the grammar, so it
    // is a parse error on its own and beside `persistence:`.
    for (const clause of [
      "node { directoryLayout: byFeature }",
      "dotnet { persistence: efcore, directoryLayout: byLayer }",
    ]) {
      const { errors } = await parse(sys(clause));
      expect(
        errors.some((e) => /directoryLayout/.test(e)),
        clause,
      ).toBe(true);
    }
  });

  it("bare `platform: dotnet` still parses with zero errors (regression)", async () => {
    const { errors } = await parse(sys("dotnet"));
    expect(errors).toEqual([]);
  });

  it('a pin carries a block: `platform: "node@v5" { persistence: drizzle }`', async () => {
    const { errors } = await parse(sys(`"node@v5" { persistence: drizzle }`));
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Regression (B5): an unrecognized (typo'd) quoted `platform:` used to CRASH
// validation.  R3's `resolveStyleLayoutCompat(family, …)` called
// `adaptersFor(family)`, which derefs the surface `platformFor(family)`
// returns — `undefined` for a name that isn't a known backend family — throwing
// a TypeError.  Because the whole document is validated in one function, that
// throw wiped EVERY diagnostic for the file (surfacing only "An error occurred
// during validation: Cannot read properties of undefined (reading 'adapters')").
// The guard now returns quietly for a non-backend family, leaving
// `checkDeployablePlatform`'s own unknown-platform diagnostic to stand.
// ---------------------------------------------------------------------------
describe("unknown quoted platform — no validator crash (B5)", () => {
  it("an unknown quoted platform yields the unknown-platform diagnostic, not a crash", async () => {
    const { errors } = await parse(sys('"totallybogus"'));
    expect(errors.some((e) => /An error occurred during validation/.test(e))).toBe(false);
    expect(errors.some((e) => /Unknown platform 'totallybogus'/.test(e))).toBe(true);
  });

  it("other unrelated errors in the same document still surface (crash used to wipe them)", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M { context C { } }
        deployable api { platform: "totallybogus", contexts: [C], port: 3000 }
        theme { primary: "red" }
      }
    `);
    expect(errors.some((e) => /An error occurred during validation/.test(e))).toBe(false);
    expect(errors.some((e) => /Unknown platform 'totallybogus'/.test(e))).toBe(true);
    expect(errors.some((e) => /theme 'primary' must be a CSS hex color/.test(e))).toBe(true);
  });
});

describe("realization axes — R1 out-of-menu", () => {
  it("accepts `persistence: dapper` on dotnet (real since Phase 5c)", async () => {
    // The R1 menu now lists dapper as a real adapter; feature-level gating
    // (loom.dapper-unsupported) lives in the IR validator, not here.
    const { errors } = await parse(sys("dotnet { persistence: dapper }"));
    expect(errors.some((e) => /persistence: dapper/.test(e))).toBe(false);
  });

  it("rejects a removed persistence value (`marten` on dotnet) as not available", async () => {
    // The marten stub was removed; it is now a wholly-unknown value.
    const { errors } = await parse(sys("dotnet { persistence: marten }"));
    expect(errors.some((e) => /persistence: marten.*is not available/.test(e))).toBe(true);
    expect(errors.some((e) => /'efcore'/.test(e))).toBe(true);
  });

  it("rejects a wholly-unknown value as unknown", async () => {
    const { errors } = await parse(sys("dotnet { persistence: bogusdb }"));
    expect(errors.some((e) => /persistence: bogusdb.*is not available/.test(e))).toBe(true);
  });

  it("accepts the real default values on dotnet", async () => {
    const { errors } = await parse(sys("dotnet { persistence: efcore }"));
    expect(errors).toEqual([]);
  });

  it("rejects any axis on a frontend platform (no realization axes there)", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M { context C { } }
        ui W { page Home() { route: "/" body: Heading { "hi" } } }
        deployable api { platform: node, contexts: [C], port: 3000, serves: none
}
        deployable web { platform: web { persistence: efcore } design: mantine, targets: api, ui: W, port: 3001 }
      }
    `);
    expect(errors.some((e) => /persistence: efcore.*not available on platform 'web'/.test(e))).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// `platform: elixir` generates plain Phoenix LiveView on Ecto (the Ash
// foundation was removed).  A bare `platform: elixir` parses, lowers, and
// validates without error; the Ash-era `persistence: ashPostgres` value is
// simply out-of-menu now — R1 rejects it against elixir's single data layer
// (`ecto`).
// ---------------------------------------------------------------------------
describe("realization axes — elixir is plain Ecto/Phoenix (Ash removed)", () => {
  it("accepts a bare `platform: elixir`", async () => {
    const { errors } = await parse(sys("elixir"));
    expect(errors).toEqual([]);
  });

  it("rejects the retired `phoenix` platform alias (D-ELIXIR-PLATFORM)", async () => {
    const { errors } = await parse(sys('"phoenix"'));
    expect(errors.some((e) => /Unknown platform 'phoenix'/.test(e))).toBe(true);
  });

  it("rejects `persistence: ashPostgres` on elixir (out-of-menu — ecto only)", async () => {
    const { errors } = await parse(sys("elixir { persistence: ashPostgres }"));
    expect(errors.some((e) => /persistence: ashPostgres.*platform 'elixir'.*'ecto'/.test(e))).toBe(
      true,
    );
  });

  it("accepts `persistence: ecto` on elixir (the only data layer)", async () => {
    const { errors } = await parse(sys("elixir { persistence: ecto }"));
    expect(errors).toEqual([]);
  });

  it("dotnet persistence is unaffected", async () => {
    expect((await parse(sys("dotnet { persistence: efcore }"))).errors).toEqual([]);
    expect((await parse(sys("dotnet { persistence: dapper }"))).errors).toEqual([]);
  });
});
