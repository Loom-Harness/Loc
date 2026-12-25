// A select the user may leave empty must also let them empty it again: an
// optional enum or reference lists a "—" choice that writes "", which the
// request schema sends as null.  A required one lists no such choice.  String
// tier: the choice is a DOM affordance, with no wire spelling of its own.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Sales has handlers {
      enum Level { Low, High }
      aggregate Owner has crud { name: string  derived display: string = name }
      aggregate Order has crud {
        level: Level
        priority: Level?
        backup: Owner id?
        owner: Owner id
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) { }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  deployable api { platform: node contexts: [Sales] dataSources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: Web { SalesApi: api } port: 3001 }
}
language D { term Order { plural: Orders } term Owner { plural: Owners } }
`;

describe("react optional selects", () => {
  it("offer a clearing choice, required ones do not", async () => {
    const files = await generateSystemFiles(SRC);
    const page = files.get("web/src/pages/orders/new.tsx")!;
    for (const field of ["priority", "backup"]) {
      expect(page).toContain(`orders-new-input-${field}-option-none`);
    }
    for (const field of ["level", "owner"]) {
      expect(page).toContain(`orders-new-input-${field}"`);
      expect(page).not.toContain(`orders-new-input-${field}-option-none`);
    }
    expect(page).toContain('field.onChange(v === "__none" ? "" : v)');
    // The empty choice reaches the wire as null.
    expect(files.get("web/src/api/order.ts")).toContain('z.literal("").transform(() => null)');
  });
});
