// Every workflow block is one transaction, with no keyword.  A body whose
// failure must undo writes it already made (it answers `T or E`, sends a
// command, or re-checks a held row's write scope) holds one from its start on a
// frozen backend (`workflowRunsInTransaction`), at the connection's level: only
// `transactional` pins one.  A live backend opens it late (`workflowWritePoint`).
// `isolationLevel: <level>` is the command handler's own level.

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { bodyIsolation, workflowRunsInTransaction } from "../../src/ir/plan/index.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const entryResult = (keyword: string) => `
system S {
  subdomain M { context C {
    error Declined { reason: string }
    payload Receipt { left: int }
    aggregate Account is optimisticallyConcurrent, has crud {
      balance: int
      operation withdraw(amt: int) { precondition amt <= balance  balance := balance - amt }
    }
    command WithdrawAccount { id: Account id  amt: int }
    commandHandler WithdrawAccount(cmd: WithdrawAccount) {
      let o = Account.get(cmd.id)
      o.withdraw(cmd.amt)
    }

    workflow Pay${keyword} {
      create(account: Account id, amt: int): Receipt or Declined {
        let a = Account.get(account)
        send WithdrawAccount { id: account, amt: amt }
        let aNow = Account.get(account)
        return Receipt { left: aNow.balance }
      }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none
}
}`;

/** The corpus fixture whose `touchNotes` re-checks a held row's write scope. */
const recheck = (keyword: string) =>
  fs
    .readFileSync("test/fixtures/corpus/tenancy-hierarchy.ddd", "utf8")
    .replaceAll("__PLATFORM__", platformSource("node"))
    .replace(/workflow touchNotes( transactional)? \{/, `workflow touchNotes${keyword} {`);

async function lowered(src: string) {
  const { model } = await parseString(src, { validate: false });
  return enrichLoomModel(lowerModel(model));
}

function workflow(loom: Awaited<ReturnType<typeof lowered>>, name: string) {
  for (const sys of loom.systems)
    for (const sd of sys.subdomains)
      for (const ctx of sd.contexts)
        for (const wf of ctx.workflows) if (wf.name === name) return { wf, ctx };
  throw new Error(`no workflow ${name}`);
}

describe("a workflow block is one transaction without `transactional`", () => {
  it.each([
    ["an entry-result workflow", entryResult(""), "Pay"],
    ["a write-scope re-checking workflow", recheck(""), "touchNotes"],
  ])("%s validates and holds one at the connection's level", async (_what, src, name) => {
    const loom = await lowered(src);
    expect(validateLoomModel(loom).filter((d) => d.severity === "error")).toEqual([]);
    const { wf, ctx } = workflow(loom, name);
    expect(workflowRunsInTransaction(wf, ctx)).toBe(true);
    expect(bodyIsolation({ kind: "workflow", wf }, ctx, loom.systems[0])).toEqual({
      holdsTransaction: true,
    });
  });
});

/** `Take` names `level`; `Hold`, declared `workflow Hold${header}`, sends to it
 *  from its create and from a reaction. */
const sending = (level: string, header: string, dataSource = "") => `
system S {
  subdomain M { context C has handlers {
    event Held { stock: Stock id }
    aggregate Stock has crud { qty: int  operation take(n: int) { qty := qty - n } }
    command Take { stock: Stock id }
    commandHandler Take(cmd: Take)${level} { let s = Stock.get(cmd.stock)  s.take(1) }
    workflow Hold${header} { create(stock: Stock id) { send Take { stock: stock } } }
    workflow Again${header} {
      stock: Stock id
      create(e: Held) by e.stock { send Take { stock: e.stock } }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${dataSource} }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;

describe("isolation(<level>) on a command handler", () => {
  const levelOf = async (src: string) => {
    const loom = await lowered(src);
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const handler = ctx.commandHandlers.find((h) => h.name === "Take")!;
    return bodyIsolation({ kind: "command-handler", handler }, ctx, loom.systems[0]).level;
  };

  it("is the handler's level, else the data source's, else the connection's", async () => {
    const own = ", isolationLevel: repeatableRead";
    expect(await levelOf(sending(" isolationLevel: serializable", "", own))).toBe("serializable");
    expect(await levelOf(sending("", "", own))).toBe("repeatableRead");
    expect(await levelOf(sending("", ""))).toBeUndefined();
  });

  const refusals = async (src: string) =>
    validateLoomModel(await lowered(src))
      .filter((d) => d.code === "loom.workflow-send-isolation")
      .map((d) => d.message);

  it("is refused in a send that joins a transaction at another level", async () => {
    const plain = await refusals(sending(" isolationLevel: serializable", ""));
    expect(plain).toHaveLength(2);
    expect(plain[0]).toContain("workflow 'Hold' create");
    expect(plain[0]).toContain("the connection's default level");
    const other = await refusals(
      sending(" isolationLevel: serializable", " transactional: repeatableRead"),
    );
    expect(other).toHaveLength(2);
    expect(other[0]).toContain("'repeatableRead'");
  });

  it("is a warning where the handler only has it from its data source", async () => {
    const own = ", isolationLevel: repeatableRead";
    const said = async (workflow: string) =>
      validateLoomModel(await lowered(sending("", workflow, own)))
        .filter((d) => d.code === "loom.workflow-send-isolation")
        .map((d) => d.severity);
    expect(await said("")).toEqual(["warning", "warning"]);
    // A `transactional` workflow has the data source's level too.
    expect(await said(" transactional: default")).toEqual([]);
  });

  it("is accepted where the transaction has that level", async () => {
    expect(
      await refusals(sending(" isolationLevel: serializable", " transactional: serializable")),
    ).toEqual([]);
    expect(
      await refusals(
        sending(
          " isolationLevel: serializable",
          " transactional: default",
          ", isolationLevel: serializable",
        ),
      ),
    ).toEqual([]);
    expect(await refusals(sending("", ""))).toEqual([]);
  });
});
