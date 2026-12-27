// Which rows a body writes together (`src/ir/plan/save-order.ts`) and which effects
// outside the database an answer names (`src/ir/plan/outside-effects.ts`).  What the
// order does under two requests at once runs in `test/behavioral/save-order.mjs`.
import { beforeAll, describe, expect, it } from "vitest";
import { announcementPlan } from "../../../src/ir/plan/after-save.js";
import { outsideEffects } from "../../../src/ir/plan/outside-effects.js";
import { type SaveStep, saveSteps, writesTogether } from "../../../src/ir/plan/save-order.js";
import { LIVE_SAVES } from "../../../src/ir/plan/workflow-parent-saves.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

let ctx: EnrichedBoundedContextIR;
beforeAll(async () => {
  const loom = await buildLoomModel(`
system Orders {
  subdomain Bank {
    context Ledger has handlers {
      aggregate Wallet has crud { bal: int  operation put(n: int) { bal := bal + n } }
      aggregate Seat has crud { code: string  unique (code)  operation sit(c: string) { code := c } }
      aggregate Bill has crud { n: int  operation pay(n: int) { this.n := n } }
      aggregate Slip has crud { n: int  operation tear() extern { } }
      command Two { a: Wallet id, b: Wallet id }
      commandHandler Two(cmd: Two) {
        let x = Wallet.get(cmd.a)
        let y = Wallet.get(cmd.b)
        x.put(1)
        let z = Wallet.create(bal: 1)
        y.put(1)
      }
      command Reseat { a: Seat id, b: Seat id }
      commandHandler Reseat(cmd: Reseat) {
        let x = Seat.get(cmd.a)
        let y = Seat.get(cmd.b)
        x.sit("a")
        y.sit("b")
      }
      command One { a: Bill id }
      commandHandler One(cmd: One) {
        let x = Bill.get(cmd.a)
        mails.send("a@b.c", "s", "b")
        mails.send("a@b.c", "s", "b")
        x.pay(1)
      }
      command Look { a: Bill id }
      commandHandler Look(cmd: Look) {
        let x = Bill.get(cmd.a)
        files.get("k")
        x.pay(1)
      }
      command Tear { a: Slip id }
      commandHandler Tear(cmd: Tear) {
        let x = Slip.get(cmd.a)
        x.tear()
      }
      workflow Both {
        create(a: Bill id, s: Slip id) {
          files.put("k", "v")
          send One { a: a }
          send Tear { a: s }
        }
      }
    }
  }
  api BankApi has routes(of: Bank)
  storage pg { type: postgres }
  storage disk { type: localDisk }
  storage post { type: smtp, config: { from: "a@b.c" } }
  resource state { for: Ledger, kind: state, use: pg }
  resource files { for: Ledger, kind: objectStore, use: disk }
  resource mails { for: Ledger, kind: mailer, use: post }
  deployable d { platform: node contexts: [Ledger] dataSources: [state, files, mails] serves: BankApi port: 4000 }
}
language Domain {
  term Wallet { plural: Wallets }
  term Seat { plural: Seats }
  term Bill { plural: Bills }
  term Slip { plural: Slips }
  term Both { plural: Boths }
}`);
  ctx = enrichedContexts(loom).find((c) => c.name === "Ledger")!;
});

const handler = (name: string) => {
  const h = ctx.commandHandlers.find((x) => x.name === name || x.name === `${name}Handler`);
  if (!h) throw new Error(`no ${name} among ${ctx.commandHandlers.map((x) => x.name)}`);
  return h;
};
const spelled = (s: SaveStep) =>
  s.kind === "one" ? s.one.save.name : s.saves.map((e) => e.save.name);
/** The steps of the saves at the end of the handler `name`. */
const endSteps = (name: string) => {
  const { statements, savesAtExit } = handler(name);
  const plan = announcementPlan(statements, savesAtExit, LIVE_SAVES);
  const placed = savesAtExit.map((save) => ({ save, at: plan.atEnd(statements, save.name)! }));
  return saveSteps(placed, ctx.aggregates).map(spelled);
};

describe("the order of a body's saves", () => {
  it("inserts the created rows first, then writes the loaded ones together", () => {
    expect(endSteps("Two")).toEqual(["z", ["x", "y"]]);
  });

  it("keeps the body's order for an aggregate with a unique key", () => {
    expect(endSteps("Reseat")).toEqual(["x", "y"]);
  });

  it("gives the write of several rows only to the repositories that need it", () => {
    expect(ctx.aggregates.map((a) => a.name).filter((a) => writesTogether(ctx, a))).toEqual([
      "Wallet",
    ]);
  });
});

const scope = { contexts: [] as EnrichedBoundedContextIR[], commitsApart: () => false };
beforeAll(() => {
  scope.contexts = [ctx];
});

describe("the effects outside the database a refused commit names", () => {
  it("names each once, and no read", () => {
    expect(outsideEffects(handler("One"), scope)).toEqual(["a mail was sent"]);
    expect(outsideEffects(handler("Look"), scope)).toEqual([]);
  });

  it("names those of hand-written code and of the handlers a body sends to", () => {
    expect(outsideEffects(handler("Tear"), scope)).toEqual(["hand-written code ran"]);
    expect(outsideEffects(ctx.workflows.find((w) => w.name === "Both")!, scope)).toEqual([
      "a stored file was changed",
      "a mail was sent",
      "hand-written code ran",
    ]);
  });

  it("names a send that commits in another database", () => {
    const both = ctx.workflows.find((w) => w.name === "Both")!;
    expect(
      outsideEffects(both, { ...scope, commitsApart: (send) => send.record === "One" }),
    ).toEqual([
      "a stored file was changed",
      "a change in another database was stored",
      "a mail was sent",
      "hand-written code ran",
    ]);
  });
});
