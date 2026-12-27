// A repository read in an expression position of a handler / workflow body —
// `return Items.getBy(sku: s)`, `return Items.all(Big(n)).count`,
// `return Items.get(id).sku` — runs as a `let` hoisted ahead of its statement
// (`src/ir/lower/hoist-reads.ts`), so every backend renders the same
// repository call its `let x = …; return x` spelling renders.  Without the
// hoist the read lowered as a method call on the unresolved repository name
// (node `items.toWire(Items.getBy(sku))`) and a criterion `all(<C>)` as the
// collection quantifier (`(Items).every(this.qty > n).length`).
//
// A read the body evaluates only on some paths cannot be hoisted and is
// refused (`loom.workflow-inline-repository-call`, IR half in
// `test/ir/handler-inline-repository-call.test.ts`).

import { beforeAll, describe, expect, it } from "vitest";
import { anyFile } from "../_helpers/dotnet-layout.js";
import {
  assertNodeTypesAvailable,
  formatUnbound,
  unboundSymbols,
} from "../_helpers/emitted-binding.js";
import { generateSystemFilesOnBackendsPyRoles as generateSystemFilesOnBackends } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

const SRC = `
system S {
  subdomain D { context Shop has handlers {
    aggregate Item is optimisticallyConcurrent, has crud { sku: string  qty: int  unique (sku) }
    criterion Big(n: int) of Item = this.qty > n
    query GetItemBySku { sku: string }
    queryHandler GetItemBySku(q: GetItemBySku): Item { return Item.getBy(sku: q.sku) }
    query GetItem { itemId: Item id }
    queryHandler GetItem(q: GetItem): Item { return Item.get(q.itemId) }
    query AllItems { }
    queryHandler AllItems(q: AllItems): Item[] { return Item.all(Big(0)) }
    query CountBig { n: int }
    queryHandler CountBig(q: CountBig): int { return Item.all(Big(q.n)).count }
    query SkuOf { itemId: Item id }
    queryHandler SkuOf(q: SkuOf): string { return Item.get(q.itemId).sku }
    command Touch { itemId: Item id }
    commandHandler Touch(cmd: Touch) requires Item.all(Big(0)).count >= 0 {
      precondition Item.get(cmd.itemId).qty >= 0
    }
    command Sweep { n: int }
    commandHandler Sweep(cmd: Sweep) { for o in Item.all(Big(cmd.n)) { o.update(o.sku, 0) } }
  }}
  api A has routes(of: D) {
    route GET "/by_sku" send Shop.GetItemBySku
    route GET "/one/{itemId}" send Shop.GetItem
    route GET "/all" send Shop.AllItems
    route GET "/big" send Shop.CountBig
    route GET "/sku/{itemId}" send Shop.SkuOf
    route POST "/touch/{itemId}" send Shop.Touch
    route POST "/sweep" send Shop.Sweep
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: node, contexts: [Shop], dataSources: [st], serves: A, port: 3000 }
}
`;

let files: Map<string, string>;
beforeAll(async () => {
  files = await generateSystemFilesOnBackends(withPlurals(SRC), "api", {
    node: "api",
    python: "apy",
    java: "aj",
    dotnet: "ad",
    elixir: "ae",
  });
}, 120_000);

function file(path: string): string {
  const content = anyFile(files, path);
  if (content === undefined) {
    const near = [...files.keys()].filter((k) => k.startsWith(path.split("/")[0]!));
    throw new Error(`no generated ${path}; near:\n${near.slice(0, 40).join("\n")}`);
  }
  return content;
}

/** Every backend's rendering of one handler: the read bound to the hoisted
 *  local, then the answer read off it. */
const CASES: { backend: string; path: string; expect: string[]; never: string[] }[] = [
  {
    backend: "node",
    path: "api/shop/dispatch.ts",
    expect: [
      "const readItems = await items.getBySku(q.sku);",
      "const readItems = await items.findById(q.itemId);",
      "const readItems = await items.findBig(q.n);",
      "readItems.length",
      "readItems.sku",
    ],
    never: ["Items.getBy(", "(Items).every(", "= Items.get("],
  },
  {
    backend: "python",
    path: "apy/app/application/count_big.py",
    expect: ["read_items = await items.find_big(n)", "return len(read_items)"],
    never: [" in Items"],
  },
  {
    backend: "python",
    path: "apy/app/application/get_item_by_sku.py",
    expect: ["read_items = await items.get_by_sku(sku)", "items.to_wire(read_items)"],
    never: ["Items.get_by"],
  },
  {
    backend: "java",
    path: "aj/src/main/java/com/loom/aj/application/workflows/CountBigHandler.java",
    expect: ["var readItems = itemRepository.findBig(n);", "return readItems.size();"],
    never: ["allMatch"],
  },
  {
    backend: "java",
    path: "aj/src/main/java/com/loom/aj/application/workflows/SkuOfHandler.java",
    expect: ["var readItems = itemRepository.getById(itemId);", "return readItems.sku();"],
    never: ["Items.get"],
  },
  {
    backend: "dotnet",
    path: "ad/Application/Items/Queries/CountBigHandler.cs",
    expect: ["var readItems = await _items.FindBigAsync(query.N", "return readItems.Count;"],
    never: ["(Items).All("],
  },
  {
    backend: "dotnet",
    path: "ad/Application/Items/Queries/GetItemBySkuHandler.cs",
    expect: ["var readItems = await _items.GetBySkuAsync(query.Sku", "return readItems;"],
    never: ["Items.GetBy("],
  },
  {
    backend: "elixir",
    path: "ae/lib/ae/shop/handlers/count_big.ex",
    expect: ["{:ok, read_items} <- Shop.find_items_big(n)", "Enum.count(read_items)"],
    never: ["Enum.all?(items"],
  },
  {
    backend: "elixir",
    path: "ae/lib/ae/shop/handlers/sku_of.ex",
    expect: ["{:ok, read_items} <- (case Shop.get_item(item_id)", "{:ok, read_items.sku}"],
    never: ["items.get_by_id"],
  },
];

describe("a repository read in expression position runs as a hoisted let (all five backends)", () => {
  for (const c of CASES) {
    it(`${c.backend}: ${c.path}`, () => {
      const src = file(c.path);
      for (const e of c.expect) expect(src).toContain(e);
      for (const n of c.never) expect(src).not.toContain(n);
    });
  }

  it("node: a read in a requires gate and a precondition runs ahead of its statement", () => {
    const src = file("api/shop/dispatch.ts");
    expect(src).toContain("const readItems = await items.findBig(0);");
    expect(src).toContain("readItems.length >= 0");
    expect(src).toContain("if (!(readItems2.qty >= 0))");
  });

  it.each([
    ["node", "api/shop/dispatch.ts", "for (const o of readItems) {"],
    ["python", "apy/app/application/sweep.py", "for o in read_items:"],
    [
      "java",
      "aj/src/main/java/com/loom/aj/application/workflows/SweepHandler.java",
      "for (var o : readItems)",
    ],
    ["dotnet", "ad/Application/Items/Commands/SweepHandler.cs", "foreach (var o in readItems)"],
    ["elixir", "ae/lib/ae/shop/handlers/sweep.ex", "Enum.reduce_while(read_items,"],
  ])("%s: a `for` iterable read runs as a hoisted let the loop iterates", (_b, path, loop) => {
    const src = file(path);
    expect(src).toContain(loop);
    expect(src).not.toContain("(Items).every(");
    expect(src).not.toContain("Enum.all?(items");
  });

  it("node: the emitted routes bind every name they read (no dangling repository)", () => {
    assertNodeTypesAvailable();
    const found = unboundSymbols(files, "api");
    expect(found, formatUnbound(found)).toEqual([]);
  });
});
