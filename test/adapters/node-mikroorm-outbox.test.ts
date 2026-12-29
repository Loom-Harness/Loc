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

  it("captures durable events on the EntityManager, not drizzle", async () => {
    const wf = workflowText(await emit(sys("mikroorm")));
    expect(wf).toMatch(
      /import \{\s*type EntityManager,\s*LockMode,?\s*\} from "@mikro-orm\/postgresql";/,
    );
    expect(wf).toContain('import { randomUUID } from "node:crypto";');
    expect(wf).toMatch(/import \{[^}]*LoomOutboxRow[^}]*\} from "\.\/entities";/);
    expect(wf).not.toContain('from "drizzle-orm"');
    expect(wf).toContain(
      'export const DURABLE_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced"]);',
    );
    expect(wf).toContain("export function createOutboxDispatcher(\n  db: EntityManager,");
    // The capture forks KEEPING the ambient transaction context, so the row
    // commits with the aggregate save when the route opened one.
    expect(wf).toContain("await db.fork({ keepTransactionContext: true }).insert(LoomOutboxRow, {");
    expect(wf).toContain("id: randomUUID(),");
    expect(wf).toContain("dispatchedAt: null,");
    expect(wf).toContain("attempts: 0,");
    expect(wf).toContain("return; // the relay delivers");
  });

  it("drains undispatched rows oldest-first and threads the row id onto redelivery", async () => {
    const wf = workflowText(await emit(sys("mikroorm")));
    expect(wf).toContain("export function startOutboxRelay(\n  db: EntityManager,");
    // A FRESH fork per drain — the relay outlives every request.
    expect(wf).toContain("const em = db.fork();");
    expect(wf).toContain("{ dispatchedAt: null, deadAt: null, type:");
    expect(wf).toContain(
      '{ orderBy: { occurredAt: "asc" }, limit: batchSize, lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE },',
    );
    expect(wf).toContain("__eventId: row.id");
    expect(wf).toContain(
      "await tx.nativeUpdate(LoomOutboxRow, { id: row.id }, { dispatchedAt: new Date() });",
    );
    // Failure path: bump the attempt counter, dead-letter once at the ceiling.
    expect(wf).toContain(
      "await tx.nativeUpdate(LoomOutboxRow, { id: row.id }, { attempts, deadAt: dead ? new Date() : null, lastError: error });",
    );
    expect(wf).toContain('event: "event_dead_lettered"');
    // A poll failure is logged and retried next tick, never an unhandled
    // rejection from the interval callback.
    expect(wf).toMatch(
      /\n {4}\} catch \(err\) \{\n {6}baseLogger\.warn\(\{ event: "outbox_relay_error"[^\n]*\n {6}return false;\n {4}\} finally \{\n {6}draining = false;/,
    );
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
    const settled: string[] = [];
    const em = {
      fork: () => em,
      getConnection: () => ({ execute: async (sql: string) => settled.push(sql) }),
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
      RENAME_STORED: "rename",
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
      expect(settled).toEqual(["rename"]);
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
      'import {\n  createInProcessDispatcher,\n  createOutboxDispatcher,\n  workflowsRoutes,\n} from "./workflows";',
    );
    expect(app).toContain(
      "createOutboxDispatcher(db, createInProcessDispatcher(db, { isolateReactorFailures: true, raise: (self) => createOutboxDispatcher(db, self) }))",
    );
    const index = files.get("api/host/index.ts")!;
    const boot = files.get("api/host/boot.ts")!;
    expect(boot).toContain(
      'import {\n  createInProcessDispatcher,\n  createOutboxDispatcher,\n  startOutboxRelay,\n} from "./workflows";',
    );
    expect(boot).toContain("const app = createApp(db, createOutboxDispatcher(db, requestEvents));");
    expect(boot).toContain("const stopOutboxRelay = startOutboxRelay(db, inProcessEvents);");
    expect(boot).toContain("stopOutboxRelay();");
    // …still on the mikro connection, not a pg pool.
    expect(index).toContain("const db = orm.em;");
    expect(index).not.toContain('import * as schema from "./schema";');
  });

  it("leaves the drizzle adapter's outbox byte-identical", async () => {
    const files = await emit(sys("drizzle"));
    const wf = workflowText(files);
    expect(wf).toContain("db: NodePgDatabase<typeof schema>,");
    expect(wf).toContain("if (rows.length > 0) await db.insert(schema.outbox).values(rows);");
    expect(wf).not.toContain("EntityManager");
    expect(wf).not.toContain("LoomOutboxRow");
    // The nullable marker column is optional in drizzle's $inferInsert, so the
    // allocate literal omits it (the mikro Row class cannot).
    expect(wf).toContain("const state: OrderFulfillmentState = { orderId: key, attempts: 0 };");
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
