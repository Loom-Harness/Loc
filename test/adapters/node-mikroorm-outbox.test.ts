// node MikroORM adapter — transactional outbox + relay parity (M-T6.23 slice 1).
//
// A durable channel (`retention: log | work`) with a local reactor makes the
// delivery contract at-least-once: the app's dispatcher records the event in
// `_outbox` instead of fanning it out inline, and a boot-started relay
// drains undispatched rows through the in-process dispatcher, threading the row
// id onto the event as its event id, so each handler's consumer-inbox claim
// no-ops on redelivery (D-CONSUMER-INBOX).
//
// The MikroORM adapter emitted NONE of that — no outbox table, no dispatcher
// wrap, no relay — so the same model silently degraded to the at-most-once
// in-process path.  That was a `loom.mikroorm-unsupported` error (the honest
// interim); this suite is the emitter that replaced it.  Runtime proof:
// `test/behavioral/run-mikroorm.mjs outbox`; compile proof: `tsc --noEmit` on
// the generated tree (LOOM_TS_BUILD).

import { NodeFileSystem } from "langium/node";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { workflowText } from "../_helpers/node-layout.js";
import { parseHelper } from "../_helpers/versioned.js";

async function emit(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

/** A durable (`delivery: queue` / `retention: log`) channel WITH a local reactor
 *  — the shape that turns the outbox tier on. */
const sys = (persistence: string) => `
system M {
  api A has routes(of: O)
  subdomain O {
    context O has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { orderRef: id, at: now() }
        }
      }
      event OrderPlaced { orderRef: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: log }
      workflow OrderFulfillment {
        orderId: Order id
        attempts: int
        create(p: OrderPlaced) by p.orderRef {
          orderId := p.orderRef
        }
      }
    }
  }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable api { platform: node { persistence: ${persistence} }  contexts: [O]  dataSources: [s]  serves: A  port: 8080 }
}`;

describe("MikroORM transactional outbox", () => {
  it("emits the _outbox Row EntitySchema and registers it for schema.update()", async () => {
    const entities = (await emit(sys("mikroorm"))).get("api/host/entities.ts")!;
    expect(entities).toContain("export class LoomOutboxRow {");
    expect(entities).toContain("new EntitySchema<LoomOutboxRow>({");
    expect(entities).toContain('tableName: "__outbox",');
    expect(entities).toContain('schema: "api",');
    expect(entities).toContain('id: { type: "string", primary: true },');
    expect(entities).toContain('occurredAt: { type: "Date", columnType: "timestamptz" },');
    expect(entities).toContain('payload: { type: "json", columnType: "jsonb" },');
    // NULL dispatchedAt is the undispatched marker the drain filters on.
    expect(entities).toContain(
      'dispatchedAt: { type: "Date", columnType: "timestamptz", nullable: true },',
    );
    expect(entities).toContain('attempts: { type: "number" },');
    expect(entities).toMatch(/export const entities = \[[^\]]*LoomOutboxRowSchema[^\]]*\];/);
  });

  it("maps the consumer inbox and claims in a transaction; the saga Row carries no marker", async () => {
    // MikroORM owns its schema through `schema.update()`, so the inbox table
    // must be an entity; the saga row holds only the declared state.
    const entities = (await emit(sys("mikroorm"))).get("api/host/entities.ts")!;
    expect(entities).toContain("export class OrderFulfillmentRow {");
    expect(entities).not.toContain("lastEventId");
    const wf = workflowText(await emit(sys("mikroorm")));
    expect(wf).toContain("const state: OrderFulfillmentState = { orderId: key, attempts: 0 };");
    expect(wf).not.toContain("lastEventId");
  });

  it("keeps drizzle out of the outbox and its store", async () => {
    // Import hygiene: what the store does runs in `test/behavioral/workflow-stores.mjs`.
    const files = await emit(sys("mikroorm"));
    for (const file of ["host/outbox.ts", "platform/outbox.store.ts", "host/workflows.ts"])
      expect(files.get(`api/${file}`)!, file).not.toContain('from "drizzle-orm');
  });

  it("steps around an event no queue takes, and tries it again later", async () => {
    const wf = (await emit(sys("mikroorm"))).get("api/host/workflows.ts")!;
    const from = wf.indexOf("export function startOutboxRelay(");
    const code = ts.transpileModule(
      wf.slice(from, wf.indexOf("\n}\n", from) + 3).replace("export ", ""),
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    type Row = { id: string; type: string; dispatchedAt: Date | null; attempts: number };
    const row = (id: string, type: string): Row => ({ id, type, dispatchedAt: null, attempts: 0 });
    const rows = [row("s1", "Stuck"), row("s2", "Stuck"), row("o1", "Other"), row("o2", "Other")];
    const em = {
      fork: () => em,
      transactional: (body: (tx: unknown) => Promise<void>) => body(em),
      find: async (_: unknown, where: { type: { $nin: string[] } }, { limit }: { limit: number }) =>
        rows.filter((r) => !r.dispatchedAt && !where.type.$nin.includes(r.type)).slice(0, limit),
      nativeUpdate: async (_: unknown, { id }: { id: string }, set: Partial<Row>) =>
        Object.assign(rows.find((r) => r.id === id)!, set),
    };
    let queue = false;
    const asked: string[] = [];
    const inner = {
      dispatch: async ({ type, __eventId }: { type: string; __eventId: string }) => {
        asked.push(__eventId);
        if (type === "Stuck" && !queue)
          throw Object.assign(new Error("no queue is bound"), { name: "UnroutedEventError" });
      },
    };
    let drain!: () => Promise<boolean>;
    const names = {
      outboxRetentionDays: () => 30,
      reviveRelayed: () => ({}),
      runAsEventOrigin: (_: unknown, body: () => unknown) => body(),
      settling: (_: unknown, body: () => unknown) => body(),
      LoomOutboxRow: {},
      LockMode: {},
      baseLogger: { warn() {}, info() {} },
      startRelayLoop: (pass: () => Promise<boolean>) => {
        drain = pass;
        return () => {};
      },
    };
    vi.useFakeTimers();
    try {
      const typed = {
        dispatch: (e: { type?: string; __eventId: string }) =>
          inner.dispatch({ ...e, type: rows.find((r) => r.id === e.__eventId)!.type }),
      };
      new Function(...Object.keys(names), `${code}\nreturn startOutboxRelay;`)(
        ...Object.values(names),
      )(em, typed, { batchSize: 2 });
      // The batch of two holds only events that wait: the pass still reaches the others.
      expect(await drain()).toBe(true);
      expect(asked).toEqual(["s1", "o1", "o2"]);
      expect(rows.map((r) => [r.dispatchedAt !== null, r.attempts])).toEqual([
        [false, 0],
        [false, 0],
        [true, 0],
        [true, 0],
      ]);
      await drain();
      expect(asked).toHaveLength(3);
      queue = true;
      vi.advanceTimersByTime(5000);
      await drain();
      expect(asked.slice(3)).toEqual(["s1", "s2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("wraps createApp's dispatcher and starts the relay at boot", async () => {
    const files = await emit(sys("mikroorm"));
    const app = files.get("api/host/app.ts")!;
    expect(app).toContain(
      'import {\n  createInProcessDispatcher,\n  workflowsRoutes,\n} from "./workflows";',
    );
    expect(app).toContain(
      "createOutboxDispatcher(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(self) }))",
    );
    const index = files.get("api/host/index.ts")!;
    const boot = files.get("api/host/boot.ts")!;
    expect(boot).toContain(
      'import {\n  createOutboxDispatcher,\n  startOutboxRelay,\n} from "./outbox";',
    );
    expect(boot).toContain("const app = createApp(db, createOutboxDispatcher(requestEvents));");
    expect(boot).toContain("const stopOutboxRelay = startOutboxRelay(db, inProcessEvents);");
    expect(boot).toContain("stopOutboxRelay();");
    // …still on the mikro connection, not a pg pool.
    expect(index).toContain("const db = orm.em;");
    expect(index).not.toContain('import * as schema from "./schema";');
  });

  it("keeps MikroORM out of the drizzle adapter's outbox", async () => {
    const files = await emit(sys("drizzle"));
    for (const file of ["host/outbox.ts", "platform/outbox.store.ts", "host/workflows.ts"]) {
      expect(files.get(`api/${file}`)!, file).not.toContain("EntityManager");
      expect(files.get(`api/${file}`)!, file).not.toContain("LoomOutboxRow");
    }
  });

  it("no longer refuses to generate (the honest gate it replaced)", async () => {
    // `validateMikroOrmSupport`'s durable-channel clause is deleted, so this
    // model — which used to be a hard `loom.mikroorm-unsupported` error — now
    // emits.  `emit()` already asserts zero IR errors; assert the code is gone
    // from the diagnostics entirely so a re-added gate fails here.
    const services = createDddServices(NodeFileSystem);
    const doc = await parseHelper(services.Ddd)(sys("mikroorm"), { validation: true });
    const codes = validateLoomModel(
      enrichLoomModel(lowerModel(doc.parseResult.value as Model)),
    ).map((d) => d.code);
    expect(codes).not.toContain("loom.mikroorm-unsupported");
  });
});
