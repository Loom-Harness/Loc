// ---------------------------------------------------------------------------
// Java backend — SCALAR (non-union) operation returns (BUG-003).
//
// An `operation describe(): string { return code }` must emit HTTP 200 with the
// returned value serialized to wire — NOT compute-then-discard as 204.  The
// aggregate method already returns the domain-typed value; the service converts
// it domain→wire and returns it (`String describe(...)` / money → `.toPlainString()`),
// and the controller wraps it in `ResponseEntity.ok(result)` under a CONCRETE
// `ResponseEntity<WireType>` (so springdoc infers the 200 body natively — no
// explicit `successRef` needed, unlike the union path's `ResponseEntity<?>`).
//
// Contrast with the union path (generator-java-operation-returns.test.ts): a
// scalar return is a union with ONE success variant and NO error variants, so it
// returns the RAW scalar wire value rather than a tagged union wrapper.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SRC = `system RU {
  subdomain D {
    context Shop with scaffoldHandlers {
      aggregate Order {
        code: string
        price: money
        operation describe(): string {
          return code
        }
        operation quote(): money {
          return price
        }
        operation taken(): bool {
          return true
        }
      }
      repository Orders for Order { }
    }
  }
  api A with scaffoldApi(of: D)
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable ruApi {
    platform: java
    contexts: [Shop]
    dataSources: [st]
    serves: A
    port: 8081
  }
}
`;

describe("java generator — scalar (non-union) operation returns (BUG-003)", () => {
  it("passes validation (scalar returns are a shipped feature, not gated)", async () => {
    const loom = await buildLoomModel(SRC);
    const errors = validateLoomModel(loom).filter((d) =>
      (d.code ?? "").startsWith("loom.operation-return"),
    );
    expect(errors).toEqual([]);
  });
});
