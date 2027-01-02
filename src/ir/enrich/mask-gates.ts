// Phase ⑥ — the gates a `mask unless` field, or an aggregate's read gate, puts
// on others.
//
// Three things a caller does would tell them a hidden value, or change it,
// with no value of the field in the answer:
//
//   - a read whose `where` or `sort:` depends on the field answers it by which
//     rows come back, and in what order (`applyMaskReadGates`), a query-time
//     projection's `where` and `group by` included;
//   - an operation, create or destroy whose `requires` or `when` looks a row up
//     with an `exists` over the field answers the lookup by whether it is
//     refused (`withLookupGates`);
//   - an operation that puts the caller's own value into the field changes what
//     they may not read (`applyMaskWriteGates`).
//
// A fourth is a read whose `where` asks whether a row of another aggregate
// `exists`: which rows come back tells what is in rows the caller may not read,
// so the read inherits that aggregate's `policy { read … }` gate.  Only a read
// the caller is answered with: a refused command tells no more than a refusal.
//
// Each inherits the mask predicate as a `requires`.  The predicate reads only
// `currentUser` (`loom.field-mask-not-current-user`), never the row or what the
// caller sent, so a right guess and a wrong one get the same answer.
//
// The predicates that pick the rows of every read, a capability filter and a
// policy rule, are the author's: one that compares a masked field is refused
// where it is written (`src/ir/plan/row-predicate-masks.ts`).
//
// What a value was computed from is the label flow's answer (`mask-flow.ts`).

import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  CriterionIR,
  DomainServiceIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  ExprIR,
  FindIR,
  OperationIR,
  PolicyReadGateIR,
  ProjectionIR,
  QueryHandlerIR,
  RepositoryIR,
  RetrievalIR,
  SortTermIR,
  StmtIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import {
  type LoweredFindIR,
  loweredAggregate,
  loweredFind,
  loweredProjectionQuery,
} from "../types/lowered.js";
import { selectedValue } from "../types/projection.js";
import { canonicalDestroy, factoryCreate } from "../util/canonical-lifecycle.js";
import { caughtRecord } from "../util/caught-record.js";
import { quantifiedKey } from "../util/home-of.js";
import { inAppExists } from "../util/in-app-exists.js";
import { fieldMask } from "../util/mask-of.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { rowReadGateLines } from "../util/policy-lines.js";
import type { ClaimReading } from "../util/row-scope.js";
import { stampEventsFor } from "../util/stamped-fields.js";
import {
  mapWorkflowBlocks,
  walkExprChildren,
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtOwnExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import {
  bareOwner,
  callerWrites,
  entityNameOf,
  exprKey,
  type FieldRef,
  type FlowScope,
  type Label,
  labelOf,
  ofEvent,
  partMemberKey,
  placedOwner,
  type ReadCall,
  type RequestBody,
  type RequestWrite,
  type RowsRead,
  requestWrites,
  revealing,
  type WriteNames,
  writeSites,
} from "./mask-flow.js";
import { admits } from "./mask-held.js";
import {
  allMaskPredicates,
  carriesFieldMask,
  conjoinPredicates,
  flowScope,
} from "./mask-members.js";
import { applyHandlerProjectionReadGates } from "./policy-read-gates.js";
import { type ProjectionReadMasks, projectionReadMasks } from "./projection-read-masks.js";

/** The rows a predicate can reach: its own context's, and through an `exists` those of
 *  any other context of the system. */
interface Rows {
  /** The aggregate a name without a context means. */
  readonly byName: ReadonlyMap<string, AggregateIR>;
  readonly byContext: ReadonlyMap<string, readonly AggregateIR[]>;
}

/** The label scope of a predicate over `agg`: a name it reads off another
 *  aggregate's row, or a contained part of one, is resolved in `rows`. */
function rowScope(agg: AggregateIR, rows: Rows): FlowScope {
  const own = flowScope(agg, allMaskPredicates(agg));
  const holder = (name: string | undefined): AggregateIR | undefined => {
    if (name === undefined || agg.parts.some((p) => p.name === name)) return undefined;
    const placed = placedOwner(name);
    const pool = placed ? rows.byContext.get(placed.context) : [...rows.byName.values()];
    const bare = placed?.name ?? name;
    return (
      pool?.find((a) => a.name === bare) ?? pool?.find((a) => a.parts.some((p) => p.name === bare))
    );
  };
  const seenFrom = (name: string, at: AggregateIR): string | undefined =>
    bareOwner(name) === at.name ? undefined : name;
  return {
    memberLabel(owner, member) {
      const at = holder(owner);
      if (!at) return own.memberLabel(owner, member);
      return flowScope(at, allMaskPredicates(at)).memberLabel(seenFrom(owner!, at), member);
    },
    functionOf(owner, name) {
      const at = holder(owner);
      return at
        ? flowScope(at, new Map()).functionOf(seenFrom(owner!, at), name)
        : own.functionOf(owner, name);
    },
  };
}

/** The member a `sort:` term orders by: one of the row, or of a contained part the path
 *  steps into (`lines[].cost`). */
function sortedField(agg: AggregateIR, term: SortTermIR): FieldRef | undefined {
  let owner: AggregateIR | EntityPartIR = agg;
  for (const [i, { name }] of term.path.entries()) {
    const held: string | undefined = owner.contains.find((c) => c.name === name)?.partName;
    const part: EntityPartIR | undefined = agg.parts.find((p) => p.name === held);
    if (!part || i === term.path.length - 1) {
      return { owner: owner.name, field: name };
    }
    owner = part;
  }
  return undefined;
}

/** The same as the mask table keys it. */
function sortedMember(agg: AggregateIR, term: SortTermIR): string {
  const at = sortedField(agg, term);
  if (!at) return "";
  return at.owner === agg.name ? at.field : partMemberKey(at.owner, at.field);
}

/** The predicate a read of `agg` must inherit, or undefined: the conjunction
 *  of the mask predicates of every masked member its `where` (a find /
 *  criterion / retrieval predicate) or its `sort:` reads.  Ordering by a hidden
 *  value discloses it through row order as surely as filtering on it does.  A
 *  predicate every read runs under compares none unless it says so
 *  (`src/ir/plan/row-predicate-masks.ts`). */
function readMaskOf(
  agg: AggregateIR,
  rows: Rows,
  where: ExprIR | undefined,
  sort?: readonly SortTermIR[],
): ExprIR | undefined {
  const read: ExprIR[] = revealing(labelOf(where, rowScope(agg, rows)));
  const masks = allMaskPredicates(agg);
  for (const term of sort ?? []) {
    const mask = masks.get(sortedMember(agg, term));
    if (mask) read.push(mask);
  }
  return conjoinPredicates(read);
}

// ── Write sinks ──────────────────────────────────────────────────────────────
//
// The gate is the mask predicate ALONE — never a comparison against the stored
// value: `requires <value> == this.<f> || <mask>` would answer 204 for a
// correct guess and 403 for a wrong one, an oracle on the hidden value one
// guess at a time.
//
// `patch(…)` writes a field only when the request carries its key (RS-47), so the
// route evaluates the gate only then (`maskWritePresenceParam`, op-gates): a patch
// that leaves the masked key out keeps the stored value and passes.  A field the body
// writes another way too, and every field of another operation, is always written, so
// the mask is required outright.

/** A masked field an operation writes what the caller sent into. */
interface MaskWrite {
  /** The member as `maskWriteOf` names it: the field name on the root,
   *  `<Part>.<field>` (`partMemberKey`) on a contained part. */
  key: string;
  /** The declaring entity's name, for the gate's 403 detail. */
  owner: string;
  field: string;
  mask: ExprIR;
}

/** The masked fields `op` writes what its caller sent into, wherever the
 *  assignment is: in its own body, in an operation it calls, or in the fold of
 *  an event it raises.  A part put in the place of another writes its fields as an
 *  assignment to each would, the first time too: nothing here tells whether one is
 *  stored.  A new row, or a part added to a list, is not such a write: there is no stored
 *  value to overwrite, and whoever adds it chose it. */
function maskWrites(agg: AggregateIR, op: OperationIR, names: WriteNames): MaskWrite[] {
  const out: MaskWrite[] = [];
  for (const { owner, field } of callerWrites(op, agg.name, agg.appliers, names)) {
    const declared = entityIn(agg)(owner)?.fields.find((f) => f.name === field);
    const mask = declared && fieldMask(declared);
    const key = owner === agg.name ? field : partMemberKey(owner, field);
    if (mask && !out.some((w) => w.key === key)) out.push({ key, owner, field, mask });
  }
  return out;
}

/** What the bodies of a context are looked up in: its aggregates by name, and its domain
 *  services. */
type Bodies = Pick<BoundedContextIR, "name" | "aggregates"> &
  Partial<
    Pick<
      BoundedContextIR,
      "domainServices" | "workflows" | "repositories" | "criteria" | "retrievals" | "projections"
    >
  >;

/** What decides the rows of `read`, a read a body of `ctx` makes: the criterion, retrieval or
 *  find it names, and the filters every read of the aggregate runs under. */
export function rowsRead(ctx: Bodies, read: ReadCall): RowsRead | undefined {
  const partsOf = (name: string): string[] => [
    name,
    ...(ctx.aggregates.find((a) => a.name === name)?.parts.map((p) => p.name) ?? []),
  ];
  const nothing = { picks: [], tests: [], sorted: [], over: [], whole: [] };
  if ("trail" in read) return { ...nothing, owner: read.trail, whole: partsOf(read.trail) };
  if ("workflow" in read) return { ...nothing, owner: read.workflow, whole: [read.workflow] };
  if ("projection" in read) {
    const p = ctx.projections?.find((x) => x.name === read.projection);
    if (!p) return undefined;
    const { source, sourceContext, filter, groupBy, selects, joins = [] } = p.query ?? {};
    // Another context's rows go by their context too: what is written here is not in them.
    const placed = (name: string, context: string | undefined) =>
      context === undefined || context === ctx.name ? name : `${context}.${name}`;
    const tests = [
      ...(filter ? [filter] : []),
      ...(groupBy ?? []),
      ...(selects ?? []).map(selectedValue),
      ...joins.map((j) => j.idRef),
    ];
    const from = source === undefined ? undefined : rowsRead(ctx, { projection: source });
    const own = source === undefined ? undefined : placed(source, sourceContext);
    const over = [
      ...(own === undefined ? [] : [own]),
      ...joins.map((j) => placed(j.aggregate, j.context)),
    ];
    const filters = over.flatMap((name) => ctx.aggregates.filter((a) => a.name === name));
    const counts = (selects ?? []).some((s) => s.aggregate !== undefined);
    return {
      owner: own ?? p.name,
      picks: filter ? [filter] : [],
      ...(counts ? { counts } : {}),
      tests: [
        ...tests,
        ...filters.flatMap((a) => loweredAggregate(a).contextFilters ?? []),
        ...(from?.tests ?? []),
      ],
      sorted: [],
      over: [...over, ...tests.flatMap(asked), ...(from?.over ?? [])],
      whole: [...p.handlers.map((h) => ofEvent(h.event)), ...(from?.whole ?? [])],
    };
  }
  const agg = ctx.aggregates.find((a) => a.name === read.aggregate);
  if (!agg) return undefined;
  const find = ctx.repositories
    ?.find((r) => r.name === read.repository)
    ?.finds.find((f) => f.name === read.find);
  const retrieval = ctx.retrievals?.find((r) => r.name === read.retrieval);
  const criterion = ctx.criteria?.find((c) => c.name === read.criterion);
  const tests = [
    criterion?.body,
    retrieval?.where,
    find?.filter,
    ...(loweredAggregate(agg).contextFilters ?? []),
  ].filter((e) => e !== undefined);
  const sort = [...(read.sort ?? []), ...(retrieval?.sort ?? []), ...(find?.defaultSort ?? [])];
  return {
    ...nothing,
    owner: agg.name,
    picks: tests,
    tests,
    sorted: sort.flatMap((t) => sortedField(agg, t) ?? []),
    over: [agg.name, ...tests.flatMap(asked)],
  };
}

/** The aggregates `e` asks for a row of. */
function asked(e: ExprIR): string[] {
  const out: string[] = [];
  walkExprDeep(e, (n) => {
    if (n.kind === "exists")
      out.push(n.context === undefined ? n.aggregate : quantifiedKey(n, n.context));
  });
  return out;
}

/** What a write into a row of `ctx` is looked up in. */
function writeNames(ctx: Bodies, claims?: ClaimReading): WriteNames {
  const { aggregates, domainServices, workflows } = ctx;
  const byName = new Map(aggregates.map((a) => [a.name, a] as const));
  // A part belongs to one aggregate of its context.
  const home = (name: string): AggregateIR | undefined =>
    byName.get(name) ?? aggregates.find((a) => a.parts.some((p) => p.name === name));
  const entity = (name: string | undefined) => {
    const agg = name === undefined ? undefined : home(name);
    return agg && entityIn(agg)(name);
  };
  return {
    ...(claims ? { claims } : {}),
    functionOf: (owner, name) => entity(owner)?.functions.find((fn) => fn.name === name),
    operationOf: (owner, name) => {
      const agg = byName.get(owner);
      const part = agg ? undefined : home(owner)?.parts.find((p) => p.name === owner);
      const declared = agg ? [...agg.operations, ...agg.destroys] : (part?.operations ?? []);
      return declared.find((o) => o.name === name);
    },
    createOf: (owner) => factoryCreate(byName.get(owner)),
    destroyOf: (owner) => canonicalDestroy(byName.get(owner)) ?? undefined,
    partOf: (owner, member) =>
      entity(owner)?.contains.find((c) => c.name === member)?.partName ??
      entityNameOf(entity(owner)?.fields.find((f) => f.name === member)?.type),
    fieldsOfPart: (part) => {
      const agg = home(part);
      return agg ? fieldsOfPart(agg, part) : [];
    },
    derivedOf: (owner, member) => entity(owner)?.derived.find((d) => d.name === member)?.expr,
    serviceOf: (service, op) =>
      domainServices?.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    workflowFunctionOf: (workflow, name) =>
      workflows?.find((w) => w.name === workflow)?.functions?.find((f) => f.name === name),
    readOf: (read) => rowsRead(ctx, read),
    stampsOf: (owner) =>
      (byName.get(owner)?.contextStamps ?? [])
        .filter((s) => stampEventsFor("update").includes(s.event))
        .flatMap((s) => s.assignments),
  };
}

/** The root or part of `agg` a name stands for; no name is the root. */
const entityIn = (agg: AggregateIR) => (name: string | undefined) =>
  name === undefined || name === agg.name ? agg : agg.parts.find((p) => p.name === name);

/** What a write into a part of `agg` is looked up in. */
export const partNames = (agg: AggregateIR): Pick<WriteNames, "fieldsOfPart" | "derivedOf"> => ({
  fieldsOfPart: (part) => fieldsOfPart(agg, part),
  derivedOf: (owner, member) => entityIn(agg)(owner)?.derived.find((d) => d.name === member)?.expr,
});

/** The fields of the part `name`, and of the parts inside it.  `around` ends a cycle, which
 *  `loom.containment-cycle` refuses. */
function fieldsOfPart(agg: AggregateIR, name: string, around: readonly string[] = []): FieldRef[] {
  const part = agg.parts.find((p) => p.name === name);
  if (!part || around.includes(name)) return [];
  return [
    ...part.fields.map((f) => ({ owner: name, field: f.name })),
    ...part.contains.flatMap((c) => fieldsOfPart(agg, c.partName, [...around, name])),
  ];
}

/** The fields of the row a merge-patch update writes only when the body carries them:
 *  those that no statement but the copy of their own parameter writes, in the body, in
 *  what it calls or in a stamp. */
function writtenIfSent(agg: AggregateIR, op: OperationIR, names: WriteNames): ReadonlySet<string> {
  if (!isMergePatchUpdate(op)) return new Set();
  const sites = writeSites(op, agg.name, agg.appliers, names);
  if (!sites) return new Set();
  const stamped = new Set(
    agg.contextStamps
      .filter((s) => stampEventsFor("update").includes(s.event))
      .flatMap((s) => s.assignments.map((a) => a.field)),
  );
  const copies = (name: string, s: StmtIR | undefined): boolean =>
    s?.kind === "assign" &&
    s.target.segments.length === 1 &&
    !s.target.into &&
    s.value.kind === "ref" &&
    s.value.refKind === "param" &&
    s.value.name === name;
  return new Set(
    op.params
      .map((p) => p.name)
      .filter(
        (name) =>
          !stamped.has(name) &&
          sites
            .get(partMemberKey(agg.name, name))
            ?.every((w) => w.at === undefined && copies(name, w.stmt)),
      ),
  );
}

const writeGateSource = (owner: string, field: string): string =>
  `mask unless — only a caller who can read ${owner}.${field} may change it`;

/** Prepend each mask write gate to its operation — after the operation's own
 *  leading `requires` run, so it hoists with them.  A private operation has no
 *  route to gate: the operation that calls it carries the gate.  The one of `n.patch(cmd)`
 *  is called by a handler alone, so it carries its own.  Idempotent: an
 *  operation already carrying the gate is left alone. */
export function applyMaskWriteGates<A extends AggregateIR>(
  agg: A,
  bodies: Omit<Bodies, "aggregates">,
): A {
  if (!carriesFieldMask(agg)) return agg;
  const names = writeNames({ ...bodies, aggregates: [agg] });
  let changed = false;
  const operations = agg.operations.map((op) => {
    if (op.visibility === "private" && !op.patch) return op;
    const fresh = maskWrites(agg, op, names).filter(
      (w) => !op.statements.some((st) => st.kind === "requires" && st.maskWriteOf === w.key),
    );
    if (fresh.length === 0) return op;
    changed = true;
    let lead = 0;
    while (lead < op.statements.length && op.statements[lead]!.kind === "requires") lead++;
    const ifSent = writtenIfSent(agg, op, names);
    const gates: StmtIR[] = fresh.map((w) => ({
      kind: "requires",
      expr: structuredClone(w.mask),
      source: writeGateSource(w.owner, w.field),
      maskWriteOf: w.key,
      ...(ifSent.has(w.key) ? { maskWriteIfSent: true as const } : {}),
    }));
    return {
      ...op,
      statements: [...op.statements.slice(0, lead), ...gates, ...op.statements.slice(lead)],
    };
  });
  return changed ? { ...agg, operations } : agg;
}

const appliersIn = (ctx: Bodies) => (name: string) =>
  ctx.aggregates.find((a) => a.name === name)?.appliers ?? [];

/** A masked field a request writes, with the mask its caller is not held to there. */
interface OwedWrite {
  /** As `maskWriteOf` names it. */
  key: string;
  write: RequestWrite;
  mask: ExprIR;
}

/** The masked fields that what `body` calls writes something the caller sent into, and that
 *  no call is gated for by itself.  `reached` are the contexts it may send to. */
const owedWrites = (
  body: RequestBody,
  owner: string | undefined,
  ctx: Bodies,
  names: WriteNames,
  reached: readonly Bodies[],
): OwedWrite[] => {
  const entities = reached.flatMap((c) => c.aggregates.flatMap((a) => [a, ...a.parts]));
  return requestWrites(body, owner, appliersIn(ctx), names).flatMap((write) => {
    // The write names its row alone: of several contexts that declare it, each mask counts.
    const declared = entities
      .filter((e) => e.name === write.owner)
      .flatMap((e) => e.fields.filter((f) => f.name === write.field));
    const mask = conjoinPredicates(declared.flatMap((f) => fieldMask(f) ?? []));
    if (!mask || admits(write.held, mask, names.claims)) return [];
    return [{ key: partMemberKey(write.owner, write.field), write, mask }];
  });
};

/** `body`, a handler or a workflow `create` of `ctx`, with the write gate of each masked
 *  field that what it calls writes something the caller sent into, and that no call is
 *  gated for by itself: one request is one body, however many operations it is made of.  The
 *  gate leads the body, or the block for another principal the write stands in, where that
 *  principal passes it.  `reached` are the contexts it may send to.  Idempotent. */
function withRequestGates<B extends RequestBody & { statements: WorkflowStmtIR[] }>(
  body: B,
  owner: string | undefined,
  ctx: Bodies,
  names: WriteNames,
  reached: readonly Bodies[] = [ctx],
): B {
  const owed = new Map<WorkflowStmtIR | undefined, Map<string, WorkflowStmtIR>>();
  for (const { key, write, mask } of owedWrites(body, owner, ctx, names, reached)) {
    if (write.accepted) continue;
    const at = owed.get(write.block) ?? new Map<string, WorkflowStmtIR>();
    owed.set(write.block, at);
    at.set(key, {
      kind: "requires",
      expr: structuredClone(mask),
      source: writeGateSource(write.owner, write.field),
      maskWriteOf: key,
    });
  }
  if (owed.size === 0) return body;
  const gated = (stmts: WorkflowStmtIR[], gates: Map<string, WorkflowStmtIR> | undefined) => {
    if (!gates) return stmts;
    let lead = 0;
    while (stmts[lead]?.kind === "requires") lead++;
    const fresh = [...gates].filter(
      ([key]) => !stmts.some((s) => s.kind === "requires" && s.maskWriteOf === key),
    );
    return [...stmts.slice(0, lead), ...fresh.map(([, g]) => g), ...stmts.slice(lead)];
  };
  const inBlocks = (stmts: WorkflowStmtIR[]): WorkflowStmtIR[] =>
    stmts.map((s) => {
      const inner = mapWorkflowBlocks(s, inBlocks);
      return (inner.kind === "with-user" || inner.kind === "with-tenant") && owed.has(s)
        ? { ...inner, body: gated(inner.body, owed.get(s)) }
        : inner;
    });
  return { ...body, statements: gated(inBlocks(body.statements), owed.get(undefined)) };
}

/** What a workflow sends runs in its request, behind the gates of its own handler and under
 *  the names of the context that catches it. */
function caughtIn(
  homes: readonly { ctx: BoundedContextIR; names: WriteNames }[],
): WriteNames["caughtBy"] {
  const caughtBy: WriteNames["caughtBy"] = (context, record) => {
    const home = homes.find((h) => h.ctx.name === context);
    const body = home && caughtRecord(home.ctx, record);
    return (
      body && {
        body,
        names: { ...home.names, caughtBy },
        appliersOf: appliersIn(home.ctx),
      }
    );
  };
  return caughtBy;
}

/** Every `exposed(…)` in a body of `ctx` that lets the caller choose between calls that write
 *  a masked field, with the fields it is about: without it the request would be gated.
 *  `contexts` are the system's, gated already. */
export function acceptedChoices(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  claims: ClaimReading,
): Map<ExprIR, readonly string[]> {
  const out = new Map<ExprIR, readonly string[]>();
  if (![...ctx.commandHandlers, ...ctx.workflows.flatMap((w) => w.creates)].some(choosesExposed))
    return out;
  const homes = contexts.map((c) => ({ ctx: c, names: writeNames(c, claims) }));
  const caughtBy = caughtIn(homes);
  const look = (owed: readonly OwedWrite[]): void => {
    for (const { key, write } of owed)
      for (const e of write.accepted ?? []) out.set(e, [...new Set([...(out.get(e) ?? []), key])]);
  };
  for (const { ctx: c, names } of homes) {
    for (const h of c.commandHandlers) if (!h.extern) look(owedWrites(h, undefined, c, names, [c]));
    for (const w of c.workflows)
      for (const start of w.creates)
        if (start.triggerKind === "command")
          look(owedWrites(start, w.name, c, { ...names, caughtBy }, contexts));
  }
  return out;
}

/** Whether an `if` of `body` has an `exposed(…)` in its condition. */
function choosesExposed(body: RequestBody): boolean {
  let found = false;
  for (const st of body.statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "if")
        walkExprDeep(n.cond, (e) => {
          found ||= e.kind === "paren" && e.exposed === true;
        });
    });
  return found;
}

/** `w` with the request gates of each `create` a caller's own route runs.  One an event
 *  starts runs for the system principal. */
function withStartGates(
  w: WorkflowIR,
  ctx: Bodies,
  names: WriteNames,
  reached: readonly Bodies[],
): WorkflowIR {
  const gated = <B extends RequestBody & { statements: WorkflowStmtIR[] }>(body: B): B =>
    withRequestGates(body, w.name, ctx, names, reached);
  const creates = w.creates.map((c) => (c.triggerKind === "command" ? gated(c) : c));
  if (creates.every((c, i) => c === w.creates[i])) return w;
  const primary = w.creates.find((c) => c.name === null) ?? w.creates[0];
  const listed =
    primary?.triggerKind === "command"
      ? gated({ ...primary, statements: w.statements }).statements
      : w.statements;
  return { ...w, creates, statements: listed };
}

// ── Lookups of a gate ────────────────────────────────────────────────────────

/** What the `exists` lookups in `e`, a gate of `agg`, compare: the masked
 *  members, one label per lookup.  The gate's own row is not looked up, so
 *  `requires this.pin == p` is none.  `accept` is told of each `exposed(…)`
 *  around or inside a lookup, which asks for no gate. */
function lookupLabels(
  agg: AggregateIR,
  e: ExprIR | undefined,
  rows: Rows,
  accept: (exposed: ExprIR, label: Label) => void,
): Label[] {
  const out: Label[] = [];
  const visit = (n: ExprIR): void => {
    if (n.kind === "paren" && n.exposed) {
      const inner = lookupLabels(agg, n.inner, rows, accept);
      accept(n, new Map(inner.flatMap((l) => [...l])));
    } else if (n.kind === "exists") {
      out.push(labelOf(n, rowScope(agg, rows), accept));
    } else walkExprChildren(n, { expr: visit });
  };
  if (e) visit(e);
  return out;
}

/** Where only the gate matters, what an `exposed(…)` accepts is not asked. */
const GATES_ONLY = (): void => {};

/** The gates the application runs before the body of `op`. */
const gatesOf = (op: OperationIR): ExprIR[] => [
  ...(op.when ? [op.when] : []),
  ...op.statements.flatMap((s) => (s.kind === "requires" ? [s.expr] : [])),
];

/** The members of `agg` a caller reaches by a route of their own: only their
 *  gates may look a row up (`exists-reads.ts`). */
const routed = (agg: AggregateIR): OperationIR[] =>
  [...agg.creates, ...agg.operations, ...agg.destroys].filter((op) => op.visibility !== "private");

/** Every `exposed(…)` of a lookup in a gate of `ctx`, with the masked members it
 *  accepts. */
export function exposedLookups(
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  contexts: readonly Pick<BoundedContextIR, "name" | "aggregates">[],
): Map<ExprIR, readonly string[]> {
  const rows = rowsOf(contexts, ctx);
  const out = new Map<ExprIR, readonly string[]>();
  for (const agg of ctx.aggregates) {
    for (const op of routed(agg)) {
      for (const e of gatesOf(op)) {
        lookupLabels(agg, e, rows, (x, label) => {
          if (label.size > 0) out.set(x, [...label.keys()]);
        });
      }
    }
  }
  return out;
}

/** `agg` with the masks its gates' lookups compare ahead of each gate: a
 *  guessed value is refused before the lookup runs, as on any read filtered by
 *  the field.  Idempotent. */
function withLookupGates<A extends AggregateIR>(agg: A, rows: Rows): A {
  let changed = false;
  const gated = (op: OperationIR): OperationIR => {
    if (op.visibility === "private") return op;
    const mask = conjoinPredicates(
      gatesOf(op).flatMap((e) => lookupLabels(agg, e, rows, GATES_ONLY).flatMap(revealing)),
    );
    if (!mask) return op;
    const held = op.statements.some(
      (s) => s.kind === "requires" && s.maskWriteOf === undefined && conjoins(s.expr, mask),
    );
    if (held) return op;
    changed = true;
    const gate: StmtIR = {
      kind: "requires",
      expr: structuredClone(mask),
      source: "mask unless — a gate looks a row up by a masked field",
      maskLookup: true,
    };
    return { ...op, statements: [gate, ...op.statements] };
  };
  const creates = agg.creates.map(gated);
  const operations = agg.operations.map(gated);
  const destroys = agg.destroys.map(gated);
  return changed ? { ...agg, creates, operations, destroys } : agg;
}

// ── Read-predicate sinks ─────────────────────────────────────────────────────

/** A read gate widened by the mask predicate: `existing && mask`. */
function withMask(existing: ExprIR | undefined, mask: ExprIR): ExprIR {
  return existing ? conjoinPredicates([existing, mask])! : structuredClone(mask);
}

/** The `policy { read … }` gate of each aggregate a system declares, by its name with
 *  its context, and by the bare name where a name without one means it. */
export type ReadGates = ReadonlyMap<string, PolicyReadGateIR>;

/** The read gates of `contexts`; those of `own` win over one of the same name.
 *  First rule wins, as on the aggregate's own reads. */
export function readGatesOf(
  contexts: readonly Pick<BoundedContextIR, "name" | "aggregates" | "policyReadGates">[],
  own: Pick<BoundedContextIR, "name" | "aggregates" | "policyReadGates">,
): ReadGates {
  const out = new Map<string, PolicyReadGateIR>();
  for (const c of [own, ...contexts])
    for (const g of rowReadGateLines(c))
      for (const key of [g.aggregate, `${c.name}.${g.aggregate}`])
        if (!out.has(key)) out.set(key, g);
  return out;
}

/** The gates a read with predicate `e` inherits from the aggregates it
 *  quantifies over with `exists`, one inside another included.  Written
 *  `exposed(…)`, the author says that whether such a row exists may be seen.
 *  A capability filter or a row rule is no part of `e`: it decides whose rows
 *  the read has, whatever it asks to decide it. */
export function existsReadGates(e: ExprIR | undefined, gates: ReadGates): PolicyReadGateIR[] {
  const out = new Set<PolicyReadGateIR>();
  const visit = (n: ExprIR): void => {
    if (n.kind === "paren" && n.exposed) return;
    const gate =
      n.kind === "exists"
        ? gates.get(n.context === undefined ? n.aggregate : quantifiedKey(n, n.context))
        : undefined;
    if (gate) out.add(gate);
    walkExprChildren(n, { expr: visit });
  };
  if (e && gates.size > 0) visit(e);
  return [...out];
}

const findKey = (context: string, repository: string, find: string): string =>
  `${context}.${repository}.${find}`;

/** The finds the in-app gates of `contexts` look rows up with, where an earlier
 *  enrichment has derived them (`applyExistsDerivations`). */
const gateLookups = (
  contexts: readonly Pick<BoundedContextIR, "name" | "aggregates">[],
): Set<string> =>
  new Set(
    contexts.flatMap((c) =>
      c.aggregates
        .flatMap((a) => routed(a).flatMap(inAppExists))
        .flatMap((x) =>
          x.read ? [findKey(x.context ?? c.name, x.read.repository, x.read.find)] : [],
        ),
    ),
  );

/** A find whose `where` reads a masked field, or asks for a row of a read-gated
 *  aggregate, inherits the mask or the gate as its own, so a caller who cannot
 *  read the field or the row cannot probe it either.  Idempotent: a gate that
 *  already conjoins it is not widened again. */
function withFindGates(
  context: string,
  repos: RepositoryIR[],
  rows: Rows,
  gates: ReadGates,
  lookups: ReadonlySet<string>,
): RepositoryIR[] {
  return repos.map((r) => {
    const agg = rows.byName.get(r.aggregateName);
    if (!agg) return r;
    let changed = false;
    const finds = r.finds.map((f: FindIR) => {
      // What a gate looks up is guarded at the gate (`withLookupGates`).
      if (lookups.has(findKey(context, r.name, f.name))) return f;
      const mask = readMaskOf(agg, rows, f.filter, f.defaultSort);
      // A synthesized find runs a handler's read or a write's own `requires`,
      // and the first carries the gate where it is answered.
      const asked = f.synthesized ? [] : existsReadGates(f.filter, gates).map((g) => g.gate);
      const owed = [...(mask ? [mask] : []), ...asked];
      const requires = owed.reduce<ExprIR | undefined>(
        (gate, m) => (gate && conjoins(gate, m) ? gate : withMask(gate, m)),
        loweredFind(f).requires,
      );
      if (requires === loweredFind(f).requires) return f;
      changed = true;
      return { ...f, requires } satisfies Partial<LoweredFindIR>;
    });
    return changed ? { ...r, finds } : r;
  });
}

/** True when `gate` is `mask` or a conjunction that has `mask` as a term. */
export function conjoins(gate: ExprIR, mask: ExprIR): boolean {
  const k = exprKey(mask);
  const terms: ExprIR[] = [];
  const collect = (e: ExprIR): void => {
    if (e.kind === "binary" && e.op === "&&") {
      collect(e.left);
      collect(e.right);
    } else terms.push(e);
  };
  collect(gate);
  return exprKey(gate) === k || terms.some((t) => exprKey(t) === k);
}

/** Everything a body's reads resolve against. */
interface ReadScope {
  aggregates: Rows;
  repos: ReadonlyMap<string, RepositoryIR>;
  criteria: ReadonlyMap<string, CriterionIR>;
  retrievals: ReadonlyMap<string, RetrievalIR>;
  services: ReadonlyMap<string, DomainServiceIR>;
  gates: ReadGates;
}

function readScope(ctx: EnrichedBoundedContextIR, aggregates: Rows, gates: ReadGates): ReadScope {
  return {
    gates,
    aggregates,
    repos: new Map(ctx.repositories.map((r) => [r.name, r] as const)),
    criteria: new Map(ctx.criteria.map((c) => [c.name, c] as const)),
    retrievals: new Map(ctx.retrievals.map((r) => [r.name, r] as const)),
    services: new Map((ctx.domainServices ?? []).map((d) => [d.name, d] as const)),
  };
}

/** A gate a body owes for one of its reads. */
interface OwedGate {
  /** The aggregate whose field or rows it guards. */
  agg: string;
  gate: ExprIR;
  source: string;
}

/** The gates a handler / workflow body owes: the masked predicate every
 *  repository read of it runs, and the read gate of each aggregate an `exists`
 *  in a read `answers` covers asks for, in first-read order — the statement forms
 *  (`repo-let` / `repo-run` / `if let`), the expression form (a `repo-read`
 *  call), and, through each `reading` domain-service operation the body calls
 *  (transitively), that operation's own reads.  The expression a body answers
 *  is read like any other: `return Prices.known(p)` runs that service's
 *  reads. */
function bodyReadGates(
  statements: readonly WorkflowStmtIR[],
  answered: ExprIR | undefined,
  scope: ReadScope,
  answers: Answers,
): OwedGate[] {
  const out: OwedGate[] = [];
  // Whether the caller is answered with the read being considered.
  let seen = true;
  const consider = (
    aggName: string,
    where: ExprIR | undefined,
    sort?: readonly SortTermIR[],
  ): void => {
    const agg = scope.aggregates.byName.get(aggName);
    if (!agg) return;
    const mask = readMaskOf(agg, scope.aggregates, where, sort);
    if (mask) {
      const filtered = readMaskOf(agg, scope.aggregates, where) !== undefined;
      out.push({
        agg: aggName,
        gate: mask,
        source: `mask unless — the read ${filtered ? "filters" : "orders"} ${aggName} on a masked field`,
      });
    }
    if (!seen) return;
    for (const g of existsReadGates(where, scope.gates))
      out.push({ agg: g.aggregate, gate: g.gate, source: g.source });
  };
  const find = (repoName: string, method: string | undefined): FindIR | undefined =>
    method ? scope.repos.get(repoName)?.finds.find((f) => f.name === method) : undefined;
  const criterionBody = (c: { name: string } | undefined): ExprIR | undefined =>
    c?.name ? scope.criteria.get(c.name)?.body : undefined;
  const visitedOps = new Set<string>();
  // An expression-level read: a `reading` domain service's repository query,
  // or a call into a domain service whose operation body reads.
  const visitCall = (e: ExprIR): void => {
    if (e.kind !== "call") return;
    if (e.callKind === "repo-read" && e.repoRead) {
      const r = e.repoRead;
      if (r.synthCriterion) consider(r.aggregate, criterionBody(r.synthCriterion));
      else if (r.retrievalName) {
        const rt = scope.retrievals.get(r.retrievalName);
        consider(r.aggregate, rt?.where, rt?.sort);
      } else {
        const f = find(r.repo, r.method);
        consider(r.aggregate, f?.filter, f?.defaultSort);
      }
    } else if (e.callKind === "domain-service" && e.serviceRef) {
      const key = `${e.serviceRef.service}.${e.serviceRef.op}`;
      if (visitedOps.has(key)) return;
      visitedOps.add(key);
      const op = scope.services
        .get(e.serviceRef.service)
        ?.operations.find((o) => o.name === e.serviceRef!.op);
      for (const st of op?.body ?? []) walkStmtExprsDeep(st, visitCall);
    }
  };
  const tells = answers === "all" ? () => true : answeredNames(statements, answered);
  for (const st of statements) {
    walkWorkflowStmtsDeep(st, (n) => {
      seen = tells(n);
      if (n.kind === "repo-let") {
        if (n.synthCriterion) consider(n.aggName, criterionBody(n.synthCriterion));
        else {
          const f = find(n.repoName, n.method);
          consider(n.aggName, f?.filter, f?.defaultSort);
        }
      } else if (n.kind === "repo-run") {
        if (n.synthCriterion) {
          consider(n.aggName, criterionBody(n.synthCriterion), n.synthSort);
        } else {
          const rt = scope.retrievals.get(n.retrievalName);
          consider(n.aggName, rt?.where, rt?.sort);
        }
      } else if (n.kind === "if-let" && n.op !== "bound") {
        const f = find(n.repoName, n.findMethod);
        consider(n.aggName, criterionBody(n.synthCriterion));
        consider(n.aggName, f?.filter, f?.defaultSort);
      }
    });
    // A service a statement calls may read the same way.
    walkWorkflowStmtsDeep(st, (n) => {
      seen = tells(n);
      walkWorkflowStmtOwnExprsDeep(n, visitCall);
    });
  }
  seen = true;
  if (answered) walkExprDeep(answered, visitCall);
  return out;
}

/** Which reads of a body the caller is answered with: every one of a query's,
 *  and of a command's those its result is computed from. */
type Answers = "all" | "returned";

/** Whether a statement binds a value the body answers with, in `answered` or in
 *  a `fail`, through any number of `let`s. */
function answeredNames(
  statements: readonly WorkflowStmtIR[],
  answered: ExprIR | undefined,
): (s: WorkflowStmtIR) => boolean {
  const names = new Set<string>();
  const take = (e: ExprIR): void => {
    if (e.kind === "ref") names.add(e.name);
  };
  walkExprDeep(answered, take);
  for (let before = -1; before !== names.size; ) {
    before = names.size;
    for (const st of statements)
      walkWorkflowStmtsDeep(st, (n) => {
        // A declared error's fields are answered too.
        if (n.kind === "fail" || (n.kind === "expr-let" && names.has(n.name)))
          walkWorkflowStmtOwnExprsDeep(n, take);
      });
  }
  return (s) => names.has("name" in s ? s.name : s.kind === "if-let" ? s.var : "");
}

/** `statements` with a leading gate per distinct predicate its reads owe
 *  (`bodyReadGates`) — each marked `readGateOf` (it authorizes that read only,
 *  like a `policy { read … }` handler gate).  A gate the body already leads
 *  with (an authored copy) is not repeated, so the pass is idempotent. */
function withMaskReadGates(
  statements: WorkflowStmtIR[],
  answered: ExprIR | undefined,
  scope: ReadScope,
  answers: Answers,
): WorkflowStmtIR[] {
  const owed = bodyReadGates(statements, answered, scope, answers);
  if (owed.length === 0) return statements;
  const keys = new Set<string>();
  for (const st of statements) {
    if (st.kind !== "requires") break;
    keys.add(exprKey(st.expr));
  }
  const gates: WorkflowStmtIR[] = [];
  for (const { agg, gate, source } of owed) {
    const k = exprKey(gate);
    if (keys.has(k)) continue;
    keys.add(k);
    gates.push({
      kind: "requires",
      expr: structuredClone(gate),
      source,
      readGateOf: agg,
    });
  }
  return gates.length === 0 ? statements : [...gates, ...statements];
}

/** Put the gates its reads owe ahead of every hand-written handler — the handler
 *  twin of `withFindGates`. */
function withHandlerGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  scope: ReadScope,
  answers: Answers,
): H[] {
  return handlers.map((h) => {
    if (h.extern) return h;
    const statements = withMaskReadGates(h.statements, h.returnValue, scope, answers);
    return statements === h.statements ? h : { ...h, statements };
  });
}

/** The workflow twin: every command-triggered `create` — a caller's own
 *  route — inherits the mask gates of the reads its body makes.  An
 *  event-triggered `create` or an `on(…)` reactor runs as the system
 *  principal on an event, with no caller to probe anything, so it is left
 *  alone.  The deprecated `statements` facade (the primary create's body)
 *  follows its create. */
function withWorkflowGates(workflows: WorkflowIR[], scope: ReadScope): WorkflowIR[] {
  return workflows.map((wf) => {
    let changed = false;
    const creates = wf.creates.map((c) => {
      if (c.triggerKind !== "command") return c;
      const statements = withMaskReadGates(c.statements, c.returnValue, scope, "returned");
      if (statements === c.statements) return c;
      changed = true;
      return { ...c, statements };
    });
    if (!changed) return wf;
    const primary = wf.creates.find((c) => c.name === null) ?? wf.creates[0];
    const facade =
      primary && primary.triggerKind === "command"
        ? withMaskReadGates(wf.statements, primary.returnValue, scope, "returned")
        : wf.statements;
    return { ...wf, creates, statements: facade };
  });
}

/** Whether `p` reads a folded projection's rows, whose columns carry masks of
 *  their own. */
const overFold = (p: ProjectionIR): boolean => p.query?.sourceKind === "projection";

/** `p` with what `masks` hides written on it: the row fields, and the gate of a
 *  `where` or a `group by` that reads a masked member. */
function withReadMasks(p: ProjectionIR, { rowMasks, gate }: ProjectionReadMasks): ProjectionIR {
  if (!p.query || (rowMasks.length === 0 && !gate)) return p;
  const own = loweredProjectionQuery(p.query).requires;
  const requires =
    !gate || (own && conjoins(own, gate)) ? own : conjoinPredicates([...(own ? [own] : []), gate]);
  return {
    ...p,
    query: {
      ...p.query,
      ...(requires ? { requires } : {}),
      ...(rowMasks.length > 0 ? { rowMasks } : {}),
    },
  };
}

/** The aggregates of `contexts`.  A name without a context means `own`'s, then the first
 *  declared. */
const rowsOf = (
  contexts: readonly Pick<BoundedContextIR, "name" | "aggregates">[],
  own: Pick<BoundedContextIR, "name" | "aggregates">,
): Rows => ({
  byName: new Map(
    [own, ...contexts]
      .flatMap((c) => c.aggregates)
      .reverse()
      .map((a) => [a.name, a] as const),
  ),
  byContext: new Map([...contexts, own].map((c) => [c.name, c.aggregates] as const)),
});

/** Gate every read of `contexts`, one system's, that a masked field or a row of
 *  a read-gated aggregate shapes.
 *  Over all of them at once: an `exists` may read a row of another context.  `claims` are
 *  the ones a caller of the system can lack. */
export function applyMaskReadGates<C extends EnrichedBoundedContextIR>(
  contexts: C[],
  claims: ClaimReading,
): C[] {
  const all = contexts.flatMap((c) => c.aggregates);
  if (
    !all.some(carriesFieldMask) &&
    !contexts.some((c) => c.policyReadGates?.length || c.projections.some(overFold))
  )
    return contexts;
  const lookups = gateLookups(contexts);
  const handled = contexts.map((ctx) => {
    const gates = readGatesOf(contexts, ctx);
    const rows = rowsOf(contexts, ctx);
    const repositories = withFindGates(ctx.name, ctx.repositories, rows, gates, lookups);
    const scope = readScope({ ...ctx, repositories }, rows, gates);
    const names = writeNames(ctx, claims);
    const commandHandlers = withHandlerGates(ctx.commandHandlers, scope, "returned").map((h) =>
      h.extern ? h : withRequestGates(h, undefined, ctx, names),
    );
    return { ctx: { ...ctx, commandHandlers }, rows, repositories, scope, names };
  });
  const caughtBy = caughtIn(handled);
  const reached = handled.map((h) => h.ctx);
  return handled.map(({ ctx, rows, repositories, scope, names }) => {
    const projected = ctx.projections.map((p) => ({
      p,
      masks: projectionReadMasks(p, ctx, contexts),
    }));
    // A handler that reads a projection answers under the projection's gate.
    const readers = applyHandlerProjectionReadGates(
      ctx.queryHandlers,
      projected.flatMap(({ p, masks }) =>
        masks.gate && p.query ? [{ ...p, query: { ...p.query, requires: masks.gate } }] : [],
      ),
    );
    return {
      ...ctx,
      aggregates: ctx.aggregates.map((a) => withLookupGates(a, rows)),
      repositories,
      projections: projected.map(({ p, masks }) => withReadMasks(p, masks)),
      queryHandlers: withHandlerGates(readers, scope, "all"),
      workflows: withWorkflowGates(ctx.workflows, scope).map((w) =>
        withStartGates(w, ctx, { ...names, caughtBy }, reached),
      ),
    };
  });
}
