import { describe, expect, it } from "vitest";
import { expectEmitted } from "../../_helpers/emitted.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// M-T6.74 N5 — the node serializer guarded an optional value object / datetime /
// money field TWICE: the `optional` arm wrapped `x == null ? null : …` and
// then handed `optional: true` to the inner arm, which emitted the same guard
// again — `(shop.addr == null ? null : (shop.addr == null ? null : { … }))`.

const SRC = `
system OptVo {
  subdomain C {
    context C has handlers {
      valueObject Addr {
        street: string
        zip: string
      }
      aggregate Shop is optimisticallyConcurrent {
        name: string
        addr: Addr?
        openedAt: datetime?
        create(name: string, addr: Addr?, openedAt: datetime?) {
          name := name
          addr := addr
          openedAt := openedAt
        }
      }
    }
  }
  api CApi has routes(of: C)
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [C]
    dataSources: [cState]
    serves: CApi
    port: 4000
  }
}
`;

describe("node serializer — one null guard per optional field", () => {
  it("an optional value object / datetime is guarded exactly once", async () => {
    const files = await generateSystemFiles(SRC);
    const body = expectEmitted(files, "d/c/shop.wire.ts");
    expect(body).toContain(
      "addr: (shop.addr == null ? null : { street: shop.addr.street, zip: shop.addr.zip })",
    );
    expect(body.split("shop.addr == null").length - 1).toBe(1);
    expect(body.split("shop.openedAt == null").length - 1).toBe(1);
  });
});
