// A page sends a workflow's named start through an `OperationForm`: its own parameters, its
// own route, its own answer.  A `WorkflowForm` is the form of the workflow's own start.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const model = (form: string): string => `system S {
  subdomain Shop {
    context Stock has handlers {
      error TooMany { limit: int }
      aggregate Item is optimisticallyConcurrent, has crud { name: string  qty: int
        operation setQty(to: int) { qty := to }
      }
      workflow Restock {
        create(itemId: Item id) { send SetQty { id: itemId, to: 1 } }
        create fill(itemId: Item id, to: int): int or TooMany {
          if to > 100 { fail TooMany { limit: 100 } }
          send SetQty { id: itemId, to: to }
          return to
        }
      }
    }
  }
  api ShopApi has routes(of: Shop) { httpStatus TooMany -> 409 }
  ui Web { page Fill { route: "/fill"  body: ${form} } }
  storage primary { type: postgres }
  resource st { for: Stock, kind: state, use: primary }
  deployable d { platform: node contexts: [Stock] resources: [st] serves: ShopApi port: 4000 }
  deployable web { platform: web design: shadcn targets: d ui: Web { ShopApi: d } port: 3001 }
}
language Domain { term Item { plural: Items }  term Restock { plural: Restocks } }
`;

describe("a workflow's named start on a page", () => {
  it("is the operation an `OperationForm` sends", async () => {
    const files = await generateSystemFiles(
      model(
        `OperationForm { ShopApi.fillRestock, onResult: r => match r { int n => toast("ok"), TooMany t => toast("no") } }`,
      ),
    );
    const routes = files.get("web/src/api/routes.ts") ?? "";
    expect(routes).toContain("api.post(`/workflows/restock/fill`, ");
    expect(routes).toMatch(/FillRestockRequest = z\.object\(\{\s*itemId: .*\s*to: /);
    expect(files.get("web/src/pages/fill.tsx")).toContain("useSendFillRestock");
  });

  it("is refused in a `WorkflowForm`, which would send the unnamed one", async () => {
    const { model: ast } = await parseString(model("WorkflowForm { ShopApi.fillRestock }"));
    const found = validateLoomModel(enrichLoomModel(lowerModel(ast))).filter(
      (d) => d.code === "loom.api-call-argument",
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("Write `OperationForm { ShopApi.fillRestock }`");
  });
});
