// `attributed`'s `createdBy` / `updatedBy` name the authentication principal,
// also in a context that declares an `aggregate User`; a hand-written `User id`
// there names the aggregate.  The lowered type decides the column and its
// foreign key.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { TypeIR } from "../../src/ir/types/loom-ir.js";
import { parseValid } from "../_helpers/index.js";

const system = `
system S {
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context C has handlers {
      aggregate User is timestamped, attributed, optimisticallyConcurrent has crud { email: string }
      aggregate Note is timestamped, attributed, optimisticallyConcurrent has crud { author: User id }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required }
}`;

describe("attributed beside an `aggregate User`", () => {
  it("records the principal in the aggregate, its response record and its sibling", async () => {
    const loom = lowerModel(await parseValid(system));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const field = (agg: string, name: string): TypeIR =>
      ctx.aggregates.find((a) => a.name === agg)!.fields.find((f) => f.name === name)!.type;
    const record = (payload: string, name: string): TypeIR =>
      ctx.payloads.find((p) => p.name === payload)!.fields!.find((f) => f.name === name)!.type;
    const principal = { kind: "primitive", name: "guid" };
    for (const name of ["createdBy", "updatedBy"]) {
      expect(field("User", name)).toEqual(principal);
      expect(field("Note", name)).toEqual(principal);
      expect(record("UserResponse", name)).toEqual(principal);
    }
    expect(field("Note", "author")).toEqual({ kind: "id", targetName: "User" });
  });
});
