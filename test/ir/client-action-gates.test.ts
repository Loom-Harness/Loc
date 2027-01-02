// What `clientActionGates` ships to a client: a gate the browser can evaluate
// from the session principal alone.  A gate that admits the system principal
// (`currentUser.isSystem || …`) is the server's to decide — the system
// principal never drives a client, and the session probe carries no
// `isSystem` — so it is not shipped.  Absence claim: no booted tier observes
// which gates a client evaluates.

import { describe, expect, it } from "vitest";
import type { OperationIR } from "../../src/ir/types/loom-ir.js";
import { clientActionGates, maskedWrites, personActionGates } from "../../src/ir/util/op-gates.js";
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
        operation sweep() requires currentUser.isSystem or currentUser.permissions.contains(close) {
          open := false
        }
        operation nightly() requires currentUser.isSystem { open := false }
        operation byHand() requires not currentUser.isSystem { open := false }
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

describe("personActionGates", () => {
  const met = async (name: string) =>
    personActionGates((await ops()).get(name)!)?.map((g) =>
      g.kind === "literal" ? g.value : g.kind,
    );

  it("leaves what a person is asked once `isSystem` is false", async () => {
    expect(await met("sweep")).toEqual(["method-call"]);
    expect(await met("nightly")).toEqual(["false"]);
    expect(await met("byHand")).toEqual(["true"]);
  });

  it("answers nothing for a gate that does not read `isSystem`", async () => {
    expect(await met("shut")).toBeUndefined();
  });
});

describe("maskedWrites", () => {
  const MASKED = `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain People {
    context Staff {
      aggregate Employee is optimisticallyConcurrent has crud {
        name: string
        salary: int mask unless currentUser.role == hr
        bonus: int? mask unless currentUser.role == hr
        operation promote(to: int) { salary := to }
        operation reward(by: int) { bonus := by }
        operation reset() { salary := 0 }
        operation rename(to: string) { name := to }
      }
    }
  }
}
`;
  const names = async (name: string) => {
    const { model, errors } = await parseString(MASKED, { validate: true });
    expect(errors).toEqual([]);
    const ir = toLoomModel(model);
    const agg = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    return maskedWrites(agg, agg.operations.find((o) => o.name === name)!);
  };

  it("names a required masked field the operation always writes from its caller", async () => {
    expect(await names("promote")).toEqual(["salary"]);
  });

  it("names no optional field, whose null says nothing about the caller", async () => {
    expect(await names("reward")).toEqual([]);
  });

  it("names none for a write of no value of the caller, or of no masked field", async () => {
    expect(await names("reset")).toEqual([]);
    expect(await names("rename")).toEqual([]);
  });

  it("names none for the generic update, which may leave the field as stored", async () => {
    expect(await names("update")).toEqual([]);
  });
});
