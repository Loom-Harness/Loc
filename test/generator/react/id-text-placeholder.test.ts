import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";

// The plain id input's placeholder is end-user text: it names the thing, never
// the model fix its author would make.

const src = `
  system S {
    subdomain M { context C has handlers {
      aggregate Wallet is optimisticallyConcurrent, has crud { owner: string }
      aggregate Payment is optimisticallyConcurrent, has crud { wallet: Wallet id }
    } }
    api A has routes(of: M)
    ui W has scaffold(subdomains: [M], api: [A]) { }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }

  language Domain {
    term Wallet { plural: Wallets }
    term Payment { plural: Payments }
  }
`;

describe("the placeholder of an id input with no picker", () => {
  it("names the target, not the missing 'derived display'", async () => {
    const files = await generateSystemFilesUnchecked(
      src,
      "an id reference to a target with no display is what renders the plain input",
    );
    const form = files.get("web/src/pages/payments/new.tsx")!;
    expect(form).toContain('placeholder="Wallet ID"');
    expect(form).not.toContain("derived display");
  });
});
