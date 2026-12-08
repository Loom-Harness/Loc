import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// A context or api package may not take a folder name `app/` already owns: a
// `main` package would shadow `app/main.py` (uvicorn then finds no `app`), and
// `host` / `platform` / `kernel` are the shared units.  The value-object
// models of a context's `schemas.py` import the shared `WireInstant` alias
// rather than spelling it bare.
// This is a string-tier check on emitted layout (absence of a shadowing
// package, an import line) that no booted tier observes for a model this small.

const SYSTEM = `
system Shop {
  subdomain Sales {
    context Main {
      valueobject Window { label: string  until: datetime? }
      aggregate Thing with crudish { name: string  window: Window }
      repository Things for Thing { }
    }
    context Host {
      aggregate Slot with crudish { name: string }
      repository Slots for Slot { }
    }
  }
  api MainApi from Sales
  storage pg { type: postgres }
  resource mainState { for: Main, kind: state, use: pg }
  resource hostState { for: Host, kind: state, use: pg }
  deployable d { platform: python  contexts: [Main, Host]  serves: MainApi  dataSources: [mainState, hostState]  port: 4000 }
}
`;

const ROUTE_NAMES = `
system Shop {
  subdomain Sales {
    context Fleet {
      aggregate A with crudish { name: string }
      repository As for A { }
      aggregate Route with crudish { name: string }
      repository Routes for Route { }
    }
  }
  api FleetApi from Sales
  storage pg { type: postgres }
  resource fleetState { for: Fleet, kind: state, use: pg }
  deployable d { platform: python  contexts: [Fleet]  serves: FleetApi  dataSources: [fleetState]  port: 4000 }
}
`;

describe("python — an aggregate's routes module never takes a keyword or an api module name", () => {
  it("escapes `as` and `routes`", async () => {
    const files = await generateSystemFiles(ROUTE_NAMES);
    const paths = [...files.keys()];
    expect(paths).toContain("d/app/fleet_api/as_.py");
    expect(paths).toContain("d/app/fleet_api/routes_.py");
    const router = files.get("d/app/fleet_api/router.py") ?? "";
    expect(router).toContain("from app.fleet_api.as_ import router");
  });
});

describe("python — context folders never take a name app/ already owns", () => {
  it("escapes main and host, leaving app/main.py the host module", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const paths = [...files.keys()];
    expect(paths).toContain("d/app/main.py");
    expect(paths.some((p) => p.startsWith("d/app/main/"))).toBe(false);
    expect(paths).toContain("d/app/main_/domain.py");
    expect(paths).toContain("d/app/host_/domain.py");
    expect(paths.some((p) => /^d\/app\/host\/.*domain\.py$/.test(p))).toBe(false);
  });

  it("a value object's datetime field imports WireInstant from the shared wire module", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const schemas = files.get("d/app/main_/schemas.py") ?? "";
    expect(schemas).toMatch(/from app\.platform\.http\.wire_models import [^\n]*\bWireInstant\b/);
  });
});
