// What a model DECLARES about who may see and change its rows: the only thing
// the attack sweep (`sweep.ts`) knows about the app it attacks.
//
// Every fact here is a declaration (`mask unless`, `secret`, `is tenantOwned`,
// `policy { read X requires … }`, an operation's own `requires`), read off the
// aggregate or context that writes it.  None of it says which ROUTE owes the
// rule: that is the compiler's plan, and a route or a gate the plan forgets is
// exactly what the sweep looks for.  So this module may not import
// `src/ir/plan/` (`test/conformance/sweep.test.ts` holds it to that).

import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  FieldIR,
  InheritanceLayout,
  OperationIR,
  ProjectionIR,
  SystemIR,
  TenantSourceIR,
  TypeIR,
  ValueObjectIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../ir/types/loom-ir.js";
import {
  columnNamingOf,
  columnOf,
  leafColumn,
  valueColumn,
  withColumnNaming,
} from "../ir/util/column-name.js";
import {
  declaredInstanceReadGates,
  declaredProjectionReadGates,
} from "../ir/util/declared-read-gates.js";
import { eventKey, eventsByKey, heardKey } from "../ir/util/event-key.js";
import { hasObservers } from "../ir/util/has-observers.js";
import { quantifiedKey } from "../ir/util/home-of.js";
import { collectIdTargets } from "../ir/util/id-targets.js";
import { fieldMask } from "../ir/util/mask-of.js";
import { valueObjectPool } from "../ir/util/reachable-types.js";
import { declaredRoleGrants } from "../ir/util/role-names.js";
import { aggregatesAskedByScopes } from "../ir/util/scope-asks.js";
import { tenantField } from "../ir/util/tenant-field.js";
import { sharedTenantFilter } from "../ir/util/tenant-filter.js";
import { classifyTenantStance, eventOrg } from "../ir/util/tenant-stance.js";
import {
  walkExprChildren,
  walkExprDeep,
  walkStmtsDeep,
  walkWorkflowStmtsDeep,
} from "../ir/util/walk.js";
import { API_BASE_PATH } from "../util/api-base.js";
import { runtimeTableStore } from "../util/builtin-aggregates.js";
import { ACCESS_RECORD, AUDIT_ENTRY_AGGREGATE } from "../util/builtin-type-names.js";
import { snake, workflowStateTableName } from "../util/naming.js";
import { routeSegmentFor, tableNameFor } from "../util/storage-names.js";

/** How a model-owned table's rows relate to the caller's tenant. */
export type RowOwnership =
  /** Only the tenant that wrote a row may see or change it. */
  | "tenant"
  /** The tenant registry: a row is visible to the tenant it is. */
  | "registry"
  /** Every caller shares the rows. */
  | "shared"
  /** The parts of an aggregate a share opens: whom the share admits is asked
   *  of the root's fields, which a part's row does not hold, so tenancy is not
   *  judged. */
  | "opened";

/** A route whose handler enters the tenant a field of its request names
 *  (`with currentTenant = cmd.org { … }`): what the block writes belongs to that
 *  tenant, and its rules are asked of the caller as he is there. */
export interface EnteringRoute {
  /** `POST /api/post`. */
  readonly route: string;
  readonly fields: readonly string[];
}

/** `allow [write] crossTenant on X when …`: the callers who reach every
 *  tenant's rows. */
export interface CrossTenant {
  readonly read: readonly ExprIR[];
  readonly write: readonly ExprIR[];
}

/** One `allow [write] <level> on X [when …] [where …]` rule: the rows of his
 *  own tenant it lets a caller reach. */
export interface RowLevel {
  /** The callers it admits; absent when every one. */
  readonly when?: ExprIR;
  /** `own`: only the rows the caller created. */
  readonly own: boolean;
  /** The rows it admits; absent when every one. */
  readonly where?: ExprIR;
}

/** Which rows of his own tenant a caller reaches: those some level admits.
 *  Absent for an access with no level rule, which reaches them all; the empty
 *  list (`deny`) reaches none. */
export interface RowReach {
  readonly read?: readonly RowLevel[];
  readonly write?: readonly RowLevel[];
}

/** `allow [write] on X as x where …`: the rows a share opens to a caller
 *  whatever his tenant and his levels; `deny` still wins. */
export interface RowShares {
  readonly read: readonly ExprIR[];
  readonly write: readonly ExprIR[];
}

/** A column no caller, or only some callers, may read. */
export interface HiddenColumn {
  readonly field: string;
  readonly column: string;
  /** Who may read it; absent when nobody may (`secret` / `internal`). */
  readonly unless?: ExprIR;
  /** The scalar the sweep can write a marker into, when it is one. */
  readonly scalar?: "string" | "integer" | "decimal";
  /** A value object's member: its column is null where the row holds no value
   *  object, and takes no marker there. */
  readonly member?: true;
}

/** Who may write a table's rows, by kind of write.  Each entry is one declared
 *  way in: the write is refused when every way in is refused.  A way with no
 *  gate is the empty list, which admits everyone. */
export interface WriteGates {
  readonly insert: readonly (readonly ExprIR[])[];
  readonly update: readonly (readonly ExprIR[])[];
  readonly delete: readonly (readonly ExprIR[])[];
}

/** Per field of a row, the ways of the operations that write it, a private one and one
 *  of a part included: an operation that reaches the field by calling another has the
 *  other's way.  A gate over the row or an argument is left out: a body may change the row
 *  before the call, and computes the argument.  A field an operation out of sight, or one run
 *  for another principal, may write has no entry. */
export type FieldWays = Readonly<Record<string, readonly (readonly ExprIR[])[]>>;

export interface TableFacts {
  /** `Invoice`, or `workflow PayInvoice`. */
  readonly owner: string;
  readonly table: string;
  /** The segment its routes mount under.  Named here, where the model is at
   *  hand: plurals are the model's own (`term Car { plural: Cars }`), and the
   *  sweep may run in a process that never read it. */
  readonly segment: string;
  readonly ownership: RowOwnership;
  /** The field that holds the tenant a row belongs to. */
  readonly rowTenant?: string;
  readonly crossTenant?: CrossTenant;
  readonly reach?: RowReach;
  readonly shares?: RowShares;
  /** `policy { read X requires … }`: who may read the rows at all. */
  readonly read: readonly ExprIR[];
  readonly hidden: readonly HiddenColumn[];
  /** The column each field of the row is stored in.  A field of a value object
   *  has no entry: its column is the path to it ({@link columnIn}). */
  readonly columns: Readonly<Record<string, string>>;
  /** The columns of the fields declared `string`.  One may hold any text a caller
   *  sent, an id included, and names no row by it. */
  readonly texts?: readonly string[];
  /** `policy { read AuditEntry requires … }` over an aggregate whose changes are
   *  recorded: who reads the values the trail holds, as recorded
   *  (docs/audit.md).  Absent when the model opens no trail over the rows. */
  readonly trail?: readonly ExprIR[];
  /** Set where the rows are shared and a filter of the aggregate is
   *  `this.<field> == currentTenant`: the field.  A row that names no tenant is
   *  nobody's, and a caller of no tenant has none. */
  readonly tenantFilter?: string;
  /** Absent on a table whose writes are not judged by gate: an entity part's
   *  (its root's gates decide), a workflow's, and an aggregate an event-driven
   *  body also writes (the system principal passes no caller's gate). */
  readonly writes?: WriteGates;
  /** Who may change each field of a row that is there, of an aggregate or a part.  Absent
   *  where an event-driven body writes the rows too. */
  readonly fieldWays?: FieldWays;
  /** An event writes the rows too, some time after the request that set it off:
   *  a fold, or an aggregate or a run an event-driven body changes. */
  readonly byEvents?: true;
}

/** The column of `field` in the rows of `t`. */
export const columnIn = (t: Pick<TableFacts, "columns">, field: string): string =>
  t.columns[field] ?? valueColumn(field);

/** The field `column` of the rows of `t` stores: `amount_due` → `amountDue`. */
export const fieldIn = (t: Pick<TableFacts, "columns">, column: string): string =>
  Object.keys(t.columns).find((f) => t.columns[f] === column) ??
  column.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** A predicate of the model asks, per row of `about`, whether a row of the
 *  read-gated `asked` exists: which rows of `about` come back tells what is in
 *  rows the gate closes. */
export interface AskedRow {
  readonly asked: string;
  readonly about: string;
  /** The columns the two rows must share for the answer to be yes. */
  readonly equal: readonly { readonly asked: string; readonly about: string }[];
  /** The columns of the asked row compared with a value the caller sends: a
   *  right guess and a wrong one are told apart. */
  readonly sent: readonly string[];
}

/** The parked deliveries of a context, which its `DeadLetter` reads. */
export interface ParkedRows {
  /** The runtime table that holds them, by role. */
  readonly table: string;
  /** An event the context declares: another's rows are no dead letters of it. */
  readonly event: string;
}

export interface UserField {
  readonly name: string;
  readonly kind: "string" | "guid" | "bool" | "number" | "list";
  readonly optional: boolean;
}

export interface SweepFacts {
  readonly deployable: string;
  /** The deployable refuses a request without a principal. */
  readonly signIn: boolean;
  readonly user: readonly UserField[];
  /** The `user` field naming the caller's tenant; absent without tenancy. */
  readonly tenantField?: string;
  /** How a request names the tenant it operates in (`tenant:`). */
  readonly tenantSource?: TenantSourceIR;
  /** The permissions each declared role grants a caller who has it. */
  readonly grants: Readonly<Record<string, readonly string[]>>;
  /** `membership using M`: the table of members, and the permissions each
   *  declared role grants one.  A caller is admitted to a tenant by his row. */
  readonly membership?: {
    readonly table: string;
    readonly roles: Readonly<Record<string, readonly string[]>>;
  };
  /** The table of the built-in `AccessRecord`: one row per entry into a tenant
   *  by a caller of another one, stored in the tenant he entered. */
  readonly accessRecords?: string;
  /** Where the parked deliveries this deployable shows live. */
  readonly parked?: readonly ParkedRows[];
  readonly tables: readonly TableFacts[];
  /** By field name, the table a reference whose name does not say it points at
   *  (`grantee: Org id`, or `partner: Org id` beside `aggregate Partner`). */
  readonly misleading?: Readonly<Record<string, string>>;
  /** Each event that belongs to no tenant, as a stream names it, and its fields that
   *  hold a reference.  Absent without tenancy. */
  readonly sharedEvents?: Readonly<Record<string, readonly string[]>>;
  readonly entering: readonly EnteringRoute[];
  /** The rows a predicate asks about across a read gate. */
  readonly asks: readonly AskedRow[];
  /** Every gate and mask the model writes, for choosing the callers. */
  readonly predicates: readonly ExprIR[];
  /** Declared rules the sweep does not judge, with the reason. */
  readonly notJudged: readonly string[];
}

/** True when the model declares something the sweep can find broken. */
export function hasSomethingToProtect(f: SweepFacts): boolean {
  return f.tables.some(
    (t) =>
      t.ownership === "tenant" ||
      t.ownership === "registry" ||
      t.read.length > 0 ||
      t.reach !== undefined ||
      t.hidden.length > 0 ||
      (t.writes !== undefined &&
        [...t.writes.insert, ...t.writes.update, ...t.writes.delete].some((w) => w.length > 0)) ||
      Object.entries(t.fieldWays ?? {}).some(([, ways]) => ways.every((w) => w.length > 0)),
  );
}

export function sweepFacts(
  sys: SystemIR,
  deployable: DeployableIR,
  contexts: readonly BoundedContextIR[],
): SweepFacts {
  return withColumnNaming(columnNamingOf(deployable), () => factsOf(sys, deployable, contexts));
}

function factsOf(
  sys: SystemIR,
  deployable: DeployableIR,
  contexts: readonly BoundedContextIR[],
): SweepFacts {
  const notJudged: string[] = [];
  const pool = contexts.flatMap((c) => c.aggregates);
  const tables: TableFacts[] = [];
  const predicates: ExprIR[] = [];
  const parked: ParkedRows[] = [];
  for (const ctx of contexts) {
    const system = writtenByEvents(ctx, contexts);
    const asOther = writtenAsOther(ctx, contexts);
    for (const agg of ctx.aggregates) {
      const store = agg.builtin ? runtimeTableStore(agg.name) : undefined;
      if (store && ctx.events[0]) {
        parked.push({ table: store.table, event: eventKey(ctx.name, ctx.events[0].name) });
        predicates.push(...gatesOn(agg, ctx.policyReadGates, ctx));
      }
      if (agg.isAbstract || agg.builtin) continue;
      const ownership = ownershipOf(sys, ctx.name, agg);
      const shares = sharesOf(ctx, agg);
      if (shares && agg.parts.length > 0) {
        notJudged.push(`${agg.name}: tenancy of its parts, because a share opens its rows`);
      }
      const read = gatesOn(agg, ctx.policyReadGates, ctx);
      const hidden = hiddenColumns(agg.fields, sys, valueObjectPool(ctx), tenantField(agg));
      const trail = trailOf(ctx, agg);
      const writes = writeGates(ctx, agg);
      const bySystem = system.has(agg.name);
      const waysOf = (part?: string): { fieldWays?: FieldWays } =>
        bySystem || asOther.has(agg.name) ? {} : { fieldWays: fieldWays(agg, part) };
      if (bySystem && gated(writes)) {
        notJudged.push(`${agg.name}: write gates, because an event-driven body writes it too`);
      }
      const table = tableOf(agg, pool);
      const crossTenant = crossTenantOf(ctx, agg);
      const reach = reachOf(ctx, agg);
      if (reach?.read?.length && agg.parts.length > 0) {
        notJudged.push(`${agg.name}: row rules on its parts, which hold no field of their root`);
      }
      const tenant = tenantField(agg);
      tables.push({
        owner: agg.name,
        table,
        segment: routeSegmentFor(agg.name),
        ownership,
        ...(tenant ? { rowTenant: tenant.name } : {}),
        ...(crossTenant ? { crossTenant } : {}),
        ...(reach ? { reach } : {}),
        ...(shares ? { shares } : {}),
        ...(ownership === "shared" ? sharedTenantFilter(sys, agg) : {}),
        read,
        hidden,
        columns: columnsOf(agg.fields),
        texts: textsOf(agg.fields),
        ...(trail ? { trail } : {}),
        ...(bySystem ? { byEvents: true as const } : { writes }),
        ...waysOf(),
      });
      for (const part of agg.parts) {
        tables.push({
          owner: `${agg.name}.${part.name}`,
          table: tableNameFor(part.name),
          segment: routeSegmentFor(part.name),
          ownership: shares ? "opened" : ownership,
          ...(crossTenant ? { crossTenant } : {}),
          ...(reach?.read?.length === 0 ? { reach: { read: [] } } : {}),
          read,
          hidden: hiddenColumns(part.fields, sys, ctx.valueObjects),
          columns: columnsOf(part.fields),
          texts: textsOf(part.fields),
          ...(trail ? { trail } : {}),
          ...waysOf(part.name),
        });
      }
      predicates.push(
        ...(crossTenant ? [...crossTenant.read, ...crossTenant.write] : []),
        ...[...(reach?.read ?? []), ...(reach?.write ?? [])].flatMap((l) =>
          [l.when, l.where].filter((e) => e !== undefined),
        ),
        ...read,
        ...(trail ?? []),
        ...hidden.flatMap((h) => (h.unless ? [h.unless] : [])),
        ...[...writes.insert, ...writes.update, ...writes.delete].flat(),
        ...agg.parts.flatMap((p) => p.operations.flatMap((o) => requiresOf(o.statements))),
      );
    }
    for (const wf of ctx.workflows) {
      tables.push(workflowTable(sys, ctx, wf));
      predicates.push(...declaredInstanceReadGates(wf));
      for (const c of wf.creates) predicates.push(...requiresOf(c.statements));
    }
    for (const p of ctx.projections) {
      if (p.handlers.length === 0) continue;
      tables.push(foldTable(sys, contexts, ctx, p));
      predicates.push(...declaredProjectionReadGates(p));
    }
    for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) {
      predicates.push(...requiresOf(h.statements));
    }
  }
  const entries = pool.find((a) => a.builtin && a.name === ACCESS_RECORD);
  return {
    deployable: deployable.name,
    signIn: deployable.auth?.required === true,
    user: (sys.user?.fields ?? []).map(userField),
    grants: declaredRoleGrants(sys),
    ...(sys.tenancy
      ? {
          tenantField: sys.tenancy.claimField,
          tenantSource: deployable.tenant ?? { kind: "claim", claim: sys.tenancy.claimField },
          sharedEvents: sharedEvents(sys, contexts),
        }
      : {}),
    ...(sys.tenancy?.bindings?.membership
      ? {
          membership: {
            table: tableNameFor(sys.tenancy.bindings.membership.name),
            roles: declaredRoleGrants(sys),
          },
        }
      : {}),
    ...(entries ? { accessRecords: tableOf(entries, pool) } : {}),
    tables,
    parked,
    misleading: misleadingReferences(pool),
    entering: enteringRoutes(sys, contexts),
    asks: contexts.flatMap((c) => asksOf(c, contexts)),
    predicates,
    notJudged,
  };
}

/** The fields of each event without a tenant that hold references and nothing else.  A
 *  stream names an event by its bare name, so one a tenant's event has too is left out. */
function sharedEvents(
  sys: SystemIR,
  contexts: readonly BoundedContextIR[],
): Record<string, string[]> {
  const refers = (t: TypeIR): boolean =>
    t.kind === "id" ||
    (t.kind === "optional" && refers(t.inner)) ||
    (t.kind === "array" && refers(t.element));
  const events = contexts.flatMap((c) => c.events);
  const ofTenant = new Set(events.filter((e) => eventOrg(sys, e) === "org").map((e) => e.name));
  const fields: Record<string, string[]> = {};
  for (const e of events.filter((x) => !ofTenant.has(x.name))) {
    const refs = e.fields.filter((f) => refers(f.type)).map((f) => f.name);
    // Two shared events of one name: only what is a reference in both.
    fields[e.name] = fields[e.name]?.filter((f) => refs.includes(f)) ?? refs;
  }
  return fields;
}

/** The references whose name does not say what they point at (`grantee: Org id`, or
 *  `partner: Org id` beside `aggregate Partner`), by field, with the table their ids
 *  are rows of.  A name that points at two tables is left out: it says nothing. */
function misleadingReferences(pool: readonly AggregateIR[]): Record<string, string> {
  const tableNamed = (field: string): string | undefined => {
    const like = pool.find((a) => snake(a.name) === field);
    return like && tableOf(like, pool);
  };
  const byName = new Map(pool.map((a) => [a.name, a]));
  const targets = new Map<string, Set<string>>();
  for (const f of pool.flatMap((a) => [...a.fields, ...a.parts.flatMap((p) => p.fields)])) {
    const key = snake(f.name).replace(/_id$/, "");
    const ids = new Set<string>();
    collectIdTargets(f.type, ids);
    for (const target of [...ids].map((id) => byName.get(id))) {
      if (target) targets.set(key, (targets.get(key) ?? new Set()).add(tableOf(target, pool)));
    }
  }
  return Object.fromEntries(
    [...targets].flatMap(([field, tables]) => {
      const [table, other] = tables;
      return table && !other && table !== tableNamed(field) ? [[field, table]] : [];
    }),
  );
}

function enteringRoutes(sys: SystemIR, contexts: readonly BoundedContextIR[]): EnteringRoute[] {
  const out: EnteringRoute[] = [];
  for (const { method, path, binding } of sys.apis.flatMap((a) => a.routes)) {
    const ctx = contexts.find((c) => c.name === binding.context);
    if (!ctx || binding.kind !== "send") continue;
    const bodies = [
      ...ctx.commandHandlers,
      ...ctx.queryHandlers,
      ...ctx.workflows.flatMap((w) => w.creates),
    ].filter((h) =>
      h.params.some((p) => p.type.kind === "entity" && p.type.name === binding.record),
    );
    const fields = new Set<string>();
    for (const top of bodies.flatMap((b) => b.statements)) {
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind !== "with-tenant") return;
        const { org } = s;
        const ofParam = org.kind === "member" ? org.receiver : org;
        if (ofParam.kind !== "ref" || ofParam.refKind !== "param") return;
        fields.add(org.kind === "member" ? org.member : ofParam.name);
      });
    }
    if (fields.size > 0) {
      out.push({ route: `${method} ${API_BASE_PATH}${path}`, fields: [...fields] });
    }
  }
  return out;
}

/** What the criteria and retrievals of `ctx` ask about read-gated rows.  One
 *  written `exposed(…)` says that much may be seen, and an aggregate a filter
 *  or a row rule asks about decides whose rows a caller has, so its rows shape
 *  answers by declaration. */
function asksOf(ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): AskedRow[] {
  // A question about a base is one about the rows of everything below it.
  const gated = new Set(
    contexts.flatMap((c) =>
      c.aggregates
        .filter((a) =>
          c.aggregates.some(
            (row) =>
              (row === a || basesOf(row, c.aggregates).includes(a)) &&
              gatesOn(row, c.policyReadGates, c).length > 0,
          ),
        )
        .map((a) => `${c.name}.${a.name}`),
    ),
  );
  for (const key of aggregatesAskedByScopes(contexts)) gated.delete(key);
  const out: AskedRow[] = [];
  const ask = (about: string, e: ExprIR): void => {
    if (e.kind === "paren" && e.exposed) return;
    if (e.kind === "exists" && gated.has(quantifiedKey(e, ctx.name))) {
      const terms = conjuncts(e.where).flatMap((c) => comparedColumn(c, e.binding));
      const equal = terms.flatMap((t) => (t.about ? [{ asked: t.asked, about: t.about }] : []));
      const sent = terms.flatMap((t) => (t.about ? [] : [t.asked]));
      if (terms.length > 0) out.push({ asked: e.aggregate, about, equal, sent });
    }
    walkExprChildren(e, { expr: (x) => ask(about, x) });
  };
  for (const c of ctx.criteria) if (c.targetType.kind === "entity") ask(c.targetType.name, c.body);
  for (const r of ctx.retrievals)
    if (r.targetType.kind === "entity") ask(r.targetType.name, r.where);
  return out;
}

function conjuncts(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return conjuncts(e.inner);
  return e.kind === "binary" && e.op === "&&" ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
}

/** `<binding>.<column> == this.<column>`, or `== <parameter>` (then without
 *  `about`), either way round. */
function comparedColumn(
  e: ExprIR,
  binding: string,
): { readonly asked: string; readonly about?: string }[] {
  if (e.kind !== "binary" || e.op !== "==") return [];
  const asked = (x: ExprIR): string | undefined =>
    x.kind === "member" && x.receiver.kind === "ref" && x.receiver.name === binding
      ? columnOf({ name: x.member, type: x.memberType })
      : undefined;
  const about = (x: ExprIR): string | undefined => {
    if (x.kind === "member" && x.receiver.kind === "this")
      return columnOf({ name: x.member, type: x.memberType });
    if (x.kind === "id") return "id";
    return x.kind === "ref" && x.refKind === "this-prop" && x.type
      ? columnOf({ name: x.name, type: x.type })
      : undefined;
  };
  for (const [l, r] of [
    [e.left, e.right],
    [e.right, e.left],
  ] as const) {
    const [a, b] = [asked(l), about(r)];
    if (a !== undefined && b !== undefined) return [{ asked: a, about: b }];
    if (a !== undefined && r.kind === "ref" && r.refKind === "param") return [{ asked: a }];
  }
  return [];
}

/** The bases `agg` extends, nearest first. */
function basesOf(agg: AggregateIR, pool: readonly AggregateIR[]): AggregateIR[] {
  const out: AggregateIR[] = [];
  let at: AggregateIR | undefined = agg;
  while (at && (at === agg || !out.includes(at))) {
    if (at !== agg) out.push(at);
    const base: string | undefined = at.extendsAggregate;
    at = pool.find((a) => a.name === base);
  }
  return out;
}

/** The gates of the `policy` lines that hold for `agg`: a line on a base holds
 *  for every aggregate below it, beside the aggregate's own.  Worked out from
 *  the declarations here, not asked of the compiler's own answer
 *  (`policy-lines.ts`), which is what the sweep has to be able to contradict. */
function gatesOn(
  agg: AggregateIR,
  lines: readonly { aggregate: string; gate: ExprIR }[],
  ctx: BoundedContextIR,
): ExprIR[] {
  const names = [agg, ...basesOf(agg, ctx.aggregates)].map((a) => a.name);
  return lines.filter((g) => names.includes(g.aggregate)).map((g) => g.gate);
}

/** The table an aggregate's rows live in: its own, or the topmost base's when
 *  the hierarchy declares one shared table. */
function tableOf(agg: AggregateIR, pool: readonly AggregateIR[]): string {
  const root = basesOf(agg, pool).at(-1) ?? agg;
  const layout = agg.inheritanceUsing ?? root.inheritanceUsing ?? DEFAULT_LAYOUT;
  const shared = root !== agg && root.isAbstract && layout === "sharedTable";
  return tableNameFor(shared ? root.name : agg.name);
}

/** What `inheritanceUsing` means when nobody writes it. */
const DEFAULT_LAYOUT: InheritanceLayout = "sharedTable";

function ownershipOf(sys: SystemIR, context: string, agg: AggregateIR): RowOwnership {
  if (!sys.tenancy) return "shared";
  const stance = classifyTenantStance(agg, context, sys);
  if (stance === "registry") return "registry";
  if (stance !== "tenantOwned") return "shared";
  return "tenant";
}

function sharesOf(ctx: BoundedContextIR, agg: AggregateIR): RowShares | undefined {
  const rules = ctx.policyRowRules.filter((r) => r.aggregate === agg.name);
  if (rules.length === 0) return undefined;
  const where = (access: "read" | "write") =>
    rules.filter((r) => r.access === access).map((r) => r.where);
  return { read: where("read"), write: where("write") };
}

function crossTenantOf(ctx: BoundedContextIR, agg: AggregateIR): CrossTenant | undefined {
  const when = (levels: BoundedContextIR["policyReadLevels" | "policyWriteLevels"]) =>
    levels
      .filter((l) => l.aggregate === agg.name && l.level === "crossTenant")
      .map((l) => l.when ?? EVERY_CALLER);
  const found = { read: when(ctx.policyReadLevels), write: when(ctx.policyWriteLevels) };
  return found.read.length + found.write.length > 0 ? found : undefined;
}

function reachOf(ctx: BoundedContextIR, agg: AggregateIR): RowReach | undefined {
  const levels = (access: "read" | "write"): readonly RowLevel[] | undefined => {
    const denied = ctx.policyDenies.filter((d) => d.access === access).map((d) => d.aggregate);
    if ([agg, ...basesOf(agg, ctx.aggregates)].some((a) => denied.includes(a.name))) return [];
    const found = (access === "read" ? ctx.policyReadLevels : ctx.policyWriteLevels).filter(
      (l) => l.aggregate === agg.name && l.level !== "crossTenant",
    );
    if (found.length === 0) return undefined;
    return found.map((l) => ({
      own: l.level === "own",
      ...(l.when ? { when: l.when } : {}),
      ...(l.where ? { where: l.where } : {}),
    }));
  };
  const [read, write] = [levels("read"), levels("write")];
  return read || write ? { ...(read ? { read } : {}), ...(write ? { write } : {}) } : undefined;
}

const EVERY_CALLER: ExprIR = { kind: "literal", lit: "bool", value: "true" };

function workflowTable(sys: SystemIR, ctx: BoundedContextIR, wf: WorkflowIR): TableFacts {
  // A run belongs to the tenant that started it.  One a shared event may start
  // has no tenant, and only the header gate decides who reads it.
  const declared = eventsByKey(sys.subdomains.flatMap((s) => s.contexts));
  const events = wf.creates.flatMap((c) => {
    if (c.triggerKind !== "event" || !c.eventRef) return [];
    const heard = { event: c.eventRef, eventContext: c.eventContext };
    return declared.get(heardKey(heard, ctx.name)) ?? [];
  });
  const owned = sys.tenancy !== undefined && events.every((e) => eventOrg(sys, e) === "org");
  return {
    owner: `workflow ${wf.name}`,
    table: workflowStateTableName(wf.name),
    segment: snake(wf.name),
    ownership: owned ? "tenant" : "shared",
    ...(events.length > 0 || wf.subscriptions.length > 0 ? { byEvents: true as const } : {}),
    read: declaredInstanceReadGates(wf),
    hidden: hiddenColumns(wf.stateFields, sys, ctx.valueObjects),
    columns: columnsOf(wf.stateFields ?? []),
    texts: textsOf(wf.stateFields ?? []),
  };
}

const columnsOf = (fields: readonly FieldIR[]): Record<string, string> =>
  Object.fromEntries(fields.map((f) => [f.name, columnOf(f)]));

const textsOf = (fields: readonly FieldIR[]): string[] =>
  fields.flatMap((f) => {
    const t = f.type.kind === "optional" ? f.type.inner : f.type;
    return t.kind === "primitive" && t.name === "string" ? [columnOf(f)] : [];
  });

/** A folded projection's rows belong to the tenant whose events they fold.  An
 *  event no context declares counts as a tenant's. */
function foldTable(
  sys: SystemIR,
  contexts: readonly BoundedContextIR[],
  ctx: BoundedContextIR,
  p: ProjectionIR,
): TableFacts {
  const declared = eventsByKey(sys.subdomains.flatMap((s) => s.contexts));
  const orgless = p.handlers.every((h) => {
    const e = declared.get(heardKey(h, ctx.name));
    return e !== undefined && eventOrg(sys, e) === "none";
  });
  return {
    owner: `projection ${p.name}`,
    table: tableNameFor(p.name),
    segment: snake(p.name),
    ownership: sys.tenancy && !orgless ? "tenant" : "shared",
    byEvents: true,
    read: declaredProjectionReadGates(p),
    hidden: hiddenColumns(
      p.stateFields,
      sys,
      contexts.flatMap((c) => c.valueObjects),
    ),
    columns: columnsOf(p.stateFields),
    texts: textsOf(p.stateFields),
  };
}

/** Who the model lets read the recorded changes of `agg`'s rows. */
function trailOf(ctx: BoundedContextIR, agg: AggregateIR): readonly ExprIR[] | undefined {
  const lines = ctx.policyReadGates.filter((g) => g.aggregate === AUDIT_ENTRY_AGGREGATE);
  return lines.length > 0 && hasObservers(agg) ? lines.map((g) => g.gate) : undefined;
}

/** The fields some caller may not read.  The tenant field `tenantOwned` adds is
 *  not one of them: it holds the tenant, which its own callers know. */
function hiddenColumns(
  fields: readonly FieldIR[],
  sys: SystemIR,
  valueObjects: readonly ValueObjectIR[],
  tenant?: FieldIR,
): HiddenColumn[] {
  return fields.flatMap((f) => {
    if (sys.tenancy && f === tenant) return [];
    const never = f.access === "secret" || f.access === "internal";
    const seenWhen = fieldMask(f);
    if (!never && !seenWhen) return voHiddenColumns(f.name, f.type, valueObjects);
    const scalar = markerScalar(f.type);
    return [
      {
        field: f.name,
        column: columnOf(f),
        ...(never || !seenWhen ? {} : { unless: seenWhen }),
        ...(scalar ? { scalar } : {}),
      },
    ];
  });
}

/** The `internal` / `secret` members of a value object the row stores flat:
 *  one column each, `<field>_<member>`. */
function voHiddenColumns(
  path: string,
  t: TypeIR,
  valueObjects: readonly ValueObjectIR[],
): HiddenColumn[] {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "valueobject") return [];
  const vo = valueObjects.find((v) => v.name === inner.name);
  return (vo?.fields ?? []).flatMap((m) => {
    const at = `${path}.${m.name}`;
    if (m.access !== "secret" && m.access !== "internal") {
      return voHiddenColumns(at, m.type, valueObjects);
    }
    const scalar = markerScalar(m.type);
    return [
      {
        field: at,
        column: leafColumn(path.split(".").map(valueColumn).join("_"), m),
        member: true as const,
        ...(scalar ? { scalar } : {}),
      },
    ];
  });
}

function markerScalar(t: TypeIR): HiddenColumn["scalar"] {
  const b = t.kind === "optional" ? t.inner : t;
  if (b.kind !== "primitive") return undefined;
  if (b.name === "string") return "string";
  if (b.name === "int" || b.name === "long") return "integer";
  if (b.name === "decimal" || b.name === "money") return "decimal";
  return undefined;
}

function writeGates(ctx: BoundedContextIR, agg: AggregateIR): WriteGates {
  const write = gatesOn(agg, ctx.policyWriteGates, ctx);
  const read = gatesOn(agg, ctx.policyReadGates, ctx);
  const ways = (ops: readonly OperationIR[], also: readonly ExprIR[]) =>
    ops.map((o) => [...also, ...requiresOf(o.statements)]);
  return {
    insert: ways(agg.creates, write),
    // A write that addresses a row passes the row's read gate first.
    update: ways(agg.operations, [...write, ...read]),
    delete: ways(agg.destroys, write),
  };
}

/** The {@link FieldWays} of the aggregate's own row, or of its part `part`. */
function fieldWays(agg: AggregateIR, part?: string): FieldWays {
  const out: Record<string, ExprIR[][]> = {};
  if (agg.persistedAs === "eventLog" || agg.operations.some((o) => o.extern)) return out;
  const stamped = new Set(
    part === undefined
      ? (agg.contextStamps ?? []).flatMap((s) => s.assignments.map((a) => a.field))
      : [],
  );
  for (const op of [...agg.operations, ...agg.parts.flatMap((p) => p.operations)]) {
    const written = new Set<string>();
    for (const s of op.statements)
      walkStmtsDeep(s, (n) => {
        if (!("target" in n) || typeof n.target !== "object") return;
        const { into, segments } = n.target;
        if (into?.part !== part) return;
        written.add(into ? into.member : segments[0]!);
      });
    const gates = requiresOf(op.statements).filter((g) => !readsCall(g));
    for (const f of written) if (!stamped.has(f)) out[f] = [...(out[f] ?? []), gates];
  }
  return out;
}

const OF_THE_CALL: ReadonlySet<ExprIR["kind"]> = new Set(["this", "id", "call"]);

/** Whether `e` reads the row or a parameter. */
function readsCall(e: ExprIR): boolean {
  let reads = false;
  walkExprDeep(e, (n) => {
    reads ||= n.kind === "ref" ? /^(param|this-)/.test(n.refKind) : OF_THE_CALL.has(n.kind);
  });
  return reads;
}

const gated = (w: WriteGates) =>
  [...w.insert, ...w.update, ...w.delete].some((way) => way.length > 0);

/** The body's own top-level `requires`.  A gate a mask or an operation it calls puts on
 *  the operation is not a gate of its own. */
function requiresOf(
  stmts: readonly { readonly kind: string; readonly expr?: unknown; readonly maskOf?: unknown }[],
): ExprIR[] {
  return stmts.flatMap((s) =>
    s.kind === "requires" && !("maskWriteOf" in s) && !("maskLookup" in s) && !("calledOp" in s)
      ? [s.expr as ExprIR]
      : [],
  );
}

/** The aggregates of `ctx` an event-driven body of `contexts` names, itself or
 *  through the handlers of the commands it sends: those run for the system
 *  principal too.  Over-approximate on purpose: a wrong exclusion is listed in
 *  `notJudged`, a missed one would report the system principal's own write as a
 *  caller's. */
function writtenByEvents(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): Set<string> {
  return writtenFrom(ctx, contexts, (from) =>
    from.workflows.flatMap((w) => [
      ...w.subscriptions.map((s) => s.statements),
      ...w.creates.filter((c) => c.triggerKind === "event").map((c) => c.statements),
    ]),
  );
}

/** The aggregates of `ctx` a `with currentUser = …` block of `contexts` names, in the same
 *  way: there an operation judges the block's principal, not the caller. */
function writtenAsOther(ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): Set<string> {
  return writtenFrom(ctx, contexts, (from) => {
    const blocks: (readonly WorkflowStmtIR[])[] = [];
    for (const { statements } of [
      ...from.commandHandlers,
      ...from.queryHandlers,
      ...from.workflows.flatMap((w) => [...w.creates, ...w.subscriptions]),
    ])
      for (const top of statements)
        walkWorkflowStmtsDeep(top, (st) => {
          if (st.kind === "with-user") blocks.push(st.body);
        });
    return blocks;
  });
}

/** The aggregates of `ctx` the bodies `startOf` picks in each context name, or a handler of
 *  what they send. */
function writtenFrom(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  startOf: (from: BoundedContextIR) => readonly (readonly WorkflowStmtIR[])[],
): Set<string> {
  const written = new Set<string>();
  for (const from of contexts) {
    const bodies = startOf(from).map((statements) => ({ host: from, statements }));
    const seen = new Set(bodies.map((b) => b.statements));
    // `bodies` grows while it is walked: a sent handler's own sends count too.
    for (const { host, statements } of bodies) {
      if (host.name === ctx.name) {
        const text = JSON.stringify(statements);
        for (const a of ctx.aggregates) if (text.includes(`"${a.name}"`)) written.add(a.name);
      }
      for (const top of statements)
        walkWorkflowStmtsDeep(top, (st) => {
          if (st.kind !== "send") return;
          const target = contexts.find((c) => c.name === st.context);
          for (const caught of target ? bodiesTaking(st.record, target) : []) {
            if (seen.has(caught)) continue;
            seen.add(caught);
            bodies.push({ host: target!, statements: caught });
          }
        });
    }
  }
  return written;
}

/** The handler and workflow-start bodies of `ctx` whose parameter is the record
 *  `name`, or whose own name is it (a handler written with plain parameters). */
function bodiesTaking(name: string, ctx: BoundedContextIR): (readonly WorkflowStmtIR[])[] {
  const takes = (params: readonly { readonly type: TypeIR }[]) =>
    params.some((p) => p.type.kind === "entity" && p.type.name === name);
  return [
    ...ctx.commandHandlers.filter((h) => h.name === name || takes(h.params)),
    ...ctx.workflows.flatMap((w) => w.creates.filter((c) => takes(c.params))),
  ].map((body) => body.statements);
}

function userField(f: FieldIR): UserField {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  const kind =
    t.kind === "array"
      ? "list"
      : t.kind === "id"
        ? "guid"
        : t.kind === "primitive" && t.name === "guid"
          ? "guid"
          : t.kind === "primitive" && t.name === "bool"
            ? "bool"
            : t.kind === "primitive" && ["int", "long", "decimal"].includes(t.name)
              ? "number"
              : "string";
  return { name: f.name, kind, optional: f.optional || f.type.kind === "optional" };
}
