// `handlers` prints the event-stream read of every event-sourced
// aggregate that folds an event, and `routes` routes it at
// `GET /<aggs>/{id}/events`.  The stream's behaviour is gated by the
// `event-stream` corpus fixture; this pins what the macros print (unfold) and
// how an authored name is treated.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isApi, isQueryHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

const SRC = (extra = "") => `
  system Bank {
    subdomain Ops {
      context Ledger has handlers {
        event Opened { account: Account id, owner: string }
        aggregate Account persistedAs: eventLog {
          owner: string
          create open(owner: string) { emit Opened { account: id, owner: owner } }
          apply(e: Opened) { owner := e.owner }
        }
        ${extra}
      }
    }
    api BankApi has routes(of: Ops)
    storage pg { type: postgres }
    resource log { for: Ledger, kind: eventLog, use: pg }
    deployable d { platform: node, contexts: [Ledger], dataSources: [log], serves: BankApi, port: 5001 }
  }
`;

describe("handlers — the event-stream read", () => {
  it("prints the paged handler over the aggregate's repository", async () => {
    const { model } = await parseString(withPlurals(SRC()), { validate: false });
    const h = [...AstUtils.streamAllContents(model)]
      .filter(isQueryHandler)
      .find((q) => q.name === "AccountEvents")!;
    const src = printStructural(h);
    expect(src).toContain(
      "query AccountEvents { id: Account id }  queryHandler AccountEvents(q: AccountEvents): AccountEvent paged",
    );
    expect(src).toContain("let events = Accounts.events(id)");
    expect(src).toContain("return e");
  });

  it("is routed by routes at GET /<aggs>/{id}/events", async () => {
    const { model } = await parseString(withPlurals(SRC()), { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi)!;
    const r = api.routes.filter((x) => x.target?.handler === "AccountEvents");
    expect(r.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /accounts/{id}/events"]);
  });

  it("refuses an authored declaration of the handler's name", async () => {
    const { errors } = await parseString(
      withPlurals(SRC("channel AccountEvents { carries: [Opened]  retention: ephemeral }")),
    );
    expect(errors.join("\n")).toContain("already declared there (channel");
  });
});
