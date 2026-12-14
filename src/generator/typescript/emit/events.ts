import type { BoundedContextIR, EventIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { barrel } from "../layout.js";
import { renderTsType } from "../render-expr.js";
import { T } from "../ts-symbols.js";

// ---------------------------------------------------------------------------
// `events.ts` — one interface per event (with a tagged `type` literal),
// plus a `DomainEvent` discriminated union and a no-op dispatcher.
// ---------------------------------------------------------------------------

/** A context's (or the kernel's) event interfaces and the union `DomainEvent`
 *  of them.  The dispatcher boundary is the kernel's (`renderEventsKernel`). */
export function renderEvents(ctx: BoundedContextIR, opts: { union?: boolean } = {}): string {
  const voImports = new Set<string>();
  const enumImports = new Set<string>();
  let usesDecimal = false;
  const visit = (t: TypeIR): void => {
    if (t.kind === "valueobject") voImports.add(t.name);
    if (t.kind === "enum") enumImports.add(t.name);
    // The `money` primitive renders as decimal.js `Decimal` — needs an import.
    if (t.kind === "primitive" && t.name === "money") usesDecimal = true;
    if (t.kind === "array") visit(t.element);
    if (t.kind === "optional") visit(t.inner);
  };
  for (const ev of ctx.events) for (const f of ev.fields) visit(f.type);
  const voList = [...voImports];
  const enumList = [...enumImports];

  return (
    lines(
      "// Auto-generated.",
      usesDecimal ? 'import Decimal from "decimal.js";' : null,
      tsImportSlot(barrel("ids")),
      voList.length > 0
        ? `import type { ${voList.join(", ")} } from "${barrel("value-objects")}";`
        : null,
      enumList.length > 0
        ? `import type { ${enumList.join(", ")} } from "${barrel("value-objects")}";`
        : null,
      ...ctx.events.flatMap(renderEvent),
      opts.union === false ? null : domainEventUnion(ctx.events),
    ) + "\n"
  );
}

/** `export type DomainEvent = A | B;` over `events` (`never` for none). */
export function domainEventUnion(events: readonly { name: string }[]): string {
  return events.length > 0
    ? `export type DomainEvent = ${events.map((e) => e.name).join(" | ")};`
    : "export type DomainEvent = never;";
}

/** The event boundary every context dispatches through, typed by the
 *  deployable's `DomainEvent` union: the pluggable dispatcher, its no-op and
 *  the commit-deferred buffer.  `keepFrame`: some aggregate dispatches inside an
 *  event-origin frame of its own (a tenant-scoped stream's, or a tenantOwned
 *  row's), which has closed by the time a deferred buffer flushes — so each
 *  buffered event keeps its raising async context and is dispatched back
 *  inside it.  `ormTransactionContext`: the persistence adapter keeps its open
 *  transaction in an async context of its own (MikroORM's
 *  `TransactionContext`), which the captured frame would restore with an
 *  already-committed transaction — so the flush dispatches outside it, and an
 *  in-process reactor opens its own transaction. */
export function renderEventDispatch(keepFrame: boolean, ormTransactionContext = false): string {
  return (
    lines(
      "",
      "/**",
      " * Pluggable boundary for domain events drained from aggregates by the",
      " * repository.  The default no-op implementation lives in this file; replace",
      " * it with an outbox writer / message-bus publisher to wire events into",
      " * your infrastructure.",
      " */",
      "export interface DomainEventDispatcher {",
      "  dispatch(event: DomainEvent): Promise<void>;",
      "  /**",
      "   * Transactional-outbox capture (docs/channels.md).",
      "   * Called by a repository from INSIDE its save transaction, with that",
      "   * transaction's handle, so a durable event's outbox row commits",
      "   * atomically with the aggregate write.  Returns the events that still",
      "   * need in-process dispatch after the commit.  Optional: a dispatcher",
      "   * without a durable tier omits it and every event is dispatched",
      "   * post-commit (the at-most-once inline path).",
      "   */",
      "  recordDurable?(events: readonly DomainEvent[], tx: unknown): Promise<DomainEvent[]>;",
      "}",
      "",
      "export const NoopDomainEventDispatcher: DomainEventDispatcher = {",
      "  async dispatch(_event: DomainEvent): Promise<void> {",
      "    /* no-op */",
      "  },",
      "};",
      "",
      "/**",
      " * Buffer events raised inside a CALLER-OWNED transaction, and dispatch",
      " * them only once that transaction has committed.",
      " *",
      " * A repository dispatches at the end of `save()`, which is correct when it",
      " * owns its handle: its own `db.transaction(...)` has committed by then.",
      " * The audit / provenance routes hand the repository the ROUTE's `tx`, so",
      " * that same line runs while the request transaction is still OPEN — and an",
      " * in-process subscriber that touches the database then either",
      " * self-deadlocks (a single-connection driver such as PGlite: the handle it",
      " * queries is the one the open transaction holds) or reads pre-commit state",
      " * on a pool — and a later failure in the same transaction rolls the",
      " * write back after its event was already announced.  The audited",
      " * aggregate routes and `transactional` workflows hand their repositories",
      " * this buffer instead, and flush it once their transaction commits.",
      " *",
      " * `flush()` runs only on the success path, so a rollback discards the",
      " * buffer rather than announcing writes that were undone.",
      " */",
      "export function deferredDispatcher(",
      "  inner: DomainEventDispatcher,",
      "): DomainEventDispatcher & { flush(): Promise<void> } {",
      ...(keepFrame
        ? [
            "  // Each event keeps the async context it was raised in: its event origin",
            "  // (the stream tenant's frame) is the one the dispatch must run in.",
            `  const buffered: { event: DomainEvent; frame: ReturnType<typeof ${T.AsyncLocalStorage}.snapshot> }[] = [];`,
            "  return {",
            "    async dispatch(event: DomainEvent): Promise<void> {",
            `      buffered.push({ event, frame: ${T.AsyncLocalStorage}.snapshot() });`,
            "    },",
          ]
        : [
            "  const buffered: DomainEvent[] = [];",
            "  return {",
            "    async dispatch(event: DomainEvent): Promise<void> {",
            "      buffered.push(event);",
            "    },",
          ]),
      "    // Durable capture still belongs INSIDE the transaction — that is the",
      "    // whole point of the outbox row committing atomically with the write —",
      "    // so it is delegated straight through rather than buffered.",
      "    recordDurable: inner.recordDurable?.bind(inner),",
      "    async flush(): Promise<void> {",
      keepFrame
        ? ormTransactionContext
          ? `      for (const { event, frame } of buffered.splice(0)) await frame(() => (${T.MikroTransactionContext} as unknown as { storage: { run<R>(store: undefined, fn: () => R): R } }).storage.run(undefined, () => inner.dispatch(event)));`
          : "      for (const { event, frame } of buffered.splice(0)) await frame(() => inner.dispatch(event));"
        : "      for (const event of buffered.splice(0)) await inner.dispatch(event);",
      "    },",
      "  };",
      "}",
    ) + "\n"
  );
}

function renderEvent(ev: EventIR): string[] {
  return [
    `export interface ${ev.name} {`,
    `  readonly type: "${ev.name}";`,
    ...ev.fields.map((f) => `  readonly ${f.name}: ${renderTsType(f.type)};`),
    "}",
    "",
  ];
}
