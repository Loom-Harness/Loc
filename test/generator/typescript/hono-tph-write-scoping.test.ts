// TPH write paths must carry the `kind` discriminator (review-B D1).
//
// A TPH hierarchy shares ONE table.  Every READ a concrete repository emits is
// already `kind`-scoped (`eq(schema.vehicles.kind, "Car")`); the two WRITE
// paths were not:
//
//   delete(id)  ->  DELETE FROM vehicles WHERE id = $1
//   save(x)     ->  UPDATE vehicles SET … WHERE id = $1 AND version = $2
//
// so `carRepo.delete(id)` deleted a Truck row outright, and `carRepo.save(x)`
// on a truck's id took the UPDATE branch and rewrote that row's `kind` to
// "Car" while leaving the truck's own columns populated — a silently corrupted
// row, no error anywhere.  Foreign-subtype ids DO reach these methods: the
// polymorphic base reader hands each concrete repo a base id cast to that
// concrete's branded id, so the brand is laundered, not enforced.
//
// The existence PROBE stays unscoped on purpose — it decides insert-vs-update,
// which is a primary-key question about the whole shared table.  A kind-scoped
// probe would answer "no row" for a foreign id and then INSERT a duplicate id.
// The guard belongs on the write.

import { describe, expect, it } from "vitest";
import { scopeFn } from "../../_helpers/drizzle-scope.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

// TPH is a HOSTED capability — `validateInheritanceStorage` reports
// `loom.tph-backend-unsupported` when no TPH-capable backend deployable hosts
// the context — so the fixture declares the deployable and emits through the
// system orchestrator.  The map is re-keyed to drop the deployable directory,
// so every assertion below reads a project-relative path.  Same
// disposition as the sibling `hono-tph-capability-filter.test.ts`.
async function gen(contextSrc: string): Promise<Map<string, string>> {
  const files = await generateSystemFiles(
    withPlurals(`
    system Fleets {
      subdomain D {
        ${contextSrc}
      }
      storage primary { type: postgres }
      resource fleetState { for: Fleet, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Fleet]
        dataSources: [fleetState]
        port: 3000
      serves: none
      }
    }
  `),
  );
  return new Map([...files].map(([k, v]) => [k.replace(/^api\//, ""), v]));
}

const TPH = `
  context Fleet has handlers {
    abstract aggregate Vehicle is optimisticallyConcurrent {
      name: string
    }
    aggregate Car extends Vehicle is optimisticallyConcurrent, has crud {
      doors: int
    }
    aggregate Truck extends Vehicle is optimisticallyConcurrent, has crud {
      payloadKg: int
    }
  }
`;

// A plain (non-TPH) aggregate — the byte-identical control.
const PLAIN = `
  context Fleet has handlers {
    aggregate Bike is optimisticallyConcurrent, has crud {
      name: string
    }
  }
`;

describe("TPH write paths carry the kind discriminator (Hono/Drizzle)", () => {
  it("delete scopes by kind as well as id", async () => {
    const files = await gen(TPH);
    const car = files.get("fleet/car.repository.ts") ?? "";
    const truck = files.get("fleet/truck.repository.ts") ?? "";
    expect(car, "concrete repository emitted").not.toEqual("");

    const carDelete = car.split("\n").find((l) => l.includes("this.db.delete(")) ?? "";
    expect(carDelete).toContain("eq(schema.vehicles.id, id)");
    expect(carDelete).toContain("carScope({ write: true })");
    // The write scope is the `kind` scope alone, spelled once in the helper.
    expect(scopeFn(files, "carScope")).toContain(
      'if (use.write) return eq(schema.vehicles.kind, "Car");',
    );

    // …and the sibling concrete scopes to ITS OWN kind, not the first one.
    const truckDelete = truck.split("\n").find((l) => l.includes("this.db.delete(")) ?? "";
    expect(truckDelete).toContain("truckScope({ write: true })");
  });

  it("the guarded UPDATE in save scopes by kind, so a foreign row is never rewritten", async () => {
    const files = await gen(TPH);
    const car = files.get("fleet/car.repository.ts") ?? "";
    const update = car.split("\n").find((l) => l.includes("tx.update(schema.vehicles)")) ?? "";
    expect(update, "guarded update emitted").not.toEqual("");
    expect(update).toContain("eq(schema.vehicles.rowVersion, expected)");
    expect(update).toContain("carScope({ write: true })");
    // Zero rows matched -> the same ConcurrencyError a lost race raises, rather
    // than a silent overwrite.
    expect(car).toContain('throw new ConcurrencyError("Car"');
  });

  it("the existence probe stays unscoped — it is a primary-key question", async () => {
    const files = await gen(TPH);
    const car = files.get("fleet/car.repository.ts") ?? "";
    const probe = car.split("\n").find((l) => l.includes("const existingRow =")) ?? "";
    expect(probe, "existence probe emitted").not.toEqual("");
    expect(probe).toContain("eq(schema.vehicles.id, car.id)");
    // A kind-scoped probe would answer "no row" for a foreign id and then
    // INSERT a duplicate primary key.
    expect(probe).not.toContain("kind");
  });

  it("a non-TPH aggregate's writes are untouched", async () => {
    const files = await gen(PLAIN);
    const bike = files.get("fleet/bike.repository.ts") ?? "";
    expect(bike, "repository emitted").not.toEqual("");
    const del = bike.split("\n").find((l) => l.includes("this.db.delete(")) ?? "";
    expect(del).toContain("eq(schema.bikes.id, id)");
    expect(del).not.toContain("kind");
    const update = bike.split("\n").find((l) => l.includes("tx.update(schema.bikes)")) ?? "";
    expect(update).toContain("eq(schema.bikes.rowVersion, expected)");
    expect(update).not.toContain("kind");
  });
});
