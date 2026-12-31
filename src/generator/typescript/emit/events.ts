import type { BoundedContextIR, EventIR } from "../../../ir/types/loom-ir.js";
import { eventIdent } from "../../../ir/util/view-names.js";
import { lines } from "../../../util/code-builder.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { barrel } from "../layout.js";
import { renderModuleType } from "../render-module-expr.js";

// ---------------------------------------------------------------------------
// `events.ts` — one interface per event (with a tagged `type` literal),
// plus a `DomainEvent` discriminated union and a no-op dispatcher.
// ---------------------------------------------------------------------------

/** A context's (or the kernel's) event interfaces and the union `DomainEvent`
 *  of them.  The dispatcher boundary is the kernel's (`renderEventsKernel`). */
export function renderEvents(ctx: BoundedContextIR, opts: { union?: boolean } = {}): string {
  return (
    lines(
      "// Auto-generated.",
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("ids")),
      tsImportSlot(barrel("value-objects")),
      ...ctx.events.flatMap(renderEvent),
      opts.union === false ? null : domainEventUnion(ctx.events),
    ) + "\n"
  );
}

/** `export type DomainEvent = A | B;` over `events` (`never` for none). */
export function domainEventUnion(events: readonly { name: string }[]): string {
  return events.length > 0
    ? `export type DomainEvent = ${events.map((e) => eventIdent(e.name)).join(" | ")};`
    : "export type DomainEvent = never;";
}

/** The no-op dispatcher `renderEventDispatch` declares. */
export const NOOP_DISPATCHER = "NoopDomainEventDispatcher";

/** The event boundary every context dispatches through, typed by the
 *  deployable's `DomainEvent` union: the pluggable dispatcher and its no-op. */
export function renderEventDispatch(): string {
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
      "  /** Hand `event` on.  `origin` is where it was raised (the auth module's",
      "   *  `EventOrigin`), null for nobody's: which tenant it is for. */",
      "  dispatch(event: DomainEvent, origin: unknown): Promise<void>;",
      "  /**",
      "   * Transactional-outbox capture.",
      "   * Called by a repository from INSIDE its save transaction, with that",
      "   * transaction's handle, so a durable event's outbox row commits",
      "   * atomically with the aggregate write.  Returns the events that still",
      "   * need in-process dispatch after the commit.  Optional: a dispatcher",
      "   * without a durable tier omits it and every event is dispatched",
      "   * post-commit (the at-most-once inline path).  `origin` is",
      "   * `dispatch`'s.",
      "   */",
      "  recordDurable?(events: readonly DomainEvent[], tx: unknown, origin: unknown): Promise<DomainEvent[]>;",
      "}",
      "",
      `export const ${NOOP_DISPATCHER}: DomainEventDispatcher = {`,
      "  async dispatch(_event: DomainEvent): Promise<void> {",
      "    /* no-op */",
      "  },",
      "};",
    ) + "\n"
  );
}

function renderEvent(ev: EventIR): string[] {
  return [
    `export interface ${eventIdent(ev.name)} {`,
    `  readonly type: "${ev.name}";`,
    ...ev.fields.map((f) => `  readonly ${f.name}: ${renderModuleType(f.type)};`),
    "}",
    "",
  ];
}
