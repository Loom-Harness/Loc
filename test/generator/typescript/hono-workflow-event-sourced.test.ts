// Event-sourced workflows on Hono (workflow-and-applier.md A2-S5b).  An
// `eventSourced` workflow persists to the single per-context `<ctx>_events`
// stream (its `stream_type` slice), folded through its `apply(...)` blocks —
// the saga analogue of a `persistedAs: eventLog` aggregate — instead of a
// mutable correlation-state row.  Asserts the shared stream table, the fold
// helpers, and the fold-load / append-own-events dispatch seam.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { workflowText } from "../../_helpers/node-layout.js";
import { uncheckedInt } from "../../_helpers/unchecked-int.js";

const SRC = `system S { subdomain O { context O has handlers {
  aggregate Order is optimisticallyConcurrent { status: string  operation place() { status := "P"  emit OrderPlaced { order: id } } }
  event OrderPlaced { order: Order id }
  event PaymentReceived { order: Order id, amount: int }
  channel L { carries: [OrderPlaced, PaymentReceived]  delivery: broadcast  retention: ephemeral }
  workflow Tally persistedAs: eventLog {
    orderId: Order id
    total: int = 0
    create(p: OrderPlaced) by p.order { emit PaymentReceived { order: p.order, amount: 0 } }
    on(pr: PaymentReceived) by pr.order { emit PaymentReceived { order: pr.order, amount: total } }
    apply(pr: PaymentReceived) { total := total + pr.amount }
  }
} } api A has routes(of: O) storage pg { type: postgres }
  resource oState { for: O, kind: state, use: pg }
  deployable api { platform: node contexts: [O] serves: A resources: [oState] port: 8080 } }`;

async function gen(): Promise<Map<string, string>> {
  return await generateSystemFiles(SRC);
}

const file = (files: Map<string, string>, suffix: string): string =>
  [...files.entries()].find(([k]) => k.endsWith(suffix))?.[1] ?? "";

describe("hono event-sourced workflows", () => {
  it("persists to the single per-context <ctx>_events stream, not a state table", async () => {
    const schema = file(await gen(), "/o/schema.ts");
    // The ES workflow's stream lives in the shared per-context event log,
    // discriminated by stream_type — not a per-workflow `tally_events` table.
    // Schema-qualified — the deployable binds a `dataSource` for context `O`
    // (which every accepted model must), so its tables live in the `o` schema.
    expect(schema).toContain('export const oSchema = pgSchema("o");');
    expect(schema).toContain('oSchema.table("o_events"');
    expect(schema).toContain('streamType: text("stream_type").notNull(),');
    expect(schema).toContain("streamId: text(");
    expect(schema).toContain("version: integer(");
    expect(/\.table\("tally_events"/.test(schema)).toBe(false);
    // No mutable correlation-state table for the event-sourced workflow.
    expect(/\.table\("tally",/.test(schema)).toBe(false);
  });

  it("emits the fold helpers (state type, fold, apply, load, append) in the instances' store", async () => {
    const store = file(await gen(), "host/workflows.store.ts");
    expect(store).toContain("type TallyState = {");
    expect(store).toContain(
      "function applyTally(state: TallyState, ev: Events.DomainEvent): void {",
    );
    // The applier folds against the plain `state` record (not `this._field`).
    expect(uncheckedInt(store)).toContain("state.total = state.total + pr.amount;");
    expect(store).toContain(
      "function foldTally(key: string, events: Events.DomainEvent[]): TallyState {",
    );
    expect(store).toContain("const state: TallyState = { orderId: key as Ids.OrderId, total: 0 };");
    expect(store).toContain("async function loadTallyEvents(");
    expect(store).toContain("async function appendTallyEvents(");
    expect(store).toContain(
      'const Tally_FOLDED_EVENTS: ReadonlySet<string> = new Set(["PaymentReceived"]);',
    );
    // Reused stream (de)serialisers from the aggregate event store.
    expect(store).toContain("function eventToData(ev: Events.DomainEvent)");
    expect(store).toContain("function rowToEvent(row: { type: string; data: unknown })");
  });

  it("the create starter folds the stream, emits, and appends its own events", async () => {
    const wf = workflowText(await gen());
    expect(wf).toContain("export async function tallyStartOrderPlaced(");
    expect(wf).toContain("const key = p.order;");
    expect(wf).toContain("const run = openTallyRun(work);");
    expect(wf).toContain("const stored = await run.load(key as string);");
    expect(wf).toContain("const state = stored.state;");
    expect(wf).toContain(
      'workflowEvents.push({ type: "PaymentReceived", order: p.order, amount: 0 });',
    );
    expect(wf).toContain("await run.append(key as string, workflowEvents);");
    // The store appends only what the workflow folds.
    expect(file(await gen(), "host/workflows.store.ts")).toContain(
      "await appendTallyEvents(conn, key, events.filter((e) => Tally_FOLDED_EVENTS.has(e.type)));",
    );
    expect(wf).toContain("await work.raise(raisedBy(work.caller, workflowEvents));");
  });

  it("the on-reactor drops + logs when the saga stream is empty", async () => {
    const wf = workflowText(await gen());
    expect(wf).toContain("export async function tallyOnPaymentReceived(");
    expect(wf).toContain("if (!stored.started) {");
    expect(wf).toContain('event: "event_unrouted"');
    // The reactor reads folded state.
    expect(wf).toContain("amount: state.total");
  });

  it("wires both handlers into the in-process dispatcher", async () => {
    const wf = workflowText(await gen());
    expect(wf).toContain("export function createInProcessDispatcher(");
    expect(wf).toContain("(work) => tallyStartOrderPlaced(work, event)));");
    expect(wf).toContain("(work) => tallyOnPaymentReceived(work, event)));");
  });

  it("types a `string[]` state field as `string[]` so the applier's `+=` compiles", async () => {
    const src = SRC.replace("total: int = 0\n", "total: int = 0\n    tags: string[]\n").replace(
      "apply(pr: PaymentReceived) { total := total + pr.amount }",
      'apply(pr: PaymentReceived) { total := total + pr.amount\n tags += "x" }',
    );
    const store = file(await generateSystemFiles(src), "host/workflows.store.ts");
    expect(store).toContain("  tags: string[];");
    expect(store).not.toContain("  tags: string;");
    expect(store).toContain('state.tags.push("x");');
  });
});
