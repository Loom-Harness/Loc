// ---------------------------------------------------------------------------
// The transactional outbox has to be TRANSACTIONAL — the write-side atomicity
// gate (docs/channels.md; the outbox design record's rule: "Add an outbox table written in the SAME transaction as the aggregate
// save, so commit atomically records 'this event is owed'").
//
// WHY THIS EXISTS.  Three backends shipped the outbox row in a SECOND
// transaction — node closed `db.transaction` and then dispatched on the pool,
// .NET committed `SaveChangesAsync` and then added + saved again, elixir's
// emitted comment claimed the insert "joins the caller's Repo.transaction"
// while the caller had none.  A crash between the two commits silently loses a
// durable event: exactly the window the outbox exists to close, and invisible
// to every runtime gate because the relay drains fine on the happy path
// (generator-code-review-2026-08-17 finding A3).
//
// These are STRUCTURAL, string-level assertions on the emitted save path —
// the repo's idiom, and the only tier that can see "the insert is inside the
// transaction construct" without staging a mid-save crash.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A durable (`retention: log`) channel + an aggregate whose operation emits
 *  one of its carried events — the minimal shape that puts an outbox INSERT on
 *  the save path.  `__PLATFORM__` is swapped per backend. */
const DURABLE = (platform: string) => `system OS {
  subdomain D {
    context Shop with scaffoldHandlers {
      aggregate Order {
        code: string
        placed: bool
        operation place() {
          placed := true
          emit OrderPlaced { order: id, at: now() }
        }
      }
      repository Orders for Order { }
      event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: log
      }
      workflow Track {
        orderId: Order id
        create(p: OrderPlaced) by p.order { orderId := p.order }
      }
      workflow Replay transactional {
        create(o: Order id) {
          let x = Orders.get(o)
          emit OrderPlaced { order: x.id, at: now() }
        }
      }
    }
  }
  api A with scaffoldApi(of: D)
  storage db { type: postgres }
  resource st { for: Shop, kind: state, use: db }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Shop]
    dataSources: [st]
    serves: A
    port: 4000
  }
}`;

/** The same durable channel, BROKER-bound (`channelSource`) — the wiring that
 *  puts a publish tee in front of the outbox dispatcher, so the tee is where a
 *  dropped `recordDurable` would silently demote the durable path. */
const BROKER = (platform: string) => `system BS {
  subdomain D {
    context Shop with scaffoldHandlers {
      aggregate Order {
        code: string
        placed: bool
        operation place() {
          placed := true
          emit OrderPlaced { order: id, at: now() }
        }
      }
      repository Orders for Order { }
      event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
    }
  }
  api A with scaffoldApi(of: D)
  storage db { type: postgres }
  storage bus { type: rabbitmq }
  resource st { for: Shop, kind: state, use: db }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Shop]
    dataSources: [st]
    channels: [lifecycleBus]
    serves: A
    port: 4000
  }
}`;

async function emit(platform: string): Promise<Map<string, string>> {
  return await generateSystemFiles(DURABLE(platform));
}

async function emitBroker(platform: string): Promise<Map<string, string>> {
  return await generateSystemFiles(BROKER(platform));
}

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  {
    const text = dotnetFile(files, suffix);
    if (text !== undefined) return text;
  }
  throw new Error(`no file ending in ${suffix}; have ${[...files.keys()].join(", ")}`);
};

/** The body of a method, from its signature to the next same-column `}` / `end`. */
const from = (src: string, marker: string): string => {
  const i = src.indexOf(marker);
  expect(i, `marker '${marker}' not found`).toBeGreaterThan(-1);
  return src.slice(i);
};

// ── node / Hono (drizzle) ───────────────────────────────────────────────────

describe("outbox write atomicity — node/Hono (drizzle)", () => {
  it("the save transaction itself records the durable events, on its own `tx` handle", async () => {
    const files = await emit("node");
    const repo = fileEndingWith(files, "shop/order.repository.ts");
    const save = from(repo, "async save(aggregate: Order");

    const txOpen = save.indexOf("await this.db.transaction(async (tx) => {");
    const record = save.indexOf("this.events.recordDurable?.(pendingEvents, tx)");
    const txClose = save.indexOf("    });");
    expect(txOpen, "save opens a drizzle transaction").toBeGreaterThan(-1);
    // THE PROPERTY: the outbox capture sits strictly BETWEEN the transaction
    // callback's open and its close — i.e. inside it, holding the `tx` handle.
    expect(record, "durable capture is emitted").toBeGreaterThan(txOpen);
    expect(record, "durable capture is INSIDE the transaction callback").toBeLessThan(txClose);

    // ...and the post-commit fan-out only sees what the capture handed back,
    // so a durable event is not ALSO dispatched inline.
    expect(save).toContain("for (const event of dispatchAfterCommit) {");
    expect(save).not.toContain("for (const event of aggregate.pullEvents()) {");
  });

  it("the outbox dispatcher writes the row on the transaction handle it is given", async () => {
    const files = await emit("node");
    const wf = fileEndingWith(files, "host/workflows.ts");
    const record = from(wf, "async recordDurable(");
    expect(record).toContain("const txDb = tx as NodePgDatabase<typeof schema>;");
    expect(record).toContain("await txDb.insert(schema.outbox).values(");
    // The inline `dispatch` arm (relay re-entry, timer emits — no enclosing
    // write tx) stays on the pool handle; that is the fallback, not the save path.
    expect(wf).toContain("if (rows.length > 0) await db.insert(schema.outbox).values(rows);");
  });

  it("a transactional workflow records its durable emits inside its own transaction", async () => {
    // Structural: only a crash between commit and a later insert tells the two
    // placements apart, which no booted tier stages.
    const files = await emit("node");
    const wf = fileEndingWith(files, "host/workflows.ts");
    const route = from(wf, '"/replay"');
    const txOpen = route.indexOf("await db.transaction(async (tx) => {");
    const record = route.indexOf("await events.recordDurable?.(workflowEvents, tx)");
    const txClose = route.indexOf("});", record);
    const dispatch = route.indexOf("for (const ev of workflowEvents) await events.dispatch(ev);");
    expect(txOpen, "the workflow runs in a transaction").toBeGreaterThan(-1);
    expect(record, "durable capture is INSIDE the transaction callback").toBeGreaterThan(txOpen);
    expect(record).toBeLessThan(txClose);
    expect(dispatch, "the rest dispatch after the commit").toBeGreaterThan(txClose);
  });

  it("a reactor records its durable emits inside its consumer-claim transaction", async () => {
    // Structural: only a crash between the reactor's commit and a later insert
    // tells the two placements apart, which no booted tier stages.
    const src = DURABLE("node")
      .replace(
        "create(p: OrderPlaced) by p.order { orderId := p.order }",
        "create(p: OrderPlaced) by p.order { orderId := p.order\n emit Tracked { order: p.order } }",
      )
      .replace(
        "event OrderPlaced {",
        "event Tracked { order: Order id }\n      event OrderPlaced {",
      )
      .replace("carries: OrderPlaced", "carries: [OrderPlaced, Tracked]");
    const files = await generateSystemFiles(src);
    const wf = fileEndingWith(files, "host/workflows.ts");
    const apply = from(wf, "async function trackStartOrderPlacedApply(");
    const record = apply.indexOf("await events.recordDurable?.(workflowEvents, db)");
    const dispatch = apply.indexOf("for (const ev of workflowEvents) await events.dispatch(ev);");
    expect(record, "the reactor captures durable emits on its transaction handle").toBeGreaterThan(
      -1,
    );
    expect(dispatch, "the rest dispatch after the capture").toBeGreaterThan(record);
  });

  it("the channel publish tee forwards the capture instead of swallowing it", async () => {
    // Without the forward, a channels-wired deployable's repository sees a
    // dispatcher with no `recordDurable` and silently falls back to the
    // second-transaction path.
    const files = await emitBroker("node");
    const ch = fileEndingWith(files, "host/channels.ts");
    expect(ch).toContain("recordDurable: inner.recordDurable?.bind(inner),");
  });
});

// ── event-sourced append ────────────────────────────────────────────────────

/** An event-sourced aggregate whose events a durable channel carries — the
 *  append and the outbox rows must commit together. */
const ES_DURABLE = (platform: string) => `system ES {
  subdomain D {
    context Accounts with scaffoldHandlers {
      event Opened { account: Account id, owner: string }
      aggregate Account persistedAs: eventLog {
        owner: string
        create open(owner: string) { emit Opened { account: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
      repository Accounts for Account
      channel AccountLifecycle {
        carries: Opened
        delivery: queue
        retention: work
      }
    }
  }
  api A with scaffoldApi(of: D)
  storage db { type: postgres }
  resource log { for: Accounts, kind: eventLog, use: db }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Accounts]
    dataSources: [log]
    serves: A
    port: 4000
  }
}`;

describe("outbox write atomicity — event-sourced append", () => {
  // Structural: only a crash between the append and a later outbox insert
  // tells the two placements apart, which no booted tier stages.
  it("node appends and records the durable events in one transaction", async () => {
    const files = await generateSystemFiles(ES_DURABLE("node"));
    const repo = fileEndingWith(files, "accounts/account.repository.ts");
    const save = from(repo, "async save(aggregate: Account");
    const txOpen = save.indexOf("await this.db.transaction(async (tx) => {");
    const insert = save.indexOf("await tx.insert(schema.");
    const record = save.indexOf("this.events.recordDurable?.(pending, tx)");
    const dispatch = save.indexOf("for (const event of dispatchAfterCommit) {");
    expect(txOpen, "the append opens a transaction").toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(txOpen);
    expect(record, "the capture is inside it").toBeGreaterThan(insert);
    expect(dispatch, "only the rest dispatch after it").toBeGreaterThan(record);
  });

  it("node (MikroORM) appends and records the durable events in one transaction", async () => {
    const files = await generateSystemFiles(ES_DURABLE("node { persistence: mikroorm }"));
    const repo = fileEndingWith(files, "accounts/account.repository.ts");
    const save = from(repo, "async save(aggregate: Account");
    const txOpen = save.indexOf("await em.transactional(async (tx) => {");
    const record = save.indexOf("this.events.recordDurable?.(pending, tx)");
    const dispatch = save.indexOf("for (const event of dispatchAfterCommit) {");
    expect(txOpen, "the append opens a transaction").toBeGreaterThan(-1);
    expect(record, "the capture is inside it").toBeGreaterThan(txOpen);
    expect(dispatch, "only the rest dispatch after it").toBeGreaterThan(record);
  });
});
