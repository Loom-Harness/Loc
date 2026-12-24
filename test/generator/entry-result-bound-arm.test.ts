// An expected-failure entry point that answers a BOUND union arm — `match r {
// Order v => { return v }  Unsettled v => { return v } }`, the shape
// `handlers` mints over an operation's `T or E` — rather than a record
// it constructs.  The arm is the operation's own result: on each backend its
// error / payload fields are read off the bound value, and the aggregate's own
// arm is built (in the domain method) from the aggregate's wire fields and read
// back after the save, so the answer carries the saved version.  The
// behavioural witness is corpus `scaffold-handlers-or-e`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const files = (platform: string) =>
  generateSystemFiles(
    readFileSync("test/fixtures/corpus/scaffold-handlers-or-e.ddd", "utf8").replace(
      "__PLATFORM__",
      platformSource(platform),
    ),
  );

const ending = (all: Map<string, string>, suffix: string): string => {
  const key = dotnetPaths(all, suffix)[0];
  expect(key, `no file ending in ${suffix}`).toBeDefined();
  return all.get(key!)!;
};

describe("a bound union arm answered by an entry point", () => {
  it("node: the own arm reads the getters; a bound error keeps its fields", async () => {
    const all = await files("node");
    expect(ending(all, "sales/order.ts")).toContain(
      'return { type: "Order", id: this.id, code: this.code, paid: this.paid, rowVersion: this.rowVersion };',
    );
    // The fixture's routes `send` their records, so the arms render in the
    // context's dispatcher, which every such route calls.
    const dispatch = ending(all, "sales/dispatch.ts");
    expect(dispatch).toContain(
      'handlerResult = { type: "Unsettled", ...(value as Record<string, unknown>) }',
    );
    expect(dispatch).toContain("getById(Ids.OrderId(String(value.id)))");
  });

  it("node: a ternary answer as a bound aggregate arm groups before .id", async () => {
    const all = await generateSystemFiles(`
system Un {
  subdomain S {
    context C has handlers {
      error Gone { }
      aggregate Employee is optimisticallyConcurrent, has crud { name: string }
      workflow Pick {
        create(a: Employee id, b: Employee id, first: bool): Employee or Gone {
          let x = Employee.get(a)
          let y = Employee.get(b)
          return first ? x : y
        }
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  api A has routes(of: S) { httpStatus Gone -> 410 }
  deployable d { platform: node contexts: [C] serves: A dataSources: [st] port: 3000 }
}
`);
    const text = [...all.values()].join("\n");
    expect(text).toContain("String((first ? x : y).id)");
    expect(text).not.toContain("String(first ? x : y.id)");
  });

  it("java: a bound error reads its accessors; the own arm is re-read", async () => {
    const all = await files("java");
    const h = ending(all, "CloseOrderHandler.java");
    expect(h).toContain("ordersRepository.getById(value.id()).code()");
    expect(h).toContain("OrderOrUnsettledResponse_Unsettled(value.code())");
  });
});
