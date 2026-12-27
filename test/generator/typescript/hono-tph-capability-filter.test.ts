// A capability `filter` on an aggregate that participates in a TPH hierarchy.
//
// Three defects lived here, all one root cause — a subtype's inherited identity
// stopped at its FIELD LIST — and each shipped SILENTLY (no compile error, no
// diagnostic, and the emitted SQL returns the rows the filter exists to hide):
//
//   F2-CB-C4  a criterion reading a BASE-declared field emitted no predicate at
//             all.  The base's fields are merged onto the subtype by the ENRICH
//             pass (phase ⑥), which runs AFTER expression lowering (⑤b) — so
//             `this.retired` on the subtype typed as the `string` fallback, the
//             Drizzle boolean-column path rejected it, and `contextFilterPredicate`
//             returned `null`, dropping the WHOLE conjunction.
//   F2-CB-C3  the predicate was lowered against `schema.<subtypePlural>` — a
//             table object that does not exist under TPH (7 × TS2339), while the
//             read it is AND-ed into selects from the shared base table.
//   F2-CB-C12 the polymorphic base reader read the shared table directly, so it
//             applied none of the filters both concrete repositories apply.
//
// The corpus never paired inheritance with a filter (tph.ddd / inheritance.ddd
// carry neither `filter` nor `tenantOwned`), which is why no compile gate ever
// reached any of them.

import { describe, expect, it } from "vitest";
import { scopeFn } from "../../_helpers/drizzle-scope.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

// TPH is a HOSTED capability — `validateInheritanceStorage` reports
// `loom.tph-backend-unsupported` when no TPH-capable backend deployable hosts
// the context — so the fixture declares the deployable and emits through the
// system orchestrator.  The map is re-keyed to drop the deployable directory,
// so every assertion below reads a project-relative path.
async function gen(rawContextSrc: string): Promise<Map<string, string>> {
  // `routes(of: D)` routes through the handlers `handlers` writes.
  const contextSrc = rawContextSrc.replace(
    /\bcontext\s+([A-Z]\w*)\s*\{/g,
    "context $1 has handlers {",
  );
  const files = await generateSystemFiles(
    withPlurals(`
    system Fleets {
      subdomain D {
        ${contextSrc}
      }
  api DApi has routes(of: D)
      storage primary { type: postgres }
      resource fleetState { for: Fleet, kind: state, use: primary }
      deployable api { platform: node
        contexts: [Fleet]
        dataSources: [fleetState]
        port: 3000 serves: DApi
      }
    }
  `),
  );
  return new Map([...files].map(([k, v]) => [k.replace(/^api\//, ""), v]));
}

/** `abstract Vehicle { name, retired }` + `Car extends Vehicle` carrying a
 *  capability filter.  `criterionOn` picks whose field the criterion reads. */
const hierarchy = (criterionBody: string): string => `
  context Fleet {
    criterion Live of Car = ${criterionBody}
    abstract aggregate Vehicle {
      name: string
      retired: bool
    }
    aggregate Car extends Vehicle {
      doors: int
      filter Live
    }
    aggregate Truck extends Vehicle {
      payloadKg: int
    }
  }
`;

describe("TPH × capability filter (Hono/Drizzle)", () => {
  it("a criterion reading a BASE-declared field still emits its predicate", async () => {
    const files = await gen(hierarchy("not this.retired"));
    const repo = nodeFile(files, "db/repositories/car-repository.ts") ?? "";
    expect(repo, "concrete repository emitted").not.toEqual("");
    // The criterion body is rendered into Car's scope helper, and `retired`
    // must be typed `bool` for the boolean-column path to accept it.  Before the
    // fix there was NO `retired` predicate on any read.
    expect(scopeFn(files, "carScope"), "the base field lowers as a boolean column").toContain(
      "not(eq(schema.vehicles.retired, true))",
    );
    // Every root read AND-s the helper in — not just one of them.
    const applied = [...repo.matchAll(/carScope\(\)/g)].length;
    expect(applied, "the scope is applied to findById, findManyByIds and all").toBeGreaterThan(2);
  });

  it("the predicate targets the shared TPH table, not the subtype's own plural", async () => {
    const files = await gen(hierarchy("this.doors > 0"));
    const repo = nodeFile(files, "db/repositories/car-repository.ts") ?? "";
    expect(repo, "concrete repository emitted").not.toEqual("");
    // `schema.cars` is not exported by the generated schema at all under TPH —
    // the hierarchy has ONE table, `vehicles`.
    expect(repo, "no read references a subtype table object").not.toContain("schema.cars");
    const schema = nodeFile(files, "db/schema.ts") ?? "";
    expect(schema, "the schema exports the shared base table").toContain("export const vehicles");
    expect(schema, "and exports no subtype table").not.toContain("export const cars");
  });

  it("a principal-referencing filter is also lowered against the shared table", async () => {
    // The tenancy shape: this is the one that produced 7 × TS2339, because a
    // principal filter never reifies to a criterion fn (no `currentUser` in a
    // module-level fn's scope) and therefore always inlines the table name.
    const files = await generateSystemFiles(
      withPlurals(`
      system Fleets {
        user { id: guid  tenantId: string }
        auth { provider: keycloak  enforcement: opt }
        subdomain D {
          tenancy using Org
          context Accounts has handlers {
            aggregate Org is optimisticallyConcurrent { title: string }
          }
          context Fleet has handlers {
            abstract aggregate Vehicle is tenantOwned, optimisticallyConcurrent {
              name: string
            }
            aggregate Car extends Vehicle is tenantOwned, optimisticallyConcurrent {
              doors: int
            }
            aggregate Truck extends Vehicle is tenantOwned, optimisticallyConcurrent {
              payloadKg: int
            }
          }
        }
        api A has routes(of: D)
        storage primary { type: postgres }
        resource fleetState { for: Fleet, kind: state, use: primary }
        resource accountsState { for: Accounts, kind: state, use: primary }
        deployable d {
          platform: node
          contexts: [Fleet, Accounts]
          dataSources: [fleetState, accountsState]
          serves: A
          port: 4000
          auth: required
          tenant: user.tenantId
        }
      }
    `),
    );
    for (const [file, table] of [
      ["d/db/repositories/car-repository.ts", "cars"],
      ["d/db/repositories/truck-repository.ts", "trucks"],
    ] as const) {
      const repo = nodeFile(files, file) ?? "";
      expect(repo, `${file} emitted`).not.toEqual("");
      const fn = `${table.slice(0, -1)}Scope`;
      expect(repo, `${file} reads through its scope helper`).toContain(
        `${fn}({ by: this.#work.caller })`,
      );
      expect(scopeFn(files, fn), `${fn} scopes by tenant on the shared table`).toContain(
        "eq(schema.vehicles.tenantId, whose(use).operatingTenant)",
      );
      expect(repo, `${file} must not name schema.${table}`).not.toContain(`schema.${table}`);
    }
  });

  it("the polymorphic base reader applies each concrete's filter, guarded by its kind", async () => {
    const files = await gen(hierarchy("not this.retired"));
    const base = nodeFile(files, "db/repositories/vehicle-repository.ts") ?? "";
    expect(base, "base reader emitted").not.toEqual("");
    // One select over the shared table per read …
    const reads = base.match(/\.from\(schema\.vehicles\)[^;]*;/g) ?? [];
    expect(reads.length, "findById, findAll, findPage's count and rows").toBe(4);
    // … and every one of them calls the polymorphic scope helper …
    for (const read of reads) expect(read).toContain("vehicleScope()");
    // … which carries Car's filter, hosted on the root and guarded so it
    // narrows Car rows only — a Truck row passes it untouched.
    const scope = scopeFn(files, "vehicleScope");
    expect(scope, "Car's filter is kind-guarded").toContain(
      'or(not(eq(schema.vehicles.kind, "Car")), ',
    );
    expect(scope, "Truck declares no filter, so no Truck guard").not.toContain('"Truck")');
  });

  it("a query-time projection `from <TPH base>` applies each concrete's filter, kind-guarded", async () => {
    const src = hierarchy("not this.retired").replace(
      /\n {2}\}\n$/,
      `
    projection VehicleCount {
      n: int
      from Vehicle as v
      select n = count()
    }
  }
`,
    );
    const files = await gen(src);
    const proj = files.get("host/query-projections.store.ts") ?? "";
    expect(proj, "query projections emitted").not.toEqual("");
    expect(proj, "the count reads through the polymorphic scope helper").toContain(
      "vehicleScope()",
    );
    expect(scopeFn(files, "vehicleScope"), "Car's filter narrows Car rows of the count").toContain(
      'or(not(eq(schema.vehicles.kind, "Car")), ',
    );
  });
});
