// `observe` members on node: one method per write join point on the
// aggregate class, called by the repository after the write and before the
// outbox record, inside the save's transaction (`repository-save-builder.ts`,
// `repository-builder.ts`).  `this` in the body is the row after the write
// and the `persisted` parameter the row before it.  The body only emits, binds
// and branches (`loom.observe-body-*`), so an `emit` lands on the instance's
// pending events, which the repository drains again after the call; the order
// among observers does not matter.
//
// An observer that appends rows (`observerAppends`) returns what to create, as plain
// data.  The repository creates each through its aggregate's gated function as the system
// principal, caused by the save's caller (`systemFor`), and inserts it on the save's own
// `work`: after the observed write, in its transaction, stamped with its user
// (`_writeAppended`).

import { auditRowTenant } from "../../../ir/plan/audit-snapshot.js";
import { observerAppendTargets, observersAt, observesAt } from "../../../ir/plan/observers.js";
import type { SystemSlots } from "../../../ir/plan/principal-copy.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ObserveEventIR,
  ObserverIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { tenantField, tenantFieldName } from "../../../ir/util/tenant-field.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../../ir/util/walk.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { tsBackingSlot } from "../../_symbols/plan.js";
import { gateNames } from "../gates-builder.js";
import {
  aggregateGatesModule,
  aggregateModule,
  authModule,
  obsModule,
  repositoryModule,
} from "../layout.js";
import { openOnWork, STORE_WORK } from "../open-repository.js";
import { OBSERVED_CALLER } from "../render-expr.js";
import { renderModuleExpr } from "../render-module-expr.js";
import { OBSERVER_APPENDED, renderTsStatements } from "../render-stmt.js";
import { T, TT } from "../ts-symbols.js";
import { createTakesCreator } from "./aggregate.js";

const principalCopy = ref(tsNamed(authModule("principal-copy"), "principalCopy"));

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
 *  then takes the principal. */
function eventUsesUser(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).some(observerUsesUser);
}

/** True when an observer of `agg` at `event` keeps who the caller is, as
 *  `currentUser.copy` or in an `AuditEntry` it appends. */
function eventKeepsCaller(agg: AggregateIR, event: ObserveEventIR): boolean {
  let keeps = observerAppendTargets(agg, event).includes(AUDIT_ENTRY_AGGREGATE);
  for (const o of observersAt(agg, event)) {
    const see = (e: ExprIR): void => {
      if (e.kind === "ref" && e.refKind === "principal-copy") keeps = true;
    };
    if (o.guard) walkExprDeep(o.guard, see);
    for (const s of o.body) walkStmtExprsDeep(s, see);
  }
  return keeps;
}

/** Whether `agg` is the built-in audit store under a tenancy. */
function isTenantedAuditStore(agg: AggregateIR): boolean {
  return agg.name === AUDIT_ENTRY_AGGREGATE && tenantField(agg) !== undefined;
}

/** A factory builds an entry with no tenant, and its input has none, so that no body
 *  can name one: `insertAll` sets the tenant whose row the entry is about. */
function heldByLines(agg: AggregateIR): string[] {
  if (!isTenantedAuditStore(agg)) return [];
  const tenant = tenantFieldName(agg);
  return [
    "  /** @internal Its repository only: the tenant whose row this entry is about. */",
    `  _heldBy(${tenant}: string | null): this {`,
    `    this.${tsBackingSlot(tenant)} = ${tenant} as typeof this.${tsBackingSlot(tenant)};`,
    "    return this;",
    "  }",
    "",
  ];
}

/** The tenant of a row of `agg`, as an observer of it spells it
 *  (`auditRowTenant`): the registry row itself, its tenant column, or — for a
 *  row outside tenancy — the tenant the request operates in. */
function auditOwnerExpr(agg: AggregateIR): string {
  const operating = `${ref(tsNamed(obsModule("command"), "auditContext"))}(${OBSERVED_CALLER}).operatingTenant ?? null`;
  const t = auditRowTenant(agg);
  if (t === undefined) return operating;
  return t.kind === "self" ? "String(this.id)" : `this.${t.field} || (${operating})`;
}

/** The observer methods of the aggregate class, one per observed join point. */
export function observerMethodLines(
  agg: AggregateIR,
  emitProvenance: boolean,
  ctx: BoundedContextIR,
): string[] {
  const tenanted = ctx.aggregates.some(isTenantedAuditStore);
  const auditOwner = tenanted ? auditOwnerExpr(agg) : undefined;
  return [
    ...heldByLines(agg),
    ...observedEvents(agg).flatMap((event) => {
      const params = [
        ...(event === "create" ? [] : [`persisted: ${agg.name}`]),
        ...(eventUsesUser(agg, event) ? [`currentUser: ${TT.User}`] : []),
        ...(eventKeepsCaller(agg, event)
          ? [`${OBSERVED_CALLER}: ${refType(tsNamed(authModule("callers"), "Anyone"))}`]
          : []),
      ];
      const targets = observerAppendTargets(agg, event);
      const rowType = appendedRowType(targets, tenanted);
      const bodies = observersAt(agg, event).flatMap((o) => {
        const stmts = renderTsStatements(
          o.body,
          emitProvenance && agg.functions,
          undefined,
          undefined,
          auditOwner,
        );
        if (!o.guard) return stmts.length > 0 ? [stmts] : [];
        return [
          `    if (${renderModuleExpr(o.guard)}) {`,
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
    ...(eventKeepsCaller(agg, event) ? ["this.#work.caller"] : []),
  ];
  return `${instance}.${METHOD[event]}(${args.join(", ")});`;
}

/** The element type of what an observer method returns, or `undefined` when the
 *  observers at that join point append nothing. */
function appendedRowType(targets: readonly string[], tenanted: boolean): string | undefined {
  if (targets.length === 0) return undefined;
  const types = targets.map((t) => {
    const held = t === AUDIT_ENTRY_AGGREGATE && tenanted ? "; tenant: string | null" : "";
    return `{ into: ${JSON.stringify(t)}; input: ${TT.CreateInput}<typeof ${refType(aggregateClass(t))}>${held} }`;
  });
  return types.length === 1 ? types[0] : `(${types.join(" | ")})`;
}

/** The class of aggregate `name`, imported where it is referenced. */
function aggregateClass(name: string) {
  return tsNamed(aggregateModule(name), name);
}

/** The repository's observer step at `event`: the call alone, or, when the observers at
 *  `event` append rows, the call handing them to `_writeAppended`. */
export function observerStep(
  agg: AggregateIR,
  event: ObserveEventIR,
  instance: string,
  persisted: string,
  principal: string,
): string {
  const call = observerCall(agg, event, instance, persisted, principal);
  if (observerAppendTargets(agg, event).length === 0) return call;
  return `await this._writeAppended(${call.slice(0, -1)}, work);`;
}

/** Whether a row an observer of `agg` appends may raise events of its own.  They follow
 *  those of the write, so the save raises what it holds before the observers run. */
export const appendsMayRaise = (agg: AggregateIR): boolean =>
  observerAppendTargets(agg).some((t) => t !== AUDIT_ENTRY_AGGREGATE);

/** The statements that write `rows` (`appendedRowType`) on `work`, both locals: each row
 *  is created through its aggregate's gated function as the system, which `why` names,
 *  and inserted as the work's own caller.  Audit entries go in one INSERT, any other row
 *  as an insert of its own repository. */
export function appendedWriteLines(
  targets: readonly string[],
  ctx: EnrichedBoundedContextIR,
  why: string,
  rowsLocal = "rows",
): string[] {
  const tenanted = ctx.aggregates.some(isTenantedAuditStore);
  const write = (t: string): string[] => {
    const target = ctx.aggregates.find((a) => a.name === t)!;
    const create = ref(tsNamed(aggregateGatesModule(t), gateNames(target, ctx).create));
    const store = openOnWork(ref(tsNamed(repositoryModule(t), `${t}Repository`)));
    const rows =
      targets.length === 1
        ? rowsLocal
        : `${rowsLocal}.filter((r) => r.into === ${JSON.stringify(t)})`;
    // The system creates it for the user whose write it follows.
    const by = createTakesCreator(target, ctx) ? `, ${T.stampedBy}(work.caller)` : "";
    if (t !== AUDIT_ENTRY_AGGREGATE)
      return [
        `for (const { input } of ${rows}) await ${store}.insert(await ${create}(system, input${by}));`,
      ];
    const tenant = tenanted ? ", tenant" : "";
    return [
      "const entries = [];",
      `for (const { input${tenant} } of ${rows}) entries.push({ row: await ${create}(system, input${by})${tenant} });`,
      `await ${store}.insertAll(entries);`,
    ];
  };
  return [
    `const system = work.as(${ref(tsNamed(authModule("callers"), "systemFor"))}(work.caller, ${JSON.stringify(why)}));`,
    ...targets.flatMap(write),
  ];
}

/** The element type of the rows the observers of `ctx` leave for `targets`. */
export const appendedRowsType = (
  targets: readonly string[],
  ctx: BoundedContextIR,
): string | undefined => appendedRowType(targets, ctx.aggregates.some(isTenantedAuditStore));

/** `_writeAppended` on the repository of `agg`.  Empty when no observer appends. */
export function writeAppendedMethodLines(
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const targets = observerAppendTargets(agg);
  if (targets.length === 0) return [];
  return [
    "  /** @internal What the observers append, on the observed write's transaction.  The",
    "   *  system creates it, not the user whose write it follows; its stamps name them. */",
    `  private async _writeAppended(rows: readonly ${appendedRowsType(targets, ctx)}[], work: ${STORE_WORK}): Promise<void> {`,
    ...appendedWriteLines(targets, ctx, `observer of ${agg.name}`).map((l) => `    ${l}`),
    "  }",
    "",
  ];
}

/** `platform/obs/command.ts`: the command frame an observer reads.  An entry
 *  that writes rows runs its work in `runCommand(name, …)` (a route through
 *  the `command(name)` middleware), so every row one invocation writes reads
 *  the same `command`; a write outside any command (a first-boot seed) reads
 *  `isPublic` false.  `callerCopy(caller)` is `currentUser.copy`: the copy
 *  of that caller's user, or null for nobody — always null on a
 *  deployable with no sign-in (no `slots`).  `reads`: the module also carries
 *  what a read recorder runs in. */
export function renderCommandModule(
  /** The system principal's member names; undefined on a module with no caller. */
  slots: SystemSlots | undefined,
  reads: boolean,
): string {
  return [
    "// Auto-generated.  Do not edit by hand.",
    'import { AsyncLocalStorage } from "node:async_hooks";',
    'import { randomUUID } from "node:crypto";',
    'import type { MiddlewareHandler } from "hono";',
    `import type { Anyone } from "${authModule("callers")}";`,
    `import { traceIds } from "${obsModule("als")}";`,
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
    ...(reads ? recordOfReadLines(slots) : []),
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
    "/** What an `AuditEntry` names beside its actor: the tenant `caller` works in, and the",
    " *  request it is written in. */",
    `export function auditContext(${slots ? "caller" : "_caller"}: Anyone): { operatingTenant: string | null; correlationId: string | null } {`,
    ...(slots
      ? [
          '  const user = caller.kind === "anonymous" ? null : (caller.user as { operatingTenant?: string | null });',
          "  return { operatingTenant: user?.operatingTenant || null, correlationId: traceIds().correlationId };",
        ]
      : ["  return { operatingTenant: null, correlationId: traceIds().correlationId };"]),
    "}",
    "",
    "/** `currentUser.copy`: the copy of the user of `caller`, or null for nobody. */",
    `export function callerCopy(${slots ? "caller" : "_caller"}: Anyone): Record<string, unknown> | null {`,
    ...(slots
      ? [
          `  return caller.kind === "anonymous" ? null : ${principalCopy}(caller.user as unknown as Record<string, unknown>);`,
        ]
      : ["  return null;"]),
    "}",
    "",
  ].join("\n");
}

/** What `<context>/read-recorder.ts` runs in. */
function recordOfReadLines(slots: SystemSlots | undefined): string[] {
  return [
    "/** Run the record of a read: in the command that made it, else as one invocation of `name`. */",
    "export function runRead<T>(name: string, fn: () => Promise<T>): Promise<T> {",
    "  return commandStore.getStore() ? fn() : runCommand(name, fn);",
    "}",
    "",
    ...(slots
      ? [
          `type Reader = Record<string, unknown> & { isSystem?: boolean; causedBy?: string | null; ${slots.causeCopy}?: Record<string, unknown> | null };`,
          "",
          "/** The person behind the read, as a record keeps them: the caller, also where a",
          " *  block runs as a service principal for them.  `null` for an anonymous caller.",
          " *  `undefined` when there is nobody: a reaction, a fold and the relay run as the",
          " *  system, and a timer enters a service principal for no one. */",
          "export function readerCopy(caller: Anyone): Record<string, unknown> | null | undefined {",
          '  if (caller.kind === "anonymous") return null;',
          "  const user = caller.user as unknown as Reader;",
          "  if (user.isSystem) return undefined;",
          "  // Only a frame entered on someone's behalf keeps a cause.",
          `  if (!("causedBy" in user)) return ${principalCopy}(user);`,
          "  if (user.causedBy == null) return undefined;",
          `  const copy = ${principalCopy}(user);`,
          `  return String(copy.id) === user.causedBy ? copy : (user.${slots.causeCopy} ?? { ...copy, id: user.causedBy });`,
          "}",
          "",
        ]
      : []),
  ];
}
