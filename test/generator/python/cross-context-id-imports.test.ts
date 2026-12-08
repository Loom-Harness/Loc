// A python route module must IMPORT every id brand it constructs.
//
// The id-import candidate pool was `ctx.aggregates` (this bounded context) plus
// the NON-hosted foreign brands.  An `X id` field pointing at an aggregate in
// ANOTHER CONTEXT of the SAME deployable is in neither, so
//
//     created = Thing.create(title=body.title, owner=OwnerId(body.owner))
//
// was emitted against a name the module never imported.  Two consequences, and
// the second is why this outranks a normal type error:
//
//   * `mypy` — which `pyproject.toml` declares as this project's own gate —
//     reports `Name "OwnerId" is not defined`;
//   * at RUNTIME the module imports fine, because the reference only evaluates
//     inside the handler.  The failure is a `NameError` 500 on the first create
//     request, not at boot.
//
// Cross-context references are the normal shape of a multi-context system, so
// this fired on any model with more than one context in a deployable.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { pyFile } from "../../_helpers/python-layout.js";

const SYSTEM = `
  system P {
    subdomain S {
      context Owners {
        aggregate Owner {
          name: string
          derived display: string = name
        }
        repository Owners for Owner { }
      }
      context Things {
        aggregate Thing with crudish {
          title: string
          owner: Owners.Owner id
        }
        repository Things for Thing { }
      }
    }
    storage primary { type: postgres }
    resource o { for: Owners, kind: state, use: primary }
    resource t { for: Things, kind: state, use: primary }
    api SApi from S
    deployable api {
      platform: python
      contexts: [Owners, Things]
      dataSources: [o, t]
      port: 8000
      serves: SApi
    }
  }
`;

describe("python — a cross-context id brand is imported where it is constructed", () => {
  it("imports the sibling context's brand into the route module that wraps it", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const routes = pyFile(files, "api/app/http/thing_routes.py");
    expect(routes, "thing_routes.py was emitted").toBeDefined();
    const src = routes ?? "";
    // It CONSTRUCTS the foreign brand …
    expect(src).toContain("OwnerId(body.owner)");
    // … so it must import it.  This is the assertion that fails without the fix.
    // Each brand comes from the contracts of the context declaring it.
    const importLines = src.split("\n").filter((l) => /^from app\.\w+\.contracts import/.test(l));
    expect(importLines.length, "the module imports its id brands").toBeGreaterThan(0);
    expect(importLines.join("\n")).toContain("OwnerId");
    expect(importLines.join("\n")).toContain("ThingId");
  });

  it("still brands the sibling aggregate's id in ids.py", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const ids = pyFile(files, "api/app/domain/ids.py") ?? "";
    expect(ids).toContain("OwnerId");
  });
});
