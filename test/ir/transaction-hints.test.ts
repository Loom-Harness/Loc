// Advisories that show a transaction boundary the source does not:
// `loom.effect-in-transaction` (a call with an outside effect inside a
// database transaction or before the one a body opens where it writes — a command
// handler, a workflow's command create, a reaction), `loom.effect-in-query` (the same call in a
// query handler), both from the read/effect flag on each resource verb and the
// method of a remote api call.  The first rides the `Suggestions:` channel and
// never fails a build; the second is an error.  A workflow body writes once, at its end, so a
// writing loop or branch earns no hint.

import { describe, expect, it } from "vitest";
import { isAdvisoryCode } from "../../src/diagnostics/advisory.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { RESOURCE_VERBS } from "../../src/ir/resource-verbs.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function lowered(src: string) {
  const { model } = await parseString(src, { validate: false });
  return enrichLoomModel(lowerModel(model));
}

const handlerSys = (body: string) => `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice is optimisticallyConcurrent, has crud { email: string }
    command Run { email: string }
    commandHandler Run(cmd: Run): int {
      ${body}
      return 1
    }
  } }
  api A has routes(of: D) { route POST "/run/{email}" send Billing.Run }
  storage pg { type: postgres }
  storage box { type: smtp, config: { from: "billing@rm.test" } }
  storage blobs { type: s3, config: { bucket: "b" } }
  resource st { for: Billing, kind: state, use: pg }
  resource mail { for: Billing, kind: mailer, use: box }
  resource files { for: Billing, kind: objectStore, use: blobs }
  deployable d { platform: node, contexts: [Billing], dataSources: [st, mail, files], serves: A, port: 4000 }
}`;

const hints = async (src: string, code: string) =>
  validateLoomModel(await lowered(src)).filter((d) => d.code === code);

describe("loom.effect-in-transaction / loom.effect-in-query", () => {
  const CODE = "loom.effect-in-transaction";

  it("names an effect verb (send, put) in a command handler", async () => {
    const hits = await hints(
      handlerSys(`mail.send(email, "Hi", "Body")
      files.put(email, "x")`),
      CODE,
    );
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringContaining("'mail.send(…)' in commandHandler 'Run' causes an outside effect"),
      expect.stringContaining("'files.put(…)' in commandHandler 'Run' causes an outside effect"),
    ]);
    expect(hits.every((h) => h.severity === "warning" && isAdvisoryCode(h.code))).toBe(true);
  });

  it("stays quiet on a read the handler needs (get)", async () => {
    expect(await hints(handlerSys(`let doc = files.get(email)`), CODE)).toEqual([]);
  });

  it("every resource verb declares read or effect", () => {
    const unflagged = RESOURCE_VERBS.filter((v) => typeof v.effect !== "boolean");
    expect(unflagged).toEqual([]);
  });

  const resourceSys = (members: string) => `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud {
      email: string
      operation ping() { emit Pinged { invoice: id, email: email } }
    }
    event Pinged { invoice: Invoice id  email: string }
    ${members}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  storage box { type: smtp, config: { from: "billing@rm.test" } }
  storage blobs { type: s3, config: { bucket: "b" } }
  resource st { for: Billing, kind: state, use: pg }
  resource mail { for: Billing, kind: mailer, use: box }
  resource files { for: Billing, kind: objectStore, use: blobs }
  deployable d { platform: node, contexts: [Billing], dataSources: [st, mail, files], serves: A, port: 4000 }
}`;

  it("names an effect in a transactional workflow's create, not a read", async () => {
    const hits = await hints(
      resourceSys(`workflow Notify transactional: default {
        create(email: string) {
          let doc = files.get(email)
          mail.send(email, "Hi", "Body")
        }
      }`),
      CODE,
    );
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringContaining(
        "'mail.send(…)' in workflow 'Notify' create causes an outside effect",
      ),
    ]);
  });

  it("names an effect before the commit of a create that opens its transaction late", async () => {
    // Ahead of the send that opens the transaction, and after it.
    const sent = await hints(
      resourceSys(`workflow Bill {
        create(email: string) {
          let doc = files.get(email)
          files.put(email, "x")
          send CreateInvoice { email: email }
          mail.send(email, "Hi", "Body")
        }
      }`),
      CODE,
    );
    expect(sent.map((h) => h.message)).toEqual([
      expect.stringContaining("'files.put(…)' in workflow 'Bill' create causes an outside effect"),
      expect.stringContaining("'mail.send(…)' in workflow 'Bill' create causes an outside effect"),
    ]);
    expect(sent.every((h) => h.message.includes("before the workflow commits"))).toBe(true);
    // The one write is the outbox row of a durable event.
    const channel = (retention: string, delivery: string) =>
      resourceSys(`channel Pings { carries: Pinged  delivery: ${delivery}  retention: ${retention} }
      workflow Tell {
        create(invoice: Invoice id, email: string) {
          mail.send(email, "Hi", "Body")
          emit Pinged { invoice: invoice, email: email }
        }
      }`);
    expect(await hints(channel("work", "queue"), CODE)).toHaveLength(1);
    expect(await hints(channel("ephemeral", "broadcast"), CODE)).toEqual([]);
  });

  it("stays quiet on a workflow that commits nothing", async () => {
    expect(
      await hints(
        resourceSys(`workflow Notify { create(email: string) { mail.send(email, "Hi", "Body") } }`),
        CODE,
      ),
    ).toEqual([]);
  });

  it.each([
    "",
    " persistedAs: eventLog",
  ])("says how to move an effect out of a create that keeps an instance%s", async (stored) => {
    const hits = await hints(
      resourceSys(`workflow Track${stored} {
          invoice: Invoice id
          create(invoice: Invoice id, email: string) { mail.send(email, "Hi", "Body") }
        }`),
      CODE,
    );
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringMatching(
        /'mail\.send\(…\)' in workflow 'Track' create .* a workflow without state that emits the result/,
      ),
    ]);
  });

  it("names an effect in a reaction — an on reactor and an event-triggered create", async () => {
    const hits = await hints(
      resourceSys(`workflow Trail {
        invoice: Invoice id
        create(e: Pinged) by e.invoice {
          invoice := e.invoice
          files.put("trail/" + e.email, e.email)
        }
        on(e: Pinged) by e.invoice { mail.send(e.email, "Hi", "Body") }
      }`),
      CODE,
    );
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringContaining("'files.put(…)' in workflow 'Trail' create(Pinged)"),
      expect.stringContaining("'mail.send(…)' in workflow 'Trail' on(Pinged)"),
    ]);
    expect(hits.every((h) => h.message.includes("a redelivered event repeats it"))).toBe(true);
  });

  it("names an effect in a query handler with its own code, not a read", async () => {
    const src = resourceSys(`query Peek { email: string }  queryHandler Peek(q: Peek): int {
        let doc = files.get(q.email)
        mail.send(q.email, "Hi", "Body")
        return 1
      }`).replace(
      "api A has routes(of: D)",
      `api A has routes(of: D) { route GET "/peek/{email}" send Billing.Peek }`,
    );
    const hits = await hints(src, "loom.effect-in-query");
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringContaining("queryHandler 'Peek': 'mail.send(…)' causes an outside effect"),
    ]);
    expect(hits[0]!.severity).toBe("error");
    expect(isAdvisoryCode(hits[0]!.code)).toBe(false);
    expect(await hints(src, CODE)).toEqual([]);
  });

  it("names a non-GET call to another service, not a GET", async () => {
    const hits = await hints(
      `
system S {
  subdomain D {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud { code: string }
      workflow Place transactional: default {
        create(id: Orders.Order id, code: string) {
          let o = orders.getOrderById(id)
          let created = orders.createOrder({ code: code })
          send CreateShipment { code: o.code }
        }
      }
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders { for: Shipping, kind: api, use: OrdersApi }
  deployable ordersSvc { platform: node, contexts: [Orders], dataSources: [ordersState], serves: OrdersApi, port: 4000 }
  deployable shippingSvc { platform: node, contexts: [Shipping], dataSources: [shippingState, orders], port: 4001, serves: none
}
}`,
      CODE,
    );
    expect(hits.map((h) => h.message)).toEqual([
      expect.stringMatching(
        /'orders POST [^']+' in workflow 'Place' create causes an outside effect/,
      ),
    ]);
  });

  it("refuses nothing: a resource call in a transactional workflow is legal", async () => {
    const loom = await lowered(
      resourceSys(
        `workflow Notify transactional: default { create(email: string) { mail.send(email, "Hi", "Body") } }`,
      ),
    );
    expect(validateLoomModel(loom).filter((d) => d.severity === "error")).toEqual([]);
  });
});

const wfSys = (wf: string) => `
system S {
  subdomain M { context C {
    aggregate Item has crud {
      qty: int
      operation take() { precondition qty > 0  qty := qty - 1 }
    }
    criterion Any of Item = qty >= 0
    ${wf}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;

const LOOP = `for x in Item.all(Any, page: { offset: 0, limit: 50 }) { x.take() }`;

describe("a workflow body that writes in a loop", () => {
  it("earns no hint: it writes once, at its end", async () => {
    const src = wfSys(`workflow drain { create() { ${LOOP} } }`);
    expect(await hints(src, "loom.effect-in-transaction")).toEqual([]);
    expect(
      await hints(
        src.replace("platform: node", "platform: dotnet"),
        "loom.target-frozen-unsupported",
      ),
    ).toEqual([]);
  });
});
