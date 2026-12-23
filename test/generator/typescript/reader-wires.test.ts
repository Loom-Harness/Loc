// The serializers of what a reader hands out besides an aggregate: a workflow's
// instance row, an audit trail's entry, a stored event.  Run: each rendered
// module is compiled under strict `tsc` beside the files the generator emits,
// then imported and called.  Only the stored event's module is emitted
// (`event-stream` in the corpus); no fixture reaches the other two.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finalizeTsModule } from "../../../src/generator/_imports/ts.js";
import { renderHistoryWire } from "../../../src/generator/typescript/emit/audit-history.js";
import { renderEventStreamWire } from "../../../src/generator/typescript/event-stream-read.js";
import { renderInstanceWire } from "../../../src/generator/typescript/instance-wire.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { allContexts, type EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { type TsProject, tsProject } from "../../_helpers/ts-project.js";

const STATE = `
        orderRef: Order id
        total: money
        paid: money?
        rate: decimal
        tip: decimal?
        phase: Phase
        at: datetime
        seenAt: datetime?
        to: Address
        via: Address?
        count: int
        open: bool
        note: string?
        peers: Order id[]`;

const SOURCE = `
system Readers {
  roles { hr clerk }
  user { id: string  role: string }
  subdomain Sales {
    context Sales has handlers {
      enum Phase { Open Closed }
      valueObject Geo { lat: decimal  label: string? }
      valueObject Address { street: string  since: datetime  geo: Geo?  fee: money }
      aggregate Order {
        code: string
        salary: money mask unless currentUser.role == hr
        create(code: string, salary: money) audited { code := code  salary := salary }
        operation place() { emit Placed { orderRef: id } }
      }
      event Placed { orderRef: Order id }
      event Opened { account: Account id, at: datetime, owner: string }
      event Pinned { account: Account id, pin: string mask unless currentUser.role == hr }
      aggregate Account persistedAs: eventLog {
        owner: string
        create open(owner: string) { emit Opened { account: id, at: now(), owner: owner } }
        operation pin(pin: string) { emit Pinned { account: id, pin: pin } }
        apply(e: Opened) { owner := e.owner }
        apply(e: Pinned) { owner := owner }
      }
      workflow Track {${STATE}
        create(e: Placed) by e.orderRef { count := 1 }
      }
      workflow Ledger persistedAs: eventLog {${STATE}
        create(e: Placed) by e.orderRef { emit Placed { orderRef: e.orderRef } }
        apply(e: Placed) { count := count + 1 }
      }
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  resource ev { for: Sales, kind: eventLog, use: pg }
  deployable d {
    platform: node  contexts: [Sales]  dataSources: [st, ev]  serves: A  port: 4000  auth: required
  }
}`;

let project: TsProject;
let ctx: EnrichedBoundedContextIR;

/** One context, so a barrel (`~@ids`) is that context's own file. */
const finalize = (text: string, file: string): string =>
  finalizeTsModule(text, { path: file, resolve: (m) => m.replace(/^~@/, "~/sales/") });
const workflow = (name: string) => ctx.workflows.find((w) => w.name === name)!;
const aggregate = (name: string) => ctx.aggregates.find((a) => a.name === name)!;

const at = new Date("2026-01-01T10:00:00.000Z");
const AT = "2026-01-01T10:00:00Z";

beforeAll(async () => {
  const { model, errors } = await parseString(SOURCE);
  expect(errors).toEqual([]);
  ctx = allContexts(enrichLoomModel(lowerModel(model))).find(
    (c) => c.name === "Sales",
  ) as EnrichedBoundedContextIR;
  project = tsProject("reader-wires");
  for (const [rel, text] of await generateSystemFiles(SOURCE)) {
    if (
      /^d\/(sales\/(value-objects|ids|events)|kernel\/.*|host\/events|platform\/audit\/history|platform\/auth\/user-types)\.ts$/.test(
        rel,
      )
    )
      project.write(rel.slice(2), text);
  }
  const emit = (file: string, text: string) => project.write(file, finalize(text, file));
  emit("host/track.wire.ts", renderInstanceWire(workflow("Track"), ctx)!);
  emit("host/ledger.wire.ts", renderInstanceWire(workflow("Ledger"), ctx)!);
  emit("sales/order.history.wire.ts", renderHistoryWire(ctx.payloads, aggregate("Order")));
  emit(
    "sales/account.events.wire.ts",
    renderEventStreamWire(
      "Account",
      ctx.events.filter((e) => e.name === "Opened" || e.name === "Pinned"),
      ctx,
    ),
  );
  project.write("probe.ts", PROBE);
}, 60_000);

afterAll(() => project?.remove());

/** Each serializer's result, answered as a route answers it; and each reader's
 *  own value, which must not be. */
const PROBE = `
import type { Context } from "hono";
import { answer, wireList, wirePage } from "./platform/wire";
import { trackInstanceWire } from "./host/track.wire";
import { ledgerInstanceWire } from "./host/ledger.wire";
import { orderHistoryWire } from "./sales/order.history.wire";
import { accountEventWire } from "./sales/account.events.wire";
type Args<F extends (...a: never[]) => unknown> = Parameters<F>;
type Address = { street: string; since: string; geo: { lat: number; label: string | null } | null; fee: string };
type Instance = {
  orderRef: string; total: string; paid: string | null; rate: number; tip: number | null; phase: string;
  at: string; seenAt: string | null; to: Address; via: Address | null; count: number; open: boolean;
  note: string | null; peers: readonly string[];
};
/** Both kinds of instance have the declared response's type. */
export const shapes: [(r: never) => Instance, (r: never) => Instance] = [trackInstanceWire, ledgerInstanceWire];
export const track = (c: Context, r: Args<typeof trackInstanceWire>[0]) => answer(c, trackInstanceWire(r), 200);
export const ledgers = (c: Context, r: Args<typeof ledgerInstanceWire>[0][]) => answer(c, wireList(r.map(ledgerInstanceWire)), 200);
export const history = (c: Context, r: Args<typeof orderHistoryWire>[0], u: Args<typeof orderHistoryWire>[1]) => answer(c, wireList([r].map((x) => orderHistoryWire(x, u))), 200);
export const events = (c: Context, items: Args<typeof accountEventWire>[0][], at: Date, u: Args<typeof accountEventWire>[3]) =>
  answer(c, wirePage({ items, page: 1, total: items.length }, (e) => accountEventWire(e, at, 1, u)), 200);
export const rejected = (c: Context, r: Args<typeof trackInstanceWire>[0], h: Args<typeof orderHistoryWire>[0]) => [
  // @ts-expect-error a stored row
  answer(c, r, 200),
  // @ts-expect-error a trail's row
  answer(c, h, 200),
];
`;

const sent = async (name: string, ...args: unknown[]): Promise<unknown> => {
  const { Hono } = await import("hono");
  const probe = await project.load("probe.ts");
  const app = new Hono();
  app.onError((err) => {
    throw err;
  });
  app.get("/", (c) => probe[name](c, ...args));
  return (await app.request("/")).json();
};

const WIRE = {
  orderRef: "o1",
  total: "12.5000",
  paid: null,
  rate: 1.25,
  tip: null,
  phase: "Open",
  at: AT,
  seenAt: null,
  to: { street: "Main", since: AT, geo: { lat: 2.5, label: null }, fee: "1.0000" },
  via: null,
  count: 2,
  open: true,
  note: null,
  peers: ["o2"],
};
/** As the drivers read it: numerics as text, a value object as its columns. */
const ROW = {
  orderRef: "o1",
  total: "12.5000",
  paid: null,
  rate: "1.25",
  tip: null,
  phase: "Open",
  at,
  seenAt: null,
  to_street: "Main",
  to_since: at,
  to_geo_lat: "2.5",
  to_geo_label: null,
  to_fee: "1.0000",
  via_street: null,
  via_since: null,
  via_geo_lat: null,
  via_geo_label: null,
  via_fee: null,
  count: 2,
  open: true,
  note: null,
  peers: ["o2"],
};

describe("reader serializers", () => {
  it("compile under strict tsc, and only their results pass the door", () => {
    expect(project.tsc("probe.ts")).toBe("");
  });

  it("a stored instance answers its declared shape and no column beside it", async () => {
    expect(await sent("track", { ...ROW, rowVersion: 7 })).toEqual(WIRE);
    const via = {
      via_street: "Side",
      via_since: at,
      via_geo_lat: null,
      via_geo_label: null,
      via_fee: "0.0000",
    };
    expect(
      await sent("track", { ...ROW, ...via, paid: "0.0000", tip: "0", seenAt: at, note: "" }),
    ).toEqual({
      ...WIRE,
      paid: "0.0000",
      tip: 0,
      seenAt: AT,
      note: "",
      via: { street: "Side", since: AT, geo: null, fee: "0.0000" },
    });
  });

  it("a folded instance answers the same shape from its domain values", async () => {
    const { Address, Geo, Phase } = await project.load("sales/value-objects.ts");
    const { Decimal } = await import("decimal.js");
    const state = {
      orderRef: "o1",
      total: new Decimal("12.5"),
      rate: 1.25,
      phase: Phase.Open,
      at,
      to: new Address("Main", at, new Geo(2.5, null), new Decimal(1)),
      count: 2,
      open: true,
      peers: ["o2"],
    };
    expect(await sent("ledgers", [state])).toEqual([WIRE]);
  });

  it("a trail's entry drops a masked change for a caller who may not see it", async () => {
    const row = {
      auditId: "a1",
      at,
      action: "create",
      operationId: "createOrder",
      actor: null,
      correlationId: null,
      before: null,
      after: { code: "c", salary: "9.0000" },
    };
    const entry = { ...row, at: AT, before: undefined, after: undefined };
    const code = { field: "code", before: null, after: "c" };
    const answered = async (user: unknown) => sent("history", row, user);
    const hidden = [{ ...JSON.parse(JSON.stringify(entry)), changes: [code] }];
    expect(await answered(null)).toEqual(hidden);
    expect(await answered({ id: "u", role: "clerk" })).toEqual(hidden);
    expect(await answered({ id: "u", role: "hr" })).toEqual([
      { ...hidden[0], changes: [code, { field: "salary", before: null, after: "9.0000" }] },
    ]);
  });

  it("a stored event answers its own members, a masked one as null", async () => {
    const stored = [
      { type: "Opened", account: "x", at, owner: "Ada" },
      { type: "Pinned", account: "x", pin: "1234" },
    ];
    const opened = {
      type: "Opened",
      account: "x",
      at: AT,
      owner: "Ada",
      occurredAt: AT,
      version: 1,
    };
    const pinned = { type: "Pinned", account: "x", pin: null, occurredAt: AT, version: 1 };
    const page = { page: 1, total: 2 };
    expect(await sent("events", stored, at, null)).toEqual({ items: [opened, pinned], ...page });
    expect(await sent("events", stored, at, { id: "u", role: "hr" })).toEqual({
      items: [opened, { ...pinned, pin: "1234" }],
      ...page,
    });
  });
});
