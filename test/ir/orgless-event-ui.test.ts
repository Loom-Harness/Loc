// A ui may listen to an org-less event (#7195): its channel is `delivery:
// broadcast`, so one message reaches every signed-in browser.  The event must
// be `published` and carry no masked field (`loom.cross-tenant-event-ui`).
// The runtime half (two orgs' browsers each receive one frame) is
// test/behavioral/realtime-org.mjs.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (event: string) => `
system Shop {
  user { email: string  tenantId: string }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
    context Catalog has handlers {
      aggregate Product has crud { title: string }
      ${event}
      channel Notices { carries: ProductNotice  delivery: broadcast  retention: ephemeral }
    }
  }
  storage primary { type: postgres }
  resource st { for: Directory, kind: state, use: primary }
  resource st2 { for: Catalog, kind: state, use: primary }
  api ShopApi has routes(of: Core)
  ui Web has scaffold(subdomains: [Core], api: [ShopApi]) {
    api Shop: ShopApi
    channel N: Catalog.Notices
    on N.ProductNotice(e) { toast("notice") }
  }
  deployable api {
    platform: node
    contexts: [Directory, Catalog]
    serves: ShopApi
    dataSources: [st, st2]
    port: 3000
    tenant: user.tenantId
  }
  deployable web { platform: web design: shadcn  targets: api  ui: Web { Shop: api }  port: 3001 }
}`;

async function refusals(event: string): Promise<string[]> {
  const ir = await buildLoomModelUnchecked(
    model(event),
    "the refused shapes raise the code under test, so the model cannot be validated first",
  );
  return validateLoomModel(ir)
    .filter((d) => d.code === "loom.cross-tenant-event-ui")
    .map((d) => d.message);
}

describe("a ui listener of an org-less event", () => {
  it("is admitted when the event is published and unmasked", async () => {
    expect(
      await refusals("published event ProductNotice { product: Product id  text: string }"),
    ).toEqual([]);
  });

  it("is refused when the event is not published", async () => {
    const msgs = await refusals("event ProductNotice { product: Product id  text: string }");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("declare it `published event ProductNotice`");
  });

  it("is refused when the event carries a masked field", async () => {
    const msgs = await refusals(
      "published event ProductNotice { product: Product id  text: string mask unless currentUser.isSystem }",
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("whose field 'text' is masked");
  });
});
