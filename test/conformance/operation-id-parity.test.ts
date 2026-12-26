// The contract document gives an operation the operationId its backend serves.
//
// Both read the operation's declared record, which names a multi-word operation by
// itself (`addLine`) and a one-word one by its aggregate too (`confirmOrder`).  The
// booted parity leg compares the whole documents; this holds the names alone, on
// every backend, without a container.

import { describe, expect, it } from "vitest";
import { upperFirst } from "../../src/util/naming.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const model = (platform: string) => `system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        code: string
        operation addLine(sku: string) { code := sku }
        operation confirm() { code := "confirmed" }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [st] serves: SalesApi port: 3000 }
}
language Domain { term Order { plural: Orders } }`;

/** Where each backend's source states a route's operationId.  Spring and ASP.NET
 *  take the controller method's name. */
const SERVED: Record<string, { file: RegExp; id: (id: string) => RegExp }> = {
  node: { file: /\.ts$/, id: (id) => new RegExp(`operationId: "${id}"`) },
  python: { file: /\.py$/, id: (id) => new RegExp(`operation_id="${id}"`) },
  java: { file: /Controller\.java$/, id: (id) => new RegExp(`public \\S+ ${id}\\(`) },
  dotnet: { file: /Controller\.cs$/, id: (id) => new RegExp(`> ${upperFirst(id)}\\(`) },
  elixir: { file: /_controller\.ex$/, id: (id) => new RegExp(`operation_id: "${id}"`) },
};

describe("operationIds of the contract document", () => {
  for (const [platform, served] of Object.entries(SERVED)) {
    it(`are the ones ${platform} serves`, async () => {
      const files = await generateSystemFiles(model(platform));
      const doc = JSON.parse(files.get("contracts/d.openapi.json")!) as {
        paths: Record<string, Record<string, { operationId: string }>>;
      };
      const ids = Object.values(doc.paths).flatMap((ops) =>
        Object.values(ops).map((op) => op.operationId),
      );
      expect(ids).toEqual(expect.arrayContaining(["addLine", "confirmOrder"]));
      const source = [...files]
        .filter(([path]) => path.startsWith("d/") && served.file.test(path))
        .map(([, text]) => text)
        .join("\n");
      expect(ids.filter((id) => !served.id(id).test(source))).toEqual([]);
    });
  }
});
