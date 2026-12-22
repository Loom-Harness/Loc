// `observe` members on node: one method per write join point on the
// aggregate class, called by the repository after the write and before the
// outbox record, inside the save's transaction (`repository-save-builder.ts`,
// `repository-builder.ts`).  `this` in the body is the row after the write
// and the `persisted` parameter the row before it.  The body only emits, binds
// and branches (`loom.observe-body-*`), so an `emit` lands on the instance's
// pending events, which the repository drains again after the call; the order
// among observers does not matter.
//
// An observer that appends rows (`observerAppends`) builds each through its
// aggregate's factory and its method returns them; the repository writes them
// through their own repositories on the save's transaction, after the
// observed write, and their events join the save's pending events
// (`_writeAppended`).

import { auditRowTenant } from "../../../ir/plan/audit-snapshot.js";
import { observerAppendTargets, observersAt, observesAt } from "../../../ir/plan/observers.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  ObserveEventIR,
  ObserverIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { aggregateModule, authModule, obsModule, repositoryModule } from "../layout.js";
import { renderTsExpr, renderTsType } from "../render-expr.js";
import { OBSERVER_APPENDED, renderTsStatements } from "../render-stmt.js";
import { TT } from "../ts-symbols.js";
import { aggregateIsAudited, insertStampEntries, updateStampEntries } from "./audit-stamp.js";

const EVENTS: readonly ObserveEventIR[] = ["create", "update", "delete"];

const METHOD: Record<ObserveEventIR, string> = {
  create: "_observeOnCreate",
  update: "_observeOnUpdate",
  delete: "_observeOnDelete",
};

/** The join points `agg` observes, in a fixed order. */
function observedEvents(agg: AggregateIR): ObserveEventIR[] {
  return EVENTS.filter((e) => observesAt(agg, e));
}

function observerUsesUser(o: ObserverIR): boolean {
  return (o.guard ? exprUsesCurrentUser(o.guard) : false) || o.body.some(stmtUsesCurrentUser);
}

/** True when an observer of `agg` at `event` reads `currentUser`: its method
 *  then takes the ambient principal. */
function eventUsesUser(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).some(observerUsesUser);
}

/** True when any observer of `agg` reads `currentUser` (the class then
 *  imports the `User` type). */
export function observersUseCurrentUser(agg: AggregateIR): boolean {
  return observedEvents(agg).some((e) => eventUsesUser(agg, e));
}

/** The fields a stamp writes on the save branches `agg` observes: the insert
 *  stamps when it observes `onCreate`, the update stamps when it observes
 *  `onUpdate`.  The stamp helpers write these on the row only, so the save
 *  reflects them onto the instance before the observer reads `this`. */
function observedStampFields(agg: AggregateIR): string[] {
  if (!aggregateIsAudited(agg as EnrichedAggregateIR)) return [];
  const e = agg as EnrichedAggregateIR;
  const out = new Set<string>();
  if (observesAt(agg, "create")) for (const s of insertStampEntries(e)) out.add(s.field);
  if (observesAt(agg, "update")) for (const s of updateStampEntries(e)) out.add(s.field);
  return [...out];
}

/** `_applyStamps`: copies the stamped columns of the row the save wrote onto
 *  the instance and hands the row back, so the save wraps the stamp call in
 *  place.  A column the branch does not stamp (an update drops the create-only
 *  ones) is absent from the row and leaves its field alone. */
function applyStampsLines(agg: AggregateIR): string[] {
  const fields = observedStampFields(agg);
  if (fields.length === 0) return [];
  const sets = fields.map((name) => {
    const f = agg.fields.find((x) => x.name === name);
    const type = f ? renderTsType(f.type) : "unknown";
    return `    if ("${name}" in row) this._${name} = row.${name} as ${type};`;
  });
  return [
    "  /** @internal Repository save only: the stamped columns as written, so an observer reads the row after the write. */",
    "  _applyStamps<T extends Record<string, unknown>>(row: T): T {",
    ...sets,
    "    return row;",
    "  }",
    "",
  ];
}

/** The save's stamp call `stamped` (`stampInsert<Agg>(…)` / `stampUpdate<Agg>(…)`)
 *  wrapped so the instance carries the stamped values before the observer of
 *  `event` runs; unchanged when nothing observes that branch or nothing is
 *  stamped on it. */
export function reflectStamps(
  agg: AggregateIR,
  event: "create" | "update",
  instance: string,
  stamped: string,
): string {
  if (!observesAt(agg, event)) return stamped;
  const e = agg as EnrichedAggregateIR;
  const entries = event === "create" ? insertStampEntries(e) : updateStampEntries(e);
  return entries.length === 0 ? stamped : `${instance}._applyStamps(${stamped})`;
}

/** Whether `agg` is the built-in audit store under a tenancy. */
function isTenantedAuditStore(agg: AggregateIR): boolean {
  return agg.name === AUDIT_ENTRY_AGGREGATE && agg.fields.some((f) => f.name === "tenantId");
}

/** A factory builds an entry with no tenant: the observer that appends it names
 *  the tenant whose row the line is about, which the tenant floor reads. */
const HELD_BY_LINES: readonly string[] = [
  "  /** @internal Observer only: the tenant whose row this entry is about. */",
  "  _heldBy(tenantId: string): this {",
  "    this._tenantId = tenantId;",
  "    return this;",
  "  }",
  "",
];

/** The tenant of a row of `agg`, as an observer of it spells it
 *  (`auditRowTenant`): the registry row itself, its tenant column, or — for a
 *  row outside tenancy — the org the request operates in. */
function auditOwnerExpr(agg: AggregateIR): string {
  const operating = `${ref(tsNamed(obsModule("command"), "auditFrame"))}().operatingOrg ?? ""`;
  const t = auditRowTenant(agg);
  if (t === undefined) return operating;
  return t.kind === "self" ? "String(this.id)" : `this.${t.field} || (${operating})`;
}

/** The observer methods of the aggregate class, one per observed join point,
 *  plus `_applyStamps` when an observed branch is stamped. */
export function observerMethodLines(
  agg: AggregateIR,
  emitProvenance: boolean,
  ctx: BoundedContextIR,
): string[] {
  const tenanted = ctx.aggregates.some(isTenantedAuditStore);
  const auditOwner = tenanted ? auditOwnerExpr(agg) : undefined;
  return [
    ...(isTenantedAuditStore(agg) ? HELD_BY_LINES : []),
    ...applyStampsLines(agg),
    ...observedEvents(agg).flatMap((event) => {
      const params = [
        ...(event === "create" ? [] : [`persisted: ${agg.name}`]),
        ...(eventUsesUser(agg, event) ? [`currentUser: ${TT.User}`] : []),
      ];
      const targets = observerAppendTargets(agg, event);
      const rowType = appendedRowType(targets);
      const bodies = observersAt(agg, event).flatMap((o) => {
        const stmts = renderTsStatements(o.body, emitProvenance, undefined, undefined, auditOwner);
        if (!o.guard) return stmts.length > 0 ? [stmts] : [];
        return [
          `    if (${renderTsExpr(o.guard, { thisName: "this" })}) {`,
          ...(stmts.length > 0 ? [stmts.replace(/^/gm, "  ")] : []),
          "    }",
        ];
      });
      return [
        `  /** @internal Repository only: the \`observe on${event[0]!.toUpperCase()}${event.slice(1)}\` members, run after the write. */`,
        `  ${METHOD[event]}(${params.join(", ")}): ${rowType ? `${rowType}[]` : "void"} {`,
        ...(rowType ? [`    const ${OBSERVER_APPENDED}: ${rowType}[] = [];`] : []),
        ...bodies,
        ...(rowType ? [`    return ${OBSERVER_APPENDED};`] : []),
        "  }",
        "",
      ];
    }),
  ];
}

/** The call the repository makes after the write at `event`: `instance` is
 *  the row after the write, `persisted` the row before it. */
export function observerCall(
  agg: AggregateIR,
  event: ObserveEventIR,
  instance: string,
  persisted: string,
  principal: string,
): string {
  const args = [
    ...(event === "create" ? [] : [persisted]),
    ...(eventUsesUser(agg, event) ? [principal] : []),
  ];
  return `${instance}.${METHOD[event]}(${args.join(", ")});`;
}

/** The element type of the rows an observer method returns, or `undefined`
 *  when the observers at that join point append none. */
function appendedRowType(targets: readonly string[]): string | undefined {
  if (targets.length === 0) return undefined;
  const types = targets.map((t) => refType(aggregateClass(t)));
  return types.length === 1 ? types[0] : `(${types.join(" | ")})`;
}

/** The class of aggregate `name`, imported where it is referenced. */
function aggregateClass(name: string) {
  return tsNamed(aggregateModule(name), name);
}

/** The repository's observer step at `event`, at the save body's indent-free
 *  statement form: the call alone, or — when the observers at `event` append
 *  rows — the call handing its rows to `_writeAppended` with the save's
 *  pending events. */
export function observerStep(
  agg: AggregateIR,
  event: ObserveEventIR,
  instance: string,
  persisted: string,
  principal: string,
  pending: string,
): string {
  const call = observerCall(agg, event, instance, persisted, principal);
  if (observerAppendTargets(agg, event).length === 0) return call;
  return `await this._writeAppended(${call.slice(0, -1)}, ${pending}, tx);`;
}

/** `_writeAppended` on the repository of `agg`: each appended row's events
 *  join the save's, then the row is written by its own repository on the
 *  save's transaction — its insert, stamps and save-time preconditions as any
 *  other save of it.  Empty when no observer of `agg` appends. */
export function writeAppendedMethodLines(agg: AggregateIR): string[] {
  const targets = observerAppendTargets(agg);
  if (targets.length === 0) return [];
  return [
    "  /** @internal The rows an observer appended, written on the observed save's transaction. */",
    `  private async _writeAppended(rows: readonly ${appendedRowType(targets)}[], pendingEvents: ReturnType<${agg.name}["pullEvents"]>, tx: Tx): Promise<void> {`,
    "    for (const row of rows) {",
    "      pendingEvents.push(...row.pullEvents());",
    ...targets.map(
      (t) =>
        `      if (row instanceof ${ref(aggregateClass(t))}) await new ${ref(tsNamed(repositoryModule(t), `${t}Repository`))}(tx, this.events).save(row);`,
    ),
    "    }",
    "  }",
    "",
  ];
}

/** `platform/obs/command.ts`: the command frame an observer reads.  An entry
 *  that writes rows runs its work in `runCommand(name, …)` (a route through
 *  the `command(name)` middleware), so every row one invocation writes reads
 *  the same `command`; a write outside any command (a first-boot seed) reads
 *  `isPublic` false.  `currentPrincipalCopy()` is `currentUser.copy`: the copy
 *  of the bound principal, or null when none is bound — always null on a
 *  deployable with no sign-in (`auth` false). */
export function renderCommandModule(auth: boolean): string {
  return [
    "// Auto-generated.  Do not edit by hand.",
    'import { AsyncLocalStorage } from "node:async_hooks";',
    'import { randomUUID } from "node:crypto";',
    'import type { MiddlewareHandler } from "hono";',
    ...(auth ? [`import { principalCopy } from "${authModule("principal-copy")}";`] : []),
    `import { requestContext } from "${obsModule("als")}";`,
    "",
    "/** The invocation an observer runs in (`command` in an `observe` body). */",
    "export interface Command {",
    "  /** The entry invoked. */",
    "  readonly name: string;",
    "  /** One uuid per invocation, shared by every row it writes. */",
    "  readonly id: string;",
    "  /** True for every entry; false for a write no entry makes. */",
    "  readonly isPublic: boolean;",
    "}",
    "",
    "const commandStore = new AsyncLocalStorage<Command>();",
    "",
    "/** Run `fn` as one invocation of the entry `name`. */",
    "export function runCommand<T>(name: string, fn: () => Promise<T>): Promise<T> {",
    "  return commandStore.run({ name, id: randomUUID(), isPublic: true }, fn);",
    "}",
    "",
    "/** A route's middleware: the rest of the request runs as one invocation of `name`. */",
    "export function command(name: string): MiddlewareHandler {",
    "  return (_c, next) => runCommand(name, next);",
    "}",
    "",
    "/** The command in flight, or — outside any entry — a write no entry makes. */",
    "export function currentCommand(): Command {",
    '  return commandStore.getStore() ?? { name: "", id: randomUUID(), isPublic: false };',
    "}",
    "",
    "/** What an `AuditEntry` takes from the request it is written in. */",
    "export function auditFrame(): { operatingOrg: string | null; correlationId: string | null } {",
    ...(auth
      ? [
          "  const ctx = requestContext();",
          "  const user = ctx?.currentUser as { operatingOrg?: string } | null | undefined;",
          "  return { operatingOrg: user?.operatingOrg || null, correlationId: ctx?.correlationId ?? null };",
        ]
      : [
          "  return { operatingOrg: null, correlationId: requestContext()?.correlationId ?? null };",
        ]),
    "}",
    "",
    "/** `currentUser.copy`: the copy of the bound principal, or null. */",
    "export function currentPrincipalCopy(): Record<string, unknown> | null {",
    ...(auth
      ? [
          "  const user = requestContext()?.currentUser as Record<string, unknown> | null | undefined;",
          "  return user == null ? null : principalCopy(user);",
        ]
      : ["  return null;"]),
    "}",
    "",
  ].join("\n");
}
