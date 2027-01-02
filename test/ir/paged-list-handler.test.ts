// A `paged` query handler may page every row with the bare `Repo.all()`: it
// pages through the aggregate's own list read (the one `GET /<aggs>` runs),
// so it never loads the table.  Anywhere else the bare read stays refused, and
// on an aggregate whose list read is not paged in SQL it is refused too.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

/** `Order` as an event log. */
const LOGGED = `event Opened { order: Order id, code: string }
      aggregate Order persistedAs: eventLog {
        code: string
        create(code: string) { emit Opened { order: id, code: code } }
        apply(e: Opened) { code := e.code }
      }`;

const SRC = (opts: { agg?: string; ret?: string; handler?: "query" | "command" } = {}) => `
system S {
  subdomain Sales {
    context Ordering has handlers {
      ${opts.agg ?? "aggregate Order has crud { code: string }"}
      ${opts.handler ?? "query"} ListOrders { }
      ${opts.handler ?? "query"}Handler ListOrders(q: ListOrders)${
        opts.handler === "command" ? "" : `: ${opts.ret ?? "Order paged"}`
      } {
        let r = Order.all()
        ${opts.handler === "command" ? "" : "return r"}
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  resource ev { for: Ordering, kind: eventLog, use: pg }
  deployable d { platform: node contexts: [Ordering] resources: [st, ev] port: 4000  serves: none }
}`;

async function codes(src: string): Promise<string[]> {
  return (await validate(src)).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);
}

describe("Repo.all() in a paged query handler", () => {
  it("is admitted on a single-table relational aggregate", async () => {
    expect(await codes(SRC())).toEqual([]);
  });

  it("stays refused in a handler that is not paged", async () => {
    const out = await codes(SRC({ handler: "command" }));
    expect(out.some((c) => c.startsWith("loom.workflow-load-array-unsupported"))).toBe(true);
  });

  it("is admitted on an event log where no frozen backend hosts the context", async () => {
    expect(await codes(SRC({ agg: LOGGED }))).toEqual([]);
  });

  it("is refused on an event log a frozen backend hosts", async () => {
    const out = await codes(SRC({ agg: LOGGED }).replace("platform: node", "platform: python"));
    expect(out.some((c) => c.startsWith("loom.paged-list-unsupported"))).toBe(true);
  });
});
