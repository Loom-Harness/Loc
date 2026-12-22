// `loom.domain-service-gated-operation`: an operation's gates run at its call
// site, and a domain service is handed no principal to run them with, so a
// service may not call a gated operation — whichever rule gates it.  This is an
// absence claim (the model is refused), so no booted tier can carry it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (gate: string, policy: string) => `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain Sub {
    context C has handlers {
      aggregate Badge {
        title: string
        operation rename(title: string) ${gate} { title := title }
      }
      ${policy}
      domainService Renaming {
        operation retitle(b: Badge, t: string) { b.rename(t) }
      }
    }
  }
}`;

async function codes(src: string): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(src, "the refused models are this test's subject");
  return validateLoomModel(loom)
    .map((d) => d.code ?? "")
    .filter((c) => c === "loom.domain-service-gated-operation");
}

describe("loom.domain-service-gated-operation", () => {
  it("refuses an operation gated by its own `requires`", async () => {
    expect(await codes(model('requires currentUser.role == "hr"', ""))).toHaveLength(1);
  });

  it("refuses an operation gated by the aggregate's write policy", async () => {
    expect(
      await codes(model("", "policy { write Badge requires currentUser.role == hr }")),
    ).toHaveLength(1);
  });

  it("admits an ungated operation, and a gate that refuses no one", async () => {
    expect(await codes(model("", ""))).toEqual([]);
    expect(await codes(model("requires true", ""))).toEqual([]);
  });
});
