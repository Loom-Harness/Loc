// A query-time projection's `ignoring` follows its `where` expression.  When
// that expression ends in a postfix chain (`Enum.value`, `a.b.c`, a call) the
// parser attaches the clause to the chain; it is still the projection's clause.
//
// The generated read is compared against the parenthesised spelling,
// `where (<pred>) ignoring …`, where the clause cannot bind to a chain.

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const source = (slot: string): string => `
system S {
  user { id: guid  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Organization
    context C has handlers {
      enum OrderStatus { Draft Confirmed }
      valueObject Box { label: string  open: bool }
      aggregate Order is tenantOwned, softDeletable has crud {
        code: string
        flag: bool
        box: Box
        status: OrderStatus
        derived display: string = code
      }
      projection Volume {
        total: int
        from Order as o
        ${slot}
        select total = count()
      }
    }
    context A has handlers { aggregate Organization has crud { name: string }  policy { write Organization requires currentUser.isSystem } }
  }
  api Api has routes(of: D)
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  resource aState { for: A, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [C, A]
    resources: [cState, aState]
    serves: Api
    port: 3000
    auth: required tenant: user.tenantId
  }
}
`;

const PREDICATES: ReadonlyArray<readonly [string, string]> = [
  ["an enum value", "o.status == OrderStatus.Confirmed"],
  ["a member path", "o.code == o.box.label"],
  ["a trailing call", "o.code == o.box.label.trim()"],
  ["the right side of `&&`", `o.code == "x" and o.box.open`],
  ["the operand of `!`", "not o.box.open"],
];

/** Placement errors raised for `slot`. */
async function misplaced(slot: string): Promise<number> {
  const { diagnostics } = await parseString(source(slot), { validate: true });
  return diagnostics.filter(
    (d) =>
      (d.data as { code?: string } | undefined)?.code === "loom.ignoring-clause-placement" ||
      d.code === "loom.ignoring-clause-placement",
  ).length;
}

async function loweredBypass(slot: string): Promise<{ all?: boolean; caps?: string[] }> {
  const model = await buildLoomModel(source(slot));
  const query = allContexts(model)
    .flatMap((c) => c.projections)
    .find((p) => p.name === "Volume")?.query;
  return { all: query?.bypassAll, caps: query?.bypassCaps };
}

async function nodeRead(slot: string): Promise<string> {
  const files = await generateSystemFiles(source(slot));
  const key = [...files.keys()].find((k) => k.endsWith("host/query-projections.store.ts"));
  return files.get(key ?? "") ?? "";
}

describe("a projection's `ignoring` after a `where` ending in a postfix chain", () => {
  it.each(PREDICATES)("after %s is the projection's clause", async (_shape, pred) => {
    const slot = `where ${pred} ignoring softDeletable`;
    expect(await misplaced(slot)).toBe(0);
    expect(await loweredBypass(slot)).toEqual({ all: undefined, caps: ["softDeletable"] });
    const read = await nodeRead(slot);
    expect(read).toEqual(await nodeRead(`where (${pred}) ignoring softDeletable`));
    // …and the clause changes the read: without it the capability applies.
    expect(read).not.toEqual(await nodeRead(`where ${pred}`));
  });

  it("carries `ignoring *` and a list of capabilities", async () => {
    const pred = "o.status == OrderStatus.Confirmed";
    expect(await loweredBypass(`where ${pred} ignoring *`)).toEqual({ all: true, caps: undefined });
    expect(await loweredBypass(`where ${pred} ignoring softDeletable, tenantOwned`)).toEqual({
      all: undefined,
      caps: ["softDeletable", "tenantOwned"],
    });
  });

  it.each([
    ["inside parentheses", "where (o.status == OrderStatus.Confirmed ignoring softDeletable)"],
    ["before the end of the slot", `where o.box.open ignoring softDeletable and o.code == "x"`],
    [
      "beside a clause the slot already has",
      "where o.box.open ignoring softDeletable ignoring tenantOwned",
    ],
  ])("still refuses one written %s", async (_where, slot) => {
    expect(await misplaced(slot)).toBe(1);
  });
});
