// A hand-written `queryHandler` / `commandHandler` that reads an aggregate
// gated by `policy { read X requires … }` enforces that gate before the read,
// on every backend — the same 403 the derived `GET /<aggs>/{id}` answers.
// Enrichment (`applyHandlerReadGates`) prepends the gate as a leading
// `requires`; each backend renders it as it renders any handler `requires`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { applyHandlerReadGates } from "../../src/ir/enrich/policy-read-gates.js";
import { lowerModel, mergeLoomModels } from "../../src/ir/lower/lower.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const BACKENDS = ["node", "dotnet", "python", "java", "elixir"] as const;
const GATE = "currentUser.role == agent";

const SRC = (
  platform: string,
  opts: {
    policy?: boolean;
    body?: string;
    extra?: string;
    orderWith?: string;
    audited?: boolean;
  } = {},
) => `
  system Shop {
    roles { agent clerk }
    user { id: guid  role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain Sales {
      context Shop has handlers {
        aggregate Order ${opts.audited ? "is changeAudited " : ""}${opts.orderWith ?? "has crud"} { code: string }
        aggregate Note has crud { text: string }
        criterion ByCode(code: string) of Order = this.code == code
        ${opts.policy === false ? "" : `policy { read Order requires ${GATE} }`}
        query GetOrderByCode { code: string }
        queryHandler GetOrderByCode(q: GetOrderByCode): Order {
          ${opts.body ?? "if let x = Order.find(ByCode(q.code)) { return x } else { notFound }"}
        }
        query GetNote { noteId: Note id }
        queryHandler GetNote(q: GetNote): Note {
          let n = Note.get(q.noteId)
          return n
        }
        ${opts.extra ?? ""}
      }
    }
    api A has routes(of: Sales) {
      route GET "/orders/by_code" send Shop.GetOrderByCode
      route GET "/notes/one" send Shop.GetNote
    }
    storage pg { type: postgres }
    resource st { for: Shop, kind: state, use: pg }
    deployable d { platform: ${platformSource(platform)}, contexts: [Shop], dataSources: [st], serves: A, port: 5001, auth: required }
  }
`;

async function ctxIR(src: string) {
  const { model } = await parseString(src);
  const enriched = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
  const ctx = enriched.systems[0]?.subdomains.flatMap((s) => s.contexts)[0];
  if (!ctx) throw new Error("no context");
  return { ctx, enriched };
}

const requiresCount = (
  ctx: Awaited<ReturnType<typeof ctxIR>>["ctx"],
  name: string,
): number | undefined =>
  ctx.queryHandlers?.find((q) => q.name === name)?.statements.filter((s) => s.kind === "requires")
    .length;

describe("handler read gates — IR (phase ⑥)", () => {
  it("gates a history read: a row's trail is a read of the row", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        audited: true,
        extra: `query OrderChangeCount { orderId: Order id }  queryHandler OrderChangeCount(q: OrderChangeCount): int {
          let h = Order.history(q.orderId)
          return h.count
        }`,
      }),
    );
    const first = ctx.queryHandlers?.find((q) => q.name === "OrderChangeCount")?.statements[0];
    expect(first?.kind).toBe("requires");
    expect(first?.kind === "requires" && first.readGateOf).toBe("Order");
  });

  it("gates a workflow instance read with the workflow's instance gate", async () => {
    const wf = (gate: string) => `workflow Track${gate} {
          orderId: Order id
          create(orderId: Order id) by orderId { let o = Order.get(orderId) }
        }
        query TrackCount { orderId: Order id }
        queryHandler TrackCount(q: TrackCount): int {
          let xs = Track.instances()
          let one = Track.instance(q.orderId)
          return xs.count
        }`;
    const { ctx } = await ctxIR(
      SRC("node", { policy: false, extra: wf(" requires currentUser.role == clerk") }),
    );
    const stmts = ctx.queryHandlers?.find((q) => q.name === "TrackCount")?.statements ?? [];
    expect(stmts[0]?.kind === "requires" && stmts[0].readGateOf).toBe("Track");
    // One gate for the two reads of the same workflow.
    expect(stmts.filter((s) => s.kind === "requires")).toHaveLength(1);
    const { ctx: open } = await ctxIR(SRC("node", { policy: false, extra: wf("") }));
    expect(requiresCount(open, "TrackCount")).toBe(0);
  });

  it("gates a folded projection read with the projection's own gate", async () => {
    const proj = (gate: string) => `event Placed { order: Order id }
        channel L { carries: Placed  delivery: broadcast  retention: ephemeral }
        projection Overview keyed by order${gate} {
          order: Order id
          count: int
          on(e: Placed) { count += 1 }
        }
        query OverviewCount { orderId: Order id }
        queryHandler OverviewCount(q: OverviewCount): int {
          let xs = Overview.all()
          let one = Overview.get(q.orderId)
          return xs.count
        }`;
    const { ctx } = await ctxIR(
      SRC("node", { policy: false, extra: proj(" requires currentUser.role == clerk") }),
    );
    const stmts = ctx.queryHandlers?.find((q) => q.name === "OverviewCount")?.statements ?? [];
    expect(stmts[0]?.kind === "requires" && stmts[0].readGateOf).toBe("Overview");
    // One gate for the two reads of the same projection.
    expect(stmts.filter((s) => s.kind === "requires")).toHaveLength(1);
    const { ctx: open } = await ctxIR(SRC("node", { policy: false, extra: proj("") }));
    expect(requiresCount(open, "OverviewCount")).toBe(0);
  });

  it("prepends the read gate to a handler that reads the gated aggregate", async () => {
    const { ctx } = await ctxIR(SRC("node"));
    const first = ctx.queryHandlers?.find((q) => q.name === "GetOrderByCode")?.statements[0];
    expect(first?.kind).toBe("requires");
    expect(first?.kind === "requires" && first.source).toBe(
      'read Order requires currentUser.role == "agent"',
    );
  });

  it("leaves a handler over an ungated aggregate alone (negative)", async () => {
    const { ctx } = await ctxIR(SRC("node"));
    expect(requiresCount(ctx, "GetNote")).toBe(0);
  });

  it("adds no gate when the context declares no read policy (negative)", async () => {
    const { ctx } = await ctxIR(SRC("node", { policy: false }));
    expect(requiresCount(ctx, "GetOrderByCode")).toBe(0);
    expect(requiresCount(ctx, "GetNote")).toBe(0);
  });

  it("gates a paged retrieval read (`Repo.all(<Retrieval>)`)", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `retrieval Everything() of Order { where this.code != "" }
        query ListOrders { }
        queryHandler ListOrders(q: ListOrders): Order paged {
          let r = Order.all(Everything())
          return r
        }`,
      }),
    );
    const h = ctx.queryHandlers?.find((q) => q.name === "ListOrders");
    expect(h?.statements[0]?.kind).toBe("requires");
  });

  it("gates a handler whose only read of the gated aggregate is an `ignoring` read", async () => {
    // `ignoring` widens past capability filters, never past authorization: the
    // widened repository method carries no gate of its own, so the handler's
    // leading `requires` is what enforces `policy read` for it.
    const { ctx } = await ctxIR(
      SRC("node", {
        orderWith: "is softDeletable has crud",
        body: "if let x = Order.find(ByCode(code)) ignoring softDeletable { return x } else { notFound }",
      }),
    );
    const h = ctx.queryHandlers?.find((q) => q.name === "GetOrderByCode");
    const ifLet = h?.statements.find((s) => s.kind === "if-let");
    expect(
      ifLet?.kind === "if-let" && ifLet.bypassRead,
      "the read is the widened one",
    ).toBeTruthy();
    const first = h?.statements[0];
    expect(first?.kind).toBe("requires");
    expect(first?.kind === "requires" && first.source).toBe(
      'read Order requires currentUser.role == "agent"',
    );
  });

  it("gates a commandHandler that reads", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `command Touch { orderId: Order id }  commandHandler Touch(cmd: Touch) {
          let o = Order.get(cmd.orderId)
        }`,
      }),
    );
    const c = ctx.commandHandlers?.find((q) => q.name === "Touch");
    expect(c?.statements[0]?.kind).toBe("requires");
  });

  it("does not repeat a gate the author already wrote first, and is idempotent", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        body: `requires ${GATE}
          if let x = Order.find(ByCode(code)) { return x } else { notFound }`,
      }),
    );
    expect(requiresCount(ctx, "GetOrderByCode")).toBe(1);
    const again = {
      ...ctx,
      queryHandlers: applyHandlerReadGates(ctx.queryHandlers, ctx.policyReadGates, ctx),
    };
    expect(requiresCount(again, "GetOrderByCode")).toBe(1);
  });

  it("is idempotent for a synthesised gate", async () => {
    const { ctx } = await ctxIR(SRC("node"));
    const again = {
      ...ctx,
      queryHandlers: applyHandlerReadGates(ctx.queryHandlers, ctx.policyReadGates, ctx),
    };
    expect(requiresCount(again, "GetOrderByCode")).toBe(1);
    expect(again.queryHandlers).toEqual(ctx.queryHandlers);
  });
});

describe("handler read gates — emitted handlers", () => {
  for (const platform of BACKENDS) {
    it(`${platform}: the routed handler answers the gate's 403`, async () => {
      const files = await generateSystemFiles(SRC(platform));
      const hit = [...files.values()].filter(
        (c) =>
          /Forbidden: read Order requires/.test(c) &&
          /(?:run_?find_?all_?by|\.findByCode(?:Async)?\(|\.find_(?:order_)?by_code\()/i.test(c),
      );
      expect(hit.length, "gate rendered in a file that holds the handler's read").toBe(1);
      const text = hit[0] as string;
      const gateAt = text.search(/Forbidden: read Order requires/);
      expect(
        text
          .slice(gateAt)
          .search(/run_?find_?all_?by|\.findByCode(?:Async)?\(|\.find_(?:order_)?by_code\(/i),
        "read after the gate",
      ).toBeGreaterThan(0);
    });

    it(`${platform}: no read policy, no read gate (negative)`, async () => {
      const files = await generateSystemFiles(SRC(platform, { policy: false }));
      const hits = [...files.values()].filter((c) => /Forbidden: read Order requires/.test(c));
      expect(hits).toHaveLength(0);
    });
  }
});

describe("handler read gates — reads through a domain service", () => {
  // The IR tier, because a reading service that calls another reading service
  // has no runtime to boot, and the returned expression is no statement.
  const SERVICES = `
        domainService Codes {
          operation isFree(code: string): bool { return Order.find(ByCode(code)) == null }
        }
        domainService Desk {
          operation mayOpen(code: string): bool { return Codes.isFree(code) }
        }`;
  const gatesOf = (h: { statements: { kind: string }[] } | undefined) =>
    h?.statements.filter((s) => s.kind === "requires").length;

  it("follows a service call in the returned expression, through a second service", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `${SERVICES}
        query MayOpen { code: string }
        queryHandler MayOpen(q: MayOpen): bool { return Desk.mayOpen(q.code) }`,
      }),
    );
    expect(gatesOf(ctx.queryHandlers?.find((q) => q.name === "MayOpen"))).toBe(1);
  });

  it("gates a one-action write whose argument reads through a service", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `aggregate Ticket has crud {
          free: bool
          operation mark(free: bool) { free := free }
        }
        ${SERVICES}
        command MarkTicket { ticketId: Ticket id  code: string }
        commandHandler MarkTicket(cmd: MarkTicket) {
          let t = Ticket.get(cmd.ticketId)
          t.mark(Codes.isFree(cmd.code))
        }`,
      }),
    );
    expect(gatesOf(ctx.commandHandlers?.find((c) => c.name === "MarkTicket"))).toBe(1);
  });

  it("gates a command-triggered workflow create whose precondition calls a service", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `${SERVICES}
        workflow openNote {
          create(code: string) {
            precondition Codes.isFree(code)
            let n = Note.create(text: code)
          }
        }`,
      }),
    );
    const create = ctx.workflows.find((w) => w.name === "openNote")?.creates[0];
    expect(create?.statements[0]).toMatchObject({ kind: "requires", readGateOf: "Order" });
  });
});

describe("handler read gates — a domain service reading an abstract base", () => {
  it("takes each subtype's list gate", async () => {
    const { ctx } = await ctxIR(
      SRC("node", {
        extra: `abstract aggregate Vehicle { plate: string }
        aggregate Car extends Vehicle { doors: int }
        policy { read Car requires currentUser.role == clerk }
        criterion ByPlate(plate: string) of Vehicle = this.plate == plate
        domainService Fleet {
          operation isFree(plate: string): bool { return Vehicle.find(ByPlate(plate)) == null }
        }
        query PlateFree { plate: string }
        queryHandler PlateFree(q: PlateFree): bool { return Fleet.isFree(q.plate) }`,
      }),
    );
    const gates = ctx.queryHandlers
      ?.find((q) => q.name === "PlateFree")
      ?.statements.filter((s) => s.kind === "requires");
    expect(gates).toMatchObject([{ readGateOf: "Car" }]);
  });
});
