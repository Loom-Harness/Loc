// Phase ⑥ — the gates a `mask unless` field, or an aggregate's read gate, puts
// on others.
//
// Three things a caller does would tell them a hidden value, or change it,
// with no value of the field in the answer:
//
//   - a read whose `where`, whose `sort:`, or a capability filter it runs under
//     depends on the field answers it by which rows come back, and in what
//     order (`applyMaskReadGates`), a query-time projection's `where` and
//     `group by` included;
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
import { inAppExists } from "../util/in-app-exists.js";
import { fieldMask } from "../util/mask-of.js";
import { TENANT_OWNED_CAPABILITY } from "../util/tenant-stance.js";
import {
  walkExprChildren,
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtOwnExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import {
  callerWrites,
  entityNameOf,
  exprKey,
  type FieldRef,
  type FlowScope,
  type Label,
  labelOf,
  partMemberKey,
} from "./mask-flow.js";
import {
  allMaskPredicates,
  carriesFieldMask,
  conjoinPredicates,
  flowScope,
} from "./mask-members.js";
import { applyHandlerProjectionReadGates } from "./policy-read-gates.js";
import { type ProjectionReadMasks, projectionReadMasks } from "./projection-read-masks.js";
import { ignoringDrops } from "./read-scope.js";

/** A read's `ignoring` stance — which capability query-filters it skips. */
interface BypassStance {
  bypassAll?: boolean;
  bypassCaps?: readonly string[];
}

/** The capability query-filters a read of `agg` runs under: every
 *  `contextFilters` entry, minus the ones its `ignoring` stance bypasses. */
function carriedFilters(agg: AggregateIR, stance: BypassStance | undefined): ExprIR[] {
  // The caller's reach is what no `ignoring` drops (`rowScopeSplit`).
  const reach = agg.rowScopeSplit?.read?.reach;
  const kept = loweredAggregate(agg).contextFilters.filter(
    (_, i) => !ignoringDrops(loweredAggregate(agg).contextFilterOrigins[i], stance),
  );
  return reach && ignoringDrops(TENANT_OWNED_CAPABILITY, stance) ? [...kept, reach] : kept;
}

/** The rows a predicate can reach, by aggregate name: its own context's, and
 *  through an `exists` those of any other context of the system. */
type Rows = ReadonlyMap<string, AggregateIR>;

/** Every predicate `e` runs per row of `agg`, with the aggregate whose row is
 *  its `this`: itself, and the capability filters of each aggregate an
 *  `exists` in it reads. */
function predicatesRun(
  agg: AggregateIR,
  e: ExprIR,
  rows: Rows,
  entered: Set<string>,
): { over: AggregateIR; pred: ExprIR }[] {
  const out = [{ over: agg, pred: e }];
  walkExprDeep(e, (n) => {
    if (n.kind !== "exists" || entered.has(n.aggregate)) return;
    entered.add(n.aggregate);
    const read = rows.get(n.aggregate);
    if (!read) return;
    const scope = carriedFilters(read, { bypassCaps: n.ignoring });
    const writable = n.forWrite ? loweredAggregate(read).writeScopeFilter : undefined;
    for (const f of writable ? [...scope, writable] : scope) {
      out.push(...predicatesRun(read, f, rows, entered));
    }
  });
  return out;
}

/** The label scope of a predicate over `agg`: a name it reads off another
 *  aggregate's row, or a contained part of one, is resolved in `rows`. */
function rowScope(agg: AggregateIR, rows: Rows): FlowScope {
  const own = flowScope(agg, allMaskPredicates(agg));
  const holder = (name: string | undefined): AggregateIR | undefined => {
    if (name === undefined || agg.parts.some((p) => p.name === name)) return undefined;
    return rows.get(name) ?? [...rows.values()].find((a) => a.parts.some((p) => p.name === name));
  };
  const seenFrom = (name: string, at: AggregateIR): string | undefined =>
    name === at.name ? undefined : name;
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

/** The member a `sort:` term orders by, as the mask table keys it: a member of
 *  the row, or of a contained part the path steps into (`lines[].cost`). */
function sortedMember(agg: AggregateIR, term: SortTermIR): string {
  let owner: AggregateIR | EntityPartIR = agg;
  for (const [i, { name }] of term.path.entries()) {
    const held: string | undefined = owner.contains.find((c) => c.name === name)?.partName;
    const part: EntityPartIR | undefined = agg.parts.find((p) => p.name === held);
    if (!part || i === term.path.length - 1) {
      return owner === agg ? name : partMemberKey(owner.name, name);
    }
    owner = part;
  }
  return "";
}

/** The predicate a read of `agg` must inherit, or undefined: the conjunction
 *  of the mask predicates of every masked member its `where` (a find /
 *  criterion / retrieval predicate), a capability filter it runs under, or its
 *  `sort:` reads.  Ordering by a hidden value discloses it through row order as
 *  surely as filtering on it does. */
function readMaskOf(
  agg: AggregateIR,
  rows: Rows,
  where: ExprIR | undefined,
  stance: BypassStance | undefined,
  sort?: readonly SortTermIR[],
): ExprIR | undefined {
  const read: ExprIR[] = [];
  for (const pred of [where, ...carriedFilters(agg, stance)]) {
    if (!pred) continue;
    for (const run of predicatesRun(agg, pred, rows, new Set())) {
      read.push(...labelOf(run.pred, rowScope(run.over, rows)).values());
    }
  }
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
// A merge-patch update (RS-47) writes a field only when its key is present, so
// its route evaluates the gate only then (`maskWritePresenceParam`, op-gates):
// a patch that leaves the masked key out keeps the stored value and passes.
// Every other operation always writes, so it requires the mask outright.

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
function maskWrites(agg: AggregateIR, op: OperationIR): MaskWrite[] {
  const entities = new Map([agg, ...agg.parts].map((e) => [e.name, e] as const));
  const out: MaskWrite[] = [];
  for (const { owner, field } of writtenByCaller(agg, op)) {
    const declared = entities.get(owner)?.fields.find((f) => f.name === field);
    const mask = declared && fieldMask(declared);
    const key = owner === agg.name ? field : partMemberKey(owner, field);
    if (mask && !out.some((w) => w.key === key)) out.push({ key, owner, field, mask });
  }
  return out;
}

function writtenByCaller(agg: AggregateIR, op: OperationIR): FieldRef[] {
  const entity = (name: string | undefined) =>
    name === undefined || name === agg.name ? agg : agg.parts.find((p) => p.name === name);
  return callerWrites(op, agg.name, agg.appliers, {
    functionOf: (owner, name) => entity(owner)?.functions.find((fn) => fn.name === name),
    operationOf: (owner, name) =>
      owner === agg.name ? agg.operations.find((o) => o.name === name) : undefined,
    partOf: (owner, member) =>
      entity(owner)?.contains.find((c) => c.name === member)?.partName ??
      entityNameOf(entity(owner)?.fields.find((f) => f.name === member)?.type),
    fieldsOfPart: (part) => fieldsOfPart(agg, part),
    derivedOf: (owner, member) => entity(owner)?.derived.find((d) => d.name === member)?.expr,
  });
}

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

/** Prepend each mask write gate to its operation — after the operation's own
 *  leading `requires` run, so it hoists with them.  A private operation has no
 *  route to gate: the operation that calls it carries the gate.  Idempotent: an
 *  operation already carrying the gate is left alone. */
export function applyMaskWriteGates<A extends AggregateIR>(agg: A): A {
  if (!carriesFieldMask(agg)) return agg;
  let changed = false;
  const operations = agg.operations.map((op) => {
    if (op.visibility === "private") return op;
    const fresh = maskWrites(agg, op).filter(
      (w) => !op.statements.some((st) => st.kind === "requires" && st.maskWriteOf === w.key),
    );
    if (fresh.length === 0) return op;
    changed = true;
    let lead = 0;
    while (lead < op.statements.length && op.statements[lead]!.kind === "requires") lead++;
    const gates: StmtIR[] = fresh.map((w) => ({
      kind: "requires",
      expr: structuredClone(w.mask),
      source: `mask unless — only a caller who can read ${w.owner}.${w.field} may change it`,
      maskWriteOf: w.key,
    }));
    return {
      ...op,
      statements: [...op.statements.slice(0, lead), ...gates, ...op.statements.slice(lead)],
    };
  });
  return changed ? { ...agg, operations } : agg;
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
      for (const run of predicatesRun(agg, n, rows, new Set())) {
        out.push(labelOf(run.pred, rowScope(run.over, rows), accept));
      }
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
  ctx: Pick<BoundedContextIR, "aggregates">,
  contexts: readonly Pick<BoundedContextIR, "aggregates">[],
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
      gatesOf(op).flatMap((e) =>
        lookupLabels(agg, e, rows, GATES_ONLY).flatMap((l) => [...l.values()]),
      ),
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

/** The `policy { read … }` gate of each aggregate a system declares, by name. */
export type ReadGates = ReadonlyMap<string, PolicyReadGateIR>;

/** The read gates of `contexts`; those of `own` win over one of the same name.
 *  First rule wins, as on the aggregate's own reads. */
export function readGatesOf(
  contexts: readonly Pick<EnrichedBoundedContextIR, "policyReadGates">[],
  own: Pick<EnrichedBoundedContextIR, "policyReadGates">,
): ReadGates {
  const out = new Map<string, PolicyReadGateIR>();
  for (const c of [own, ...contexts])
    for (const g of c.policyReadGates ?? []) if (!out.has(g.aggregate)) out.set(g.aggregate, g);
  return out;
}

/** The gates a read with predicate `e` inherits from the aggregates it
 *  quantifies over with `exists`, one inside another included.  Written
 *  `exposed(…)`, the author says that whether such a row exists may be seen.
 *  A capability filter or a row rule is no part of `e`: it decides whose rows
 *  the read has, whatever it asks to decide it. */
export function existsReadGates(e: ExprIR | undefined, gates: ReadGates): PolicyReadGateIR[] {
  const out = new Map<string, PolicyReadGateIR>();
  const visit = (n: ExprIR): void => {
    if (n.kind === "paren" && n.exposed) return;
    const gate = n.kind === "exists" ? gates.get(n.aggregate) : undefined;
    if (gate) out.set(gate.aggregate, gate);
    walkExprChildren(n, { expr: visit });
  };
  if (e && gates.size > 0) visit(e);
  return [...out.values()];
}

const findKey = (repository: string, find: string): string => `${repository}.${find}`;

/** The finds the in-app gates of `contexts` look rows up with, where an earlier
 *  enrichment has derived them (`applyExistsDerivations`). */
const gateLookups = (contexts: readonly Pick<BoundedContextIR, "aggregates">[]): Set<string> =>
  new Set(
    contexts
      .flatMap((c) => c.aggregates)
      .flatMap((a) => routed(a).flatMap(inAppExists))
      .flatMap((x) => (x.read ? [findKey(x.read.repository, x.read.find)] : [])),
  );

/** A find whose `where` reads a masked field, or asks for a row of a read-gated
 *  aggregate, inherits the mask or the gate as its own, so a caller who cannot
 *  read the field or the row cannot probe it either.  Idempotent: a gate that
 *  already conjoins it is not widened again. */
function withFindGates(
  repos: RepositoryIR[],
  rows: Rows,
  gates: ReadGates,
  lookups: ReadonlySet<string>,
): RepositoryIR[] {
  return repos.map((r) => {
    const agg = rows.get(r.aggregateName);
    if (!agg) return r;
    let changed = false;
    const finds = r.finds.map((f: FindIR) => {
      // What a gate looks up is guarded at the gate (`withLookupGates`).
      if (lookups.has(findKey(r.name, f.name))) return f;
      const mask = readMaskOf(agg, rows, f.filter, f, f.defaultSort);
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
    stance: BypassStance | undefined,
    sort?: readonly SortTermIR[],
  ): void => {
    const agg = scope.aggregates.get(aggName);
    if (!agg) return;
    const mask = readMaskOf(agg, scope.aggregates, where, stance, sort);
    if (mask) {
      const filtered = readMaskOf(agg, scope.aggregates, where, stance) !== undefined;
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
      const stance = r.bypassRead ?? r;
      if (r.synthCriterion) consider(r.aggregate, criterionBody(r.synthCriterion), stance);
      else if (r.retrievalName) {
        const rt = scope.retrievals.get(r.retrievalName);
        consider(r.aggregate, rt?.where, rt ?? stance, rt?.sort);
      } else {
        const f = find(r.repo, r.method);
        consider(r.aggregate, f?.filter, f ?? stance, f?.defaultSort);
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
        const stance = n.bypassRead;
        if (n.synthCriterion) consider(n.aggName, criterionBody(n.synthCriterion), stance);
        else {
          const f = find(n.repoName, n.method);
          consider(n.aggName, f?.filter, stance ?? f, f?.defaultSort);
        }
      } else if (n.kind === "repo-run") {
        if (n.synthCriterion) {
          consider(n.aggName, criterionBody(n.synthCriterion), n, n.synthSort);
        } else {
          const rt = scope.retrievals.get(n.retrievalName);
          consider(n.aggName, rt?.where, n.bypassAll || n.bypassCaps ? n : rt, rt?.sort);
        }
      } else if (n.kind === "if-let" && n.op !== "bound") {
        const f = find(n.repoName, n.findMethod);
        const stance = n.bypassRead ?? f;
        consider(n.aggName, criterionBody(n.synthCriterion), stance);
        consider(n.aggName, f?.filter, stance, f?.defaultSort);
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
function withReadMasks(
  p: ProjectionIR,
  { rowMasks, joinMasks, gate }: ProjectionReadMasks,
): ProjectionIR {
  if (!p.query || (rowMasks.length === 0 && joinMasks.length === 0 && !gate)) return p;
  const own = loweredProjectionQuery(p.query).requires;
  const requires =
    !gate || (own && conjoins(own, gate)) ? own : conjoinPredicates([...(own ? [own] : []), gate]);
  return {
    ...p,
    query: {
      ...p.query,
      ...(requires ? { requires } : {}),
      ...(rowMasks.length > 0 ? { rowMasks } : {}),
      ...(joinMasks.length > 0 ? { joinMasks } : {}),
    },
  };
}

/** The aggregates of `contexts` by name.  Of two that share one, `own`'s is
 *  meant, then the first declared: the one an `exists` reads
 *  (`applyExistsDerivations`). */
const rowsOf = (
  contexts: readonly Pick<BoundedContextIR, "aggregates">[],
  own: Pick<BoundedContextIR, "aggregates">,
): Rows =>
  new Map(
    [own, ...contexts]
      .flatMap((c) => c.aggregates)
      .reverse()
      .map((a) => [a.name, a] as const),
  );

/** Gate every read of `contexts`, one system's, that a masked field or a row of
 *  a read-gated aggregate shapes.
 *  Over all of them at once: an `exists` may read a row of another context. */
export function applyMaskReadGates<C extends EnrichedBoundedContextIR>(contexts: C[]): C[] {
  const all = contexts.flatMap((c) => c.aggregates);
  if (
    !all.some(carriesFieldMask) &&
    !contexts.some((c) => c.policyReadGates?.length || c.projections.some(overFold))
  )
    return contexts;
  const lookups = gateLookups(contexts);
  return contexts.map((ctx) => {
    const gates = readGatesOf(contexts, ctx);
    const rows = rowsOf(contexts, ctx);
    const repositories = withFindGates(ctx.repositories, rows, gates, lookups);
    const scope = readScope({ ...ctx, repositories }, rows, gates);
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
      commandHandlers: withHandlerGates(ctx.commandHandlers, scope, "returned"),
      workflows: withWorkflowGates(ctx.workflows, scope),
    };
  });
}
