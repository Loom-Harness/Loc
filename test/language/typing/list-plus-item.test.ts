// `list + item` (docs/language-reference/05-expressions.md): the one operator on a list.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { maskedReadPredicates } from "../../../src/ir/enrich/mask-members.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { isListPlusItem } from "../../../src/ir/util/collection-op-site.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../../src/ir/util/walk.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

const model = (op: string, platform = "node") => `
system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context C has handlers {
      enum Kind { a, b }
      valueObject V { n: int }
      aggregate Friend has crud { name: string }
      aggregate Order has crud {
        texts: string[]
        ints: int[]
        decimals: decimal[]
        amounts: money[]
        kinds: Kind[]
        vs: V[]
        friends: Friend id[]
        opt: string[]?
        pin: string mask unless currentUser.role == hr
        derived shown: string[] = texts + pin
        operation go(t: string, n: int, f: Friend id) { ${op} }
      }
    }
  }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000, auth: required }
}
language Domain { term Order { plural: Orders } term Friend { plural: Friends } }`;

const errors = async (op: string) =>
  (await parseString(model(op), { validate: true })).diagnostics.filter((d) => d.severity === 1);

const lowered = async (op: string, platform?: string) => {
  const { model: ast } = await parseString(model(op, platform), { validate: false });
  return enrichLoomModel(lowerModel(ast));
};

describe("list + item", () => {
  it.each([
    "texts := texts + t",
    'texts := texts + t + "!"',
    "ints := ints + n",
    "decimals := decimals + 1",
    "decimals := decimals + n",
    "amounts := amounts + 5",
    'amounts := amounts + money("1.50")',
    "kinds := kinds + b",
    "vs := vs + V { n: n }",
    "friends := friends + f",
    "texts := texts.where(x => x != t) + t",
  ])("is a list: %s", async (op) => {
    expect((await errors(op)).map((d) => d.message)).toEqual([]);
  });

  it.each([
    ["another list", "texts := texts + texts"],
    ["a list literal", "texts := texts + [t]"],
    ["the list on the right", "texts := t + texts"],
    ["an item that would have to become text", "texts := texts + n"],
    ["an item wider than the list's type", "ints := ints + 1.5"],
    ["a list that may be absent", "texts := opt + t"],
    ["an empty list literal", "texts := [] + t"],
  ])("refuses %s, naming the one form", async (_what, op) => {
    const [first] = await errors(op);
    expect(first?.code).toBe("loom.operator-operand-mismatch");
    expect(first?.message).toContain("`list + item`");
  });

  it("answers `list - item` with `where`", async () => {
    const [first] = await errors("texts := texts - t");
    expect(first?.message).toContain("`list.where(x => x != item)`");
  });

  it("has no method spelling", async () => {
    expect((await errors("texts := texts.plusItem(t)")).length).toBeGreaterThan(0);
  });

  it("lowers to no `+`, so nothing reads it as text or a sum", async () => {
    const ir = await lowered('texts := texts + "a" + "b"');
    const order = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
      (a) => a.name === "Order",
    )!;
    const [assign] = order.operations.find((o) => o.name === "go")!.statements;
    const kinds: string[] = [];
    walkStmtExprsDeep(assign!, (e) => kinds.push(isListPlusItem(e) ? "plus" : e.kind));
    expect(kinds.filter((k) => k === "plus")).toHaveLength(2);
    expect(kinds).not.toContain("binary");
  });

  it("carries the mask of the item it adds", async () => {
    const ir = await lowered("texts := texts + t");
    const order = ir.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
      (a) => a.name === "Order",
    )!;
    const mask = maskedReadPredicates(order).get("shown");
    expect(mask).toBeDefined();
    let reads = false;
    walkExprDeep(mask!, (e) => {
      if (e.kind === "member" && e.member === "role") reads = true;
    });
    expect(reads).toBe(true);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("is refused on %s, which is frozen", async (p) => {
    const found = validateLoomModel(await lowered("texts := texts + t", p)).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message).join()).toContain("`list + item`");
  });
});
