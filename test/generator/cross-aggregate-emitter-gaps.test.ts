// Three emitter defects that a value object holding a CROSS-AGGREGATE reference
// is the only shape to reach — the tail of freight audit D3 (#2881 fixed the
// import half and left these).
//
// What makes them one family: a `valueObject Berth { ship: Ship id }` forces a
// SECOND aggregate into places that had only ever seen one, and three emitters
// had each quietly assumed one.
//
//   A  a unit-test body naming a second aggregate emitted `Ship.create(...)`
//      with no import — node TS2304, python F821, dotnet CS0246, java
//      `cannot find symbol`.  Elixir needs no import — it spells the sibling
//      fully qualified (`D.Docking.Ship.create`) — but the function it names
//      is the sibling's PURE core, which was emitted only on an aggregate with
//      its OWN tests: `Ship.create/1 is undefined` at `mix test` (#3122).
//   B  python hydrated a CROSS-CONTEXT value object as an opaque column
//      (`berth=row.berth`) against flattened `berth_ship`/`berth_position`
//      columns — AttributeError on every read.  Node/dotnet/java were measured
//      correct on the same model, not assumed.
//   C  elixir emitted `create index(:docks, [:berth_ship])` on a table whose
//      value object collapses to ONE `:map` column — a migration that FAILS TO
//      APPLY.  The compile tier compiles migrations; it never applies them, so
//      this shipped green.
//
// A and C are reachable from the shipped `vo-id-reference` corpus fixture; the
// per-backend compile tiers own whether the projects BUILD, and this file owns
// the emitted SHAPE so a regression is a `npm test` failure in seconds.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

function fileEndingWith(files: Map<string, string>, suffix: string): string {
  if (suffix.endsWith(".py")) {
    const py = pyFile(files, suffix);
    if (py !== undefined) return py;
  }
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `no emitted file ends with ${suffix} — the probe is stale`).toBeDefined();
  return hit![1];
}

/** One context, two aggregates, and a value object holding a reference from one
 *  to the other — the smallest model whose unit test MUST name a sibling.
 *  Inline so the import question is answered here; the `vo-id-reference`
 *  corpus fixture now carries the same shape as its own unit block.  Note the
 *  elixir corpus leg runs `mix compile` on the PROD build, which never compiles
 *  `test/*.exs` — so the elixir half of that block is guarded by the shape
 *  test below, not by the corpus leg. */
const SIBLING = (platform: string) => `system Ports {
  subdomain Harbour { context Docking with scaffoldHandlers {
    aggregate Ship with crudish { name: string }
    published valueObject Berth { ship: Ship id  position: int }
    aggregate Dock with crudish {
      name: string
      berth: Berth
      test "an id carried by a value object survives construction" {
        let s = Ship.create(name: "Aurora")
        let d = Dock.create(name: "North", berth: Berth { ship: s.id, position: 3 })
        expect(d.berth.position).toBe(3)
      }
    }
    repository Ships for Ship { }
    repository Docks for Dock { }
  } }
  api DockingApi with scaffoldApi(of: Harbour)
  storage primary { type: postgres }
  resource dState { for: Docking, kind: state, use: primary }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Docking]
    dataSources: [dState]
    serves: DockingApi
    port: 4000
  }
}`;

describe("A — a unit-test body may name a second aggregate", () => {
  it("node imports the sibling aggregate from its own module", async () => {
    const src = fileEndingWith(await generateSystemFiles(SIBLING("node")), "docking/dock.test.ts");
    expect(src).toContain('import { Ship } from "./ship";');
    expect(src).toContain("Ship.create(");
  });

  it("a test body that names NO sibling keeps an import-clean header", async () => {
    // The other half of a conditional import: adding every aggregate
    // unconditionally would pass the cases above and put a dead import into
    // every generated test file.
    const src = fileEndingWith(
      await generateSystemFiles(`system Solo {
  subdomain S { context C with scaffoldHandlers {
    aggregate Widget with crudish {
      size: int
      test "size round-trips" {
        let w = Widget.create(size: 3)
        expect(w.size).toBe(3)
      }
    }
    aggregate Unrelated { label: string  create(label: string) { } }
    repository Widgets for Widget { }
    repository Unrelateds for Unrelated { }
  } }
  api SoloApi with scaffoldApi(of: S)
  storage primary { type: postgres }
  resource sState { for: C, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [C]
    dataSources: [sState]
    serves: SoloApi
    port: 4000
  }
}`),
      "c/widget.test.ts",
    );
    expect(src).not.toContain("./unrelated");
  });
});
