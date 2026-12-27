// A capability on an abstract base applies to every concrete subtype
// (D-INHERITED-CAPABILITIES).  `Truck extends Vehicle`, `Vehicle with
// softDeletable`: every Truck read must hide soft-deleted rows, and
// `ignoring softDeletable` on a Truck read (here the natural-key
// `Trucks.getBy(plate: …)`) must lift exactly that filter.
//
// The base's filter used to reach no concrete on node, python, java, elixir or
// Dapper — the subtype carried the `is_deleted` column and nothing read it —
// and `ignoring softDeletable` on the concrete was refused as an unknown
// capability.  The merge happens once in the IR (`inheritBaseCapabilities`),
// so each backend below is asserting the same IR fact through its own
// emitter.

import { describe, expect, it } from "vitest";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import { ectoScope } from "../_helpers/ecto-scope.js";
import { generateSystemFilesUnchecked } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

type Layout = "sharedTable" | "ownTable";

function model(platform: string, layout: Layout, extra = ""): string {
  return `
system Fleets {
  subdomain D {
    context Fleet has handlers {
      abstract aggregate Vehicle is softDeletable {
        name: string
        plate: string
        unique (plate)
      }
      aggregate Car extends Vehicle { seats: int }
      aggregate Truck extends Vehicle { payload: int }
      query PlateAll { plate: string }
      queryHandler PlateAll(q: PlateAll): Truck {
        let t = Truck.getBy(plate: q.plate) ignoring softDeletable
        return t
      }
      ${extra}
    }
  }
  storage primary { type: postgres }
  resource fleetState { for: Fleet, kind: state, use: primary, inheritanceUsing: { Vehicle: ${layout} } }
  deployable api { platform: ${platformSource(platform)} contexts: [Fleet] dataSources: [fleetState] port: 3000  serves: none }
}`;
}

async function gen(platform: string, layout: Layout): Promise<Map<string, string>> {
  const files = await generateSystemFilesUnchecked(
    withPlurals(model(platform, layout)),
    "the capability table refuses `softDeletable` on an abstract base (no behavioural fixture runs it); this pins the emitter for the day one does",
  );
  return new Map([...files].map(([k, v]) => [k.replace(/^api\//, ""), v]));
}

const file = (files: Map<string, string>, suffix: string): string => {
  if (suffix.endsWith(".py")) {
    const py = pyFile(files, suffix);
    if (py !== undefined) return py;
  }
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  expect(hit, `${suffix} emitted`).toBeDefined();
  return hit![1];
};

/** The single emitted line that contains every one of `needles`. */
const lineWith = (src: string, ...needles: string[]): string => {
  const hits = src.split("\n").filter((l) => needles.every((n) => l.includes(n)));
  expect(hits, `exactly one line containing ${needles.join(" + ")}`).toHaveLength(1);
  return hits[0]!;
};

describe.each<Layout>(["sharedTable", "ownTable"])("inherited softDeletable — %s", (layout) => {
  const tph = layout === "sharedTable";
  const table = tph ? "vehicles" : "trucks";

  it("node (drizzle)", async () => {
    const files = await gen("node", layout);
    const repo = inlineDrizzleScope(files, file(files, "fleet/truck.repository.ts"));
    expect(lineWith(repo, "truckRows", `inArray(schema.${table}.id, ids)`)).toContain(
      `not(eq(schema.${table}.isDeleted, true))`,
    );
    expect(lineWith(repo, `schema.${table}.plate, plate`)).not.toContain("isDeleted");
  });

  it("node (mikroorm)", async () => {
    const files = await gen("node { persistence: mikroorm }", layout);
    const entities = file(files, "host/entities.ts");
    const repo = file(files, "fleet/truck.repository.ts");
    // The base's filter is a named default filter on the schema(s) the rows are
    // read through: the one root schema under TPH, each concrete's under TPC.
    const declared = entities.match(
      /"softDeletable": \{ name: "softDeletable", cond: \(\) => \(\{ isDeleted: false \}\)/g,
    );
    expect(declared).toHaveLength(layout === "sharedTable" ? 1 : 2);
    // So no read carries it by hand, and the bypassing read switches it off by name.
    expect(lineWith(repo, "em.find(", "{ id: { $in: ids")).not.toContain("isDeleted");
    expect(lineWith(repo, "{ plate: plate }")).toContain('{ filters: { "softDeletable": false } }');
  });

  it("python (sqlalchemy)", async () => {
    const files = await gen("python", layout);
    // The read-scope hook hosts the base's filter: on the root row class
    // under TPH (it reaches every subclass), on Truck's own row under TPC.
    const host = layout === "sharedTable" ? "VehicleRow" : "TruckRow";
    const scope = file(files, "app/db/read_scope.py");
    expect(scope).toContain(
      `criteria.append(with_loader_criteria(${host}, lambda cls: not_(cls.is_deleted), include_aliases=True))`,
    );
    expect(scope).toContain('if not _bypassed("softDeletable", ignoring):');
    const repo = file(files, "db/repositories/truck_repository.py");
    expect(lineWith(repo, ".plate == plate")).toContain('ignoring=frozenset({"softDeletable"})');
  });

  it("elixir (ecto)", async () => {
    const files = await gen("elixir", layout);
    const repo = file(files, "fleet/truck_repository.ex");
    // Both reads start from Truck's schema scope, where `Repo.prepare_query/3`
    // applies the inherited filter unless the read's `skip_filters:` lifts it.
    const byId = lineWith(repo, "RepoRecords.one(", "truck.id == ^id");
    expect(byId).toContain("Api.Fleet.Truck.base_query()");
    expect(byId).not.toContain("skip_filters");
    expect(ectoScope(files, "Api.Fleet.Truck")).toContain("not record.is_deleted");
    // The bypassing find lifts exactly that filter.
    expect(lineWith(repo, "truck.plate == ^plate")).toContain("Api.Fleet.Truck.base_query()");
    expect(repo).toContain("RepoRecords.one(query, skip_filters: [:soft_deletable])");
    expect(ectoScope(files, "Api.Fleet.Truck", ["soft_deletable"])).not.toContain("is_deleted");
  });

  it("java (hibernate)", async () => {
    const files = await gen("java", layout);
    // Truck has a read that bypasses the filter, so it renders as a named,
    // auto-enabled Hibernate filter rather than an unconditional restriction.
    // Under TPH it is hosted on the root, where Hibernate applies it to every
    // read of the table — `from Vehicle` and `find(Vehicle.class, id)` too; a
    // subclass `@Filter` reaches only queries of that subclass.
    const host = tph ? file(files, "/Vehicle.java") : file(files, "/Truck.java");
    expect(host).toContain('@Filter(name = "softDeletable", condition = "not (is_deleted)")');
    if (tph) expect(file(files, "/Truck.java")).not.toContain("@Filter");
    const impl = file(files, "/TruckRepositoryImpl.java");
    expect(impl).toContain('session.disableFilter("softDeletable");');
    // Car never bypasses it: under TPC an unconditional restriction on its own
    // table; under TPH the root's one filter already covers Car's rows.
    if (!tph) expect(file(files, "/Car.java")).toContain(`@SQLRestriction("not (is_deleted)")`);
    else expect(file(files, "/Car.java")).not.toContain("@SQLRestriction");
  });

  it(".NET (dapper)", async () => {
    const repo = inlineDapperScope(
      file(
        await gen("dotnet { persistence: dapper }", layout),
        "Infrastructure/Repositories/TruckRepository.cs",
      ),
    );
    // The SELECT list names `is_deleted` either way; only the WHERE clause counts.
    const where = (l: string): string => l.slice(l.indexOf(" WHERE "));
    expect(where(lineWith(repo, "WHERE id = @id"))).toContain("(NOT is_deleted)");
    expect(where(lineWith(repo, "(plate = @plate)"))).not.toContain("is_deleted");
  });

  it(".NET (ef core)", async () => {
    const files = await gen("dotnet", layout);
    const repo = file(files, "Infrastructure/Repositories/TruckRepository.cs");
    // The bypass names the filter EF actually registered — under TPH that is
    // the root's own `IsDeletedFilter`, not a `Truck_`-prefixed copy, which
    // would leave the root's filter active.
    expect(lineWith(repo, "x.Plate == plate")).toContain('IgnoreQueryFilters(["IsDeletedFilter"])');
    if (tph) {
      const root = file(files, "Configurations/VehicleConfiguration.cs");
      expect(root).toContain('builder.HasQueryFilter("IsDeletedFilter", x => !x.IsDeleted);');
      // Registered once on the root, never re-registered per concrete.
      expect(root).not.toContain("Truck_IsDeletedFilter");
      expect(root).not.toContain("Car_IsDeletedFilter");
    } else {
      for (const c of ["Car", "Truck"]) {
        expect(file(files, `Configurations/${c}Configuration.cs`)).toContain(
          'builder.HasQueryFilter("IsDeletedFilter", x => !x.IsDeleted);',
        );
      }
    }
  });
});
