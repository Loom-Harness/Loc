// #3227's follow-ups (#3263), pinned at the generator level.  The runtime proof
// is the `money-nullable` corpus fixture (every behavioural backend leg) and the
// `money-compare-ui-*` frontend cases (test/behavioral/corpus.json); these pins
// keep each emitter's spelling honest between those runs.
//
//   1. An ORDERING against an absent `money?` / `decimal?` answers false on
//      every backend (SQL's UNKNOWN, .NET's lifted operators).
//   2. Frontend money `==` / ordering compares by VALUE on every frontend.
//   3. Elixir's in-memory document path computes money on `%Decimal{}`.
//   4. Java boxes a nullable `int?` against a `decimal` without unboxing null.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { designClauseFor, platformSource } from "../fixtures/corpus/backends.js";

const BACKEND = (platform: string) => `
system R {
  subdomain S { context C with scaffoldHandlers {
    aggregate Quote {
      fee: money?
      qty: int?
      rate: decimal
      cap: decimal?
      derived feeOverFive: bool = fee > money("5")
      derived fiveUnderFee: bool = money("5") < fee
      derived capAtLeastRate: bool = cap >= rate
      derived qtyOverRate: bool = qty > rate
      derived qtyIsRate: bool = qty == rate
      create(fee: money?, qty: int?, rate: decimal, cap: decimal?) {
        fee := fee
        qty := qty
        rate := rate
        cap := cap
      }
    }
    repository Quotes for Quote { }
    aggregate Ledger {
      balance: money
      limit: money?
      create(balance: money, limit: money?) {
        balance := balance
        limit := limit
      }
      operation spend(amount: money) {
        precondition amount > money("0")
        balance := balance + amount
      }
      operation setLimit(x: money?) {
        precondition x >= balance
        limit := x
      }
    }
    repository Ledgers for Ledger
    criterion Over(min: money) of Ledger = this.balance > min
    queryHandler ListOver(min: money): Ledger[] {
      let r = Ledgers.all(Over(min))
      return r
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Ledger: document } }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [st], port: 3000, serves: none }
}
`;

/** The static-bundle frameworks render on `platform: web`, named by the ui's
 *  `framework:`; feliz and flutter are their own platforms. */
const isWeb = (framework: string): boolean => framework !== "feliz" && framework !== "flutter";

const FRONTEND = (framework: string) => `
system U {
  subdomain S { context C with scaffoldHandlers {
    aggregate Inv { subtotal: money }
    repository Invs for Inv { }
  } }
  api CApi with scaffoldApi(of: S)
  ui Web {
    ${isWeb(framework) ? `framework: ${framework}` : ""}
    page Cmp {
      route: "/cmp"
      state {
        ten: money = money("10")
        nine: money = money("9")
        absent: money? = null
        present: money? = money("10.0")
      }
      body: Stack {
        Text { ten == nine ? "eq" : "ne" },
        Text { nine < ten ? "lt" : "ge" },
        Text { absent < ten ? "abs-lt" : "abs-ge" },
        Text { present == ten ? "opt-eq" : "opt-ne" },
        Text { absent == present ? "both-eq" : "both-ne" }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: CApi, port: 3000 }
  deployable web { platform: ${isWeb(framework) ? "web" : framework}${designClauseFor(framework)}, targets: api, ui: Web, port: 3001 }
}
`;

async function file(source: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(source);
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no generated file ending in ${suffix}`);
  return hit[1];
}

async function fileMatching(source: string, re: RegExp, needle: string): Promise<string> {
  const files = await generateSystemFiles(source);
  const hit = [...files.entries()].find(([p, c]) => re.test(p) && c.includes(needle));
  if (!hit) throw new Error(`no generated file matching ${re} containing ${needle}`);
  return hit[1];
}

describe("1 — an ordering against an absent money? / decimal? is false", () => {
  it("node: `?.` → `?? false` on a Decimal, `?? NaN` on a number", async () => {
    const q = await file(BACKEND("node"), "c/quote.ts");
    expect(q).toContain('return ((this._fee)?.gt(new Decimal("5")) ?? false);');
    expect(q).toContain('return new Decimal("5").lt((this._fee) ?? NaN);');
    expect(q).toContain("return ((this._cap) ?? NaN) >= this._rate;");
    expect(q).toContain("return ((this._qty) ?? NaN) > this._rate;");
    expect(q).not.toContain("(this._fee)!");
  });
});

describe("2 — frontend money comparisons compare by value", () => {
  for (const [framework, suffix] of [
    ["react", ".tsx"],
    ["vue", ".vue"],
    ["svelte", ".svelte"],
  ] as const) {
    it(`${framework}: through Decimal.sub, absent → "NaN"`, async () => {
      const page = await fileMatching(
        FRONTEND(framework),
        new RegExp(`${suffix.replace(".", "\\.")}$`),
        '"abs-lt"',
      );
      expect(page).toContain("Decimal.sub(ten, nine).isZero()");
      expect(page).toContain("Decimal.sub(nine, ten).lt(0)");
      expect(page).toContain('Decimal.sub((absent) ?? "NaN", ten).lt(0)');
      expect(page).toContain('Decimal.sub((present) ?? "NaN", ten).isZero()');
      expect(page).toContain(
        '((absent) == null ? (present) == null : Decimal.sub((absent) ?? "NaN", (present) ?? "NaN").isZero())',
      );
      expect(page).not.toContain("ten === nine");
      expect(page).not.toContain("nine < ten");
    });
  }

  it("angular: the same static form, inside the template grammar", async () => {
    const page = await fileMatching(FRONTEND("angular"), /\.ts$/, "abs-lt");
    expect(page).toContain("Decimal.sub(nine(), ten()).lt(0)");
    expect(page).toContain('Decimal.sub((absent()) ?? "NaN", ten()).lt(0)');
    expect(page).toContain("protected readonly Decimal = Decimal;");
  });
});
