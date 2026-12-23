// The name a retrieval's repository method carries on node: one phrase with
// its receiver (`wallets.findByOwner`), unique on that repository, and
// independent of declaration order.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  pageMethodName,
  queryMethodName,
  withPageMethodNames,
} from "../../../src/generator/typescript/query-method.js";
import type { BoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { setDeclaredPlurals } from "../../../src/util/naming.js";

type Declared = readonly (readonly [retrieval: string, aggregate: string])[];

function context(retrievals: Declared, finds: readonly string[] = []): BoundedContextIR {
  return {
    name: "Shop",
    retrievals: retrievals.map(([name, aggregate]) => ({
      name,
      targetType: { kind: "entity", name: aggregate },
    })),
    repositories: [{ aggregateName: "Wallet", finds: finds.map((name) => ({ name })) }],
  } as unknown as BoundedContextIR;
}

const names = (retrievals: Declared, finds?: readonly string[]): string[] =>
  retrievals.map(([name]) => queryMethodName(context(retrievals, finds), name));

describe("queryMethodName", () => {
  beforeEach(() => setDeclaredPlurals(new Map([["Wallet", "Wallets"]])));
  afterEach(() => setDeclaredPlurals(new Map()));

  it("drops the aggregate the repository already names", () => {
    expect(
      names([
        ["findAllByWalletsByOwner", "Wallet"],
        ["findAllByByCode", "Wallet"],
        ["findAllByOpenFor", "Wallet"],
      ]),
    ).toEqual(["findByOwner", "findByCode", "findOpenFor"]);
  });

  it("keeps a word that only starts like the aggregate or `By`", () => {
    expect(
      names([
        ["findAllByWalletBalanceAbove", "Wallet"],
        ["findAllByBypassed", "Wallet"],
      ]),
    ).toEqual(["findWalletBalanceAbove", "findBypassed"]);
  });

  it("gives way to a declared find and to a method of the repository", () => {
    expect(names([["findAllByWalletsByOwner", "Wallet"]], ["findByOwner"])).toEqual([
      "findWalletsByOwner",
    ]);
    expect(names([["findAllByWalletsById", "Wallet"]])).toEqual(["findWalletsById"]);
  });

  it("names two retrievals that want one name apart, in either order", () => {
    const clash: Declared = [
      ["findAllByWalletsByOwner", "Wallet"],
      ["findAllByByOwner", "Wallet"],
    ];
    const forward = names(clash);
    expect(new Set(forward).size).toBe(2);
    expect(names([...clash].reverse()).reverse()).toEqual(forward);
  });

  it("answers per aggregate: the same phrase on two repositories is no clash", () => {
    expect(
      names([
        ["findAllByWalletsByOwner", "Wallet"],
        ["findAllByAccountByOwner", "Account"],
      ]),
    ).toEqual(["findByOwner", "findAccountByOwner"]);
  });
});

describe("pageMethodName", () => {
  beforeEach(() => setDeclaredPlurals(new Map([["Wallet", "Wallets"]])));
  afterEach(() => setDeclaredPlurals(new Map()));

  /** The methods of `finds`, asserting that the repository declares the name
   *  its callers use. */
  const pages = (...finds: string[]): string[] => {
    const ctx = context([], finds);
    const repo = ctx.repositories[0]!;
    repo.finds = repo.finds.map((f) => ({ ...f, synthesized: true }));
    const called = finds.map((name) => pageMethodName(ctx, "Wallet", name));
    expect(withPageMethodNames(repo).finds.map((f) => f.name)).toEqual(called);
    return called;
  };

  it("drops the aggregate, for a criterion and for a named retrieval", () => {
    expect(pages("findAllByWalletsByOwner", "findAllByOpenFor", "pageRecent")).toEqual([
      "pageByOwner",
      "pageOpenFor",
      "pageRecent",
    ]);
  });

  it("gives way to a declared find", () => {
    const ctx = context([], ["findAllByWalletsByOwner", "pageByOwner"]);
    const repo = ctx.repositories[0]!;
    repo.finds = repo.finds.map((f) => ({ ...f, synthesized: f.name !== "pageByOwner" }));
    expect(withPageMethodNames(repo).finds.map((f) => f.name)).toEqual([
      "pageWalletsByOwner",
      "pageByOwner",
    ]);
  });

  it("leaves the list read and an `exists` read as they are", () => {
    expect(pages("all", "findForOrderShip")).toEqual(["all", "findForOrderShip"]);
  });

  it("names two reads that want one name apart", () => {
    const names = pages("findAllByRecent", "pageRecent", "findAllByWalletsRecent");
    expect(new Set(names).size).toBe(3);
  });
});
