// `Ledger.create(…)` on an event-sourced aggregate means two things by
// position.  In a command body (a handler, a workflow) it issues the create
// ACTION: the arguments are the action's parameters and every backend renders
// the aggregate's own creation factory.  In a unit test it builds the
// aggregate from its field set.  This holds both readings apart; the
// scaffolded create handler of an event-log aggregate (`scaffoldHandlers`) is
// the position that needs the first.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/index.js";

const sys = (platform: string, inAgg = "", inCtx = "") => `
system S {
  subdomain Core {
    context Books with scaffoldHandlers {
      event Filed { ledger: Ledger id, amount: int }
      aggregate Ledger persistedAs: eventLog {
        total: int
        create open(amount: int) { emit Filed { ledger: id, amount: amount } }
        apply(e: Filed) { total := e.amount }
        ${inAgg}
      }
      repository Ledgers for Ledger { }
      ${inCtx}
    }
  }
  api BooksApi with scaffoldApi(of: Core)
  storage pg { type: postgres }
  resource st { for: Books, kind: state, use: pg }
  resource log { for: Books, kind: eventLog, use: pg }
  deployable d { platform: ${platform}, contexts: [Books], dataSources: [st, log], serves: BooksApi, port: 3000 }
}`;

describe("event-sourced `create` call by position", () => {
  it("the scaffolded create handler passes the action's parameters", async () => {
    const { errors } = await parseString(sys("node"));
    expect(errors).toEqual([]);
  });

  it("a unit test still builds the aggregate from its fields", async () => {
    const { errors } = await parseString(
      sys(
        "node",
        'test "from fields" { let l = Ledger.create(total: 3)\n expect(l.total).toBe(3) }',
      ),
    );
    expect(errors).toEqual([]);
  });

  it("a handler cannot pass a folded field the action does not take", async () => {
    const { errors } = await parseString(
      sys(
        "node",
        "",
        `command SeedCmd { n: int }
      commandHandler Seed(cmd: SeedCmd) { let l = Ledger.create(total: cmd.n) }`,
      ),
    );
    expect(errors.join("\n")).toMatch(/total/);
  });

  for (const platform of ["node", "dotnet", "java", "python", "elixir"] as const) {
    it(`${platform}: the create handler renders the action's argument`, async () => {
      const files = await generateSystemFiles(sys(platform));
      const calls = [...files.entries()].filter(([, text]) =>
        /Ledger\.[cC]reate\(|create_ledger\(%\{amount: amount\}\)/.test(text),
      );
      expect(calls.length, "a handler calls the creation factory").toBeGreaterThan(0);
      expect(calls.map(([, text]) => text).join("\n")).toMatch(
        /amount: (cmd\.amount|command\.Amount|amount)|\(amount\)|amount=amount/,
      );
    });
  }
});
