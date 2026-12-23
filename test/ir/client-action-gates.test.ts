// What `clientActionGates` ships to a client: a gate the browser can evaluate
// from the session principal alone.  A gate that admits the system principal
// (`currentUser.isSystem || …`) is the server's to decide — the system
// principal never drives a client, and the session probe carries no
// `isSystem` — so it is not shipped.  Absence claim: no booted tier observes
// which gates a client evaluates.

import { describe, expect, it } from "vitest";
import type { OperationIR } from "../../src/ir/types/loom-ir.js";
import { clientActionGates } from "../../src/ir/util/op-gates.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const SOURCE = `
system S {
  user { id: string  permissions: string[] }
  subdomain Shop {
    permissions { close }
    context Sales {
      aggregate Order is optimisticallyConcurrent {
        open: bool = true
        operation shut() requires currentUser.permissions.contains(close) {
          open := false
        }
        operation sweep() requires currentUser.isSystem || currentUser.permissions.contains(close) {
          open := false
        }
      }
    }
  }
}
`;

async function ops(): Promise<Map<string, OperationIR>> {
  const { model, errors } = await parseString(SOURCE, { validate: true });
  expect(errors).toEqual([]);
  const ir = toLoomModel(model);
  const agg = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
  return new Map(agg.operations.map((o) => [o.name, o]));
}

describe("clientActionGates", () => {
  it("ships a gate the session principal decides", async () => {
    expect(clientActionGates((await ops()).get("shut")!)).toHaveLength(1);
  });

  it("does not ship a gate that reads currentUser.isSystem", async () => {
    expect(clientActionGates((await ops()).get("sweep")!)).toBeUndefined();
  });
});
