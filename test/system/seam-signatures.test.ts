// What the frozen-corpus gate holds of a hand-written file: the signatures it
// is compiled against, and which differences break it.

import { describe, expect, it } from "vitest";
import { buildLoomModel } from "../_helpers/index.js";
import { brokenSeams, type SeamSignatures, seamSignatures } from "../_helpers/seam-signatures.js";

const model = (port: string, params: string) => `system Billing {
  subdomain Money {
    context Pay has handlers {
      port Cards { effect charge(${port}): bool }
      aggregate Bill has crud {
        total: int
        operation settle(${params}) extern { }
      }
    }
  }
  api PayApi has routes(of: Money)
  storage pg { type: postgres }
  resource st { for: Pay, kind: state, use: pg }
  adapter Bank(apiKey: string secret) for Pay.Cards
  deployable d { platform: node, contexts: [Pay], dataSources: [st], serves: PayApi, adapters: [Bank], port: 4000 }
}
language Domain { term Bill { plural: Bills } }`;

const seamsOf = async (port: string, params: string) =>
  seamSignatures(await buildLoomModel(model(port, params)));

describe("the signatures of hand-written files", () => {
  it("hold the adapter's port and the extern hook, and nothing breaks when nothing moved", async () => {
    const seams = await seamsOf("token: string", "note: string");
    const text = JSON.stringify(seams);
    expect(Object.keys(seams)).toHaveLength(2);
    expect(text).toContain("charge(token: string");
    expect(text).toContain("settleExtern(note: string)");
    expect(text).not.toContain("not implemented");
    expect(brokenSeams(seams, seams)).toEqual([]);
  });

  it("report a parameter that changed, on the port and on the hook", async () => {
    const was = await seamsOf("token: string", "note: string");
    expect(brokenSeams(await seamsOf("token: int", "note: string"), was).join("\n")).toMatch(
      /charge\(token: string.* is now `charge\(token: number/,
    );
    expect(brokenSeams(await seamsOf("token: string", "note: int"), was).join("\n")).toMatch(
      /settleExtern\(note: string\).* is now .*settleExtern\(note: number\)/,
    );
  });

  it("report a file, or a member to implement, that is new or gone; a new member to call is no break", () => {
    const was: SeamSignatures = {
      "a.ts": { P: "interface P", "P.x": "x(): void;", B: "class B", "B.y": "y(): void;" },
    };
    const plus = (key: string, line: string): SeamSignatures => ({
      "a.ts": { ...was["a.ts"], [key]: line },
    });
    expect(brokenSeams({}, was)).toHaveLength(1);
    expect(brokenSeams(was, {})).toHaveLength(1);
    expect(brokenSeams(plus("P.z", "z(): void;"), was)).toHaveLength(1);
    expect(brokenSeams(plus("B.z", "protected abstract z(): void;"), was)).toHaveLength(1);
    expect(brokenSeams(plus("P.z", "z?: string;"), was)).toEqual([]);
    expect(brokenSeams(plus("B.z", "z(): void;"), was)).toEqual([]);
  });
});
