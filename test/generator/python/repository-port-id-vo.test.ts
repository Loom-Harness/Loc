// Regression: the pooled `app/domain/repository_ports.py` narrows its imports
// by scanning the Protocol member signatures for referenced type names.  The
// strongly-typed-id harvest used a bare `/\b[A-Z][A-Za-z0-9]*Id\b/` regex and
// imported every match from `app.domain.ids`.  A value object (or enum) whose
// name ends in `Id` lives in `app.domain.value_objects`, not `app.domain.ids`,
// so harvesting it produced `from app.domain.ids import <Vo>` → `ImportError`
// at module load.  The harvest now cross-checks against the ids actually
// declared (`<Aggregate>Id` / `<Part>Id`).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";

const SRC = `
  system S {
    subdomain D { context C {
      valueobject RefId {
        code: string
      }
      aggregate Order with crudish {
        ref: RefId
        total: int
      }
      repository OrderRepo for Order
      // Only the parameter's TYPE matters here (it puts RefId in the port
      // signature).  Comparing the whole VO, \`this.ref == r\`, is refused by
      // loom.retrieval-where-not-queryable, and a param member (\`r.code\`) is too.
      criterion OrdersByRef(r: RefId) of Order = this.total > 0
      queryHandler ListOrdersByRef(r: RefId): Order[] {
        let x = OrderRepo.all(OrdersByRef(r))
        return x
      }
    }}
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    deployable api { platform: python  contexts: [C]  dataSources: [cState]  port: 3000 }
  }
`;

async function portsFile(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  const ports = pyFile(files, "app/domain/repository_ports.py");
  expect(ports, "the domain module with the repository ports is not emitted").toBeDefined();
  return ports!;
}

describe("python repository ports — id-suffixed value object import routing", () => {
  it("imports a `*Id` value object from value_objects, never from app.domain.ids", async () => {
    const port = await portsFile();
    // The VO is referenced in a port signature.
    expect(port).toContain(
      "async def run_find_all_by_orders_by_ref(self, r: RefId, offset: int | None = None, limit: int | None = None) -> list[Order]: ...",
    );
    // …and spelled from the module it actually lives in: the value object is
    // declared beside the port, so it is named, never imported as an id.
    expect(port).toMatch(/^class RefId\b/m);
    // The ids import must carry only the real aggregate id, not the VO.
    const idsImport = port.split("\n").find((l) => /^from app\.\w+\.contracts import/.test(l));
    expect(idsImport).toMatch(/^from app\.\w+\.contracts import [^\n]*\bOrderId\b/);
    expect(idsImport).not.toContain("RefId");
  });
});
