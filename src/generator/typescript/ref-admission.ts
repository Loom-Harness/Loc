// Write-time reference admission on the Drizzle repository's save
// (docs/tenancy.md → "Reference admission"; the decision lives in
// `src/ir/plan/ref-scope.ts`).
//
// Inside the save transaction, before the row is written, every reference the
// plan admits is probed against its target table under the target's read
// scope — the generated `<target>Scope()` helper every read of it calls — so
// a reference resolves exactly when the caller could read the row it names.  A reference that
// does not resolve raises an error carrying Postgres' `foreign_key_violation`
// SQLSTATE, so every arm that already answers a dangling reference answers it
// the same way: a foreign tenant's row is indistinguishable from a missing one.
//
// A reference into another context the deployable reaches on the same storage
// (`foreignReferences`) is probed the same way, as the producer's by-id read
// as the caller: its read gate first, then a lookup under its read scope.  The
// tenancy registry is global from any context (a row legitimately names tenants
// other than its own), so a reference to it asks only whether the tenant exists.
// A reference into a context of another database is asked of that context's
// read port (`emit/read-port.ts`) before the save transaction opens: the port
// runs on its own database, and no transaction spans two.

import { admitsByExistence } from "../../ir/plan/read-port.js";
import {
  admittedReferences,
  type ForeignReference,
  type ScopedReference,
  subtypeReferences,
} from "../../ir/plan/ref-scope.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
} from "../../ir/types/loom-ir.js";
import { hasTenantRegistry } from "../../ir/util/tenant-stance.js";
import { wireFixedDetail } from "../../ir/util/wire-policy.js";
import { escapeTargetFieldMember } from "../../util/target-identifiers.js";
import { jsGlobal } from "../_imports/ts.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../_persistence/pg-sqlstate.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { rowRef } from "./emit/mikroorm-shared.js";
import {
  admitsMethod,
  byIdThroughRepository,
  readPortRef,
  repositoryClass,
} from "./emit/read-port.js";
import { renderTsExpr } from "./render-expr.js";
import {
  drizzleScopeCall,
  drizzleScopeFnName,
  repoTableName,
} from "./repository-find-predicate.js";
import { T } from "./ts-symbols.js";

/** A reference into another context the save checks, with the producer's
 *  context (its tables and read scope, or its read port). */
export interface ForeignProbe {
  ref: ForeignReference;
  target: EnrichedAggregateIR;
  producer: EnrichedBoundedContextIR;
}

/** The name of the module-level helper a repository with admitted references
 *  declares. */
const REFUSE = "danglingReferenceError";

/** A same-context reference the save probes.  `kindOnly`: the target is global,
 *  so only its subtype is asked, not the scope its reads carry. */
interface OwnProbe {
  ref: ScopedReference;
  kindOnly: boolean;
}

const ownProbes = (agg: AggregateIR, ctx: BoundedContextIR): OwnProbe[] => [
  ...admittedReferences(agg, ctx.aggregates).map((ref) => ({ ref, kindOnly: false })),
  ...subtypeReferences(agg, ctx.aggregates).map((ref) => ({ ref, kindOnly: true })),
];

/** True when `agg`'s save probes at least one reference. */
export function hasAdmittedReferences(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): boolean {
  return ownProbes(agg, ctx).length > 0 || foreign.length > 0;
}

/** The aggregates whose tables the save's admission probes read, once each. */
export function admittedTargets(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): AggregateIR[] {
  const names = new Set(ownProbes(agg, ctx).map((p) => p.ref.target));
  const own = ctx.aggregates.filter((a) => names.has(a.name));
  const others = [...new Map(probedHere(foreign).map((f) => [f.target.name, f.target])).values()];
  return [...own, ...others].filter((t) => !throughRepository(t));
}

/** The module-level helper: the refusal a probe miss throws.  Empty when the
 *  aggregate admits no reference, so its repository is unchanged. */
export function refAdmissionHelper(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): string[] {
  if (!hasAdmittedReferences(agg, ctx, foreign)) return [];
  return [
    "/** A reference to a row the write may not name: outside the row's tenant,",
    " *  or one the caller could not read.  It carries the foreign-key violation",
    " *  SQLSTATE, so it is answered exactly as a reference to a row that does",
    " *  not exist. */",
    `function ${REFUSE}(): Error {`,
    `  return Object.assign(new Error(${JSON.stringify(wireFixedDetail("dangling-reference"))}), { code: ${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)} });`,
    "}",
    "",
  ];
}

/** The probe lines at the head of the save transaction body (6-space indent,
 *  `tx` in scope).  Empty when the aggregate admits no reference. */
export function refAdmissionLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): string[] {
  const out: string[] = [];
  ownProbes(agg, ctx).forEach(({ ref: r, kindOnly }, i) => {
    const target = ctx.aggregates.find((a) => a.name === r.target)!;
    const values = referencedIdsLocal(r.field, i);
    if (throughRepository(target)) {
      out.push(...repositoryProbe(target, "tx", values, valuesExpr(r), [], "      "));
      return;
    }
    const table = `schema.${repoTableName(target, ctx)}`;
    out.push(
      `      const ${values} = ${valuesExpr(r)};`,
      `      if (${values}.length > 0) {`,
      `        const found = await tx.select({ id: ${table}.id }).from(${table}).where(and(inArray(${table}.id, ${values}), ${drizzleScopeFnName(target)}(${kindOnly ? "{ write: true }" : ""})));`,
      `        if (new ${jsGlobal("Set")}(found.map((row) => row.id as string)).size !== new ${jsGlobal("Set")}(${values}).size) throw ${REFUSE}();`,
      `      }`,
    );
  });
  probedHere(foreign).forEach(({ ref, target, producer }, i) => {
    const values = referencedIdsLocal(ref.field, i, true);
    if (throughRepository(target)) {
      const gate = foreignGateLines(ref, target, "        ");
      out.push(...repositoryProbe(target, "tx", values, valuesExpr(ref), gate, "      "));
      return;
    }
    const table = `schema.${repoTableName(target, producer)}`;
    const scope = hasTenantRegistry(target) ? undefined : drizzleScopeCall(target, producer);
    const where = scope
      ? `and(inArray(${table}.id, ${values}), ${scope})`
      : `inArray(${table}.id, ${values})`;
    out.push(
      `      const ${values} = ${valuesExpr(ref)};`,
      `      if (${values}.length > 0) {`,
      ...foreignGateLines(ref, target, "        "),
      `        const found = await tx.select({ id: ${table}.id }).from(${table}).where(${where});`,
      `        if (new ${jsGlobal("Set")}(found.map((row) => row.id as string)).size !== new ${jsGlobal("Set")}(${values}).size) throw ${REFUSE}();`,
      `      }`,
    );
  });
  return out;
}

/** The foreign references the save probes on its own storage. */
const probedHere = (foreign: readonly ForeignProbe[]): readonly ForeignProbe[] =>
  foreign.filter((f) => f.ref.reach === "checked");

/** The checks of the references whose target lives in another database, ahead
 *  of the save transaction (4-space indent).  Both persistence adapters render
 *  the same lines: the port owns the producer's database handle. */
export function refPortLines(foreign: readonly ForeignProbe[] = []): string[] {
  return foreign
    .filter((f) => f.ref.reach === "port")
    .map(
      ({ ref, target, producer }) =>
        `    if (!(await ${readPortRef(producer.name)}.${admitsMethod(target)}(${valuesExpr(ref)}))) throw ${REFUSE}();`,
    );
}

const throughRepository = (target: AggregateIR): boolean =>
  byIdThroughRepository(target, admitsByExistence(target));

/** A probe of a target its repository reads: the ids it answers, on the save's
 *  own transaction.  A read raises no event, so it gets the dispatcher that
 *  drops them. */
function repositoryProbe(
  target: AggregateIR,
  handle: string,
  values: string,
  read: string,
  gate: readonly string[],
  pad: string,
): string[] {
  const set = jsGlobal("Set");
  return [
    `${pad}const ${values} = ${read};`,
    `${pad}if (${values}.length > 0) {`,
    ...gate,
    `${pad}  const wanted = [...new ${set}(${values})].map((id) => ${T.Ids}.${target.name}Id(id));`,
    `${pad}  const found = await new ${repositoryClass(target.name)}(${handle}, ${T.NoopDomainEventDispatcher}).findManyByIds(wanted);`,
    `${pad}  if (found.length !== wanted.length) throw ${REFUSE}();`,
    `${pad}}`,
  ];
}

/** The producer's read gate on a foreign reference, as the caller: a refused
 *  caller names no row of it. */
function foreignGateLines(ref: ForeignReference, target: AggregateIR, pad: string): string[] {
  if (!ref.gate || hasTenantRegistry(target)) return [];
  const gate = renderTsExpr(ref.gate, { thisName: "this", principalExpr: "requireCurrentUser()" });
  return [`${pad}if (!(${gate})) throw ${REFUSE}();`];
}

/** The local holding the ids a save probes, after the field that carries them
 *  (`customerId`, `customerIds` → `customerIds`).  Reserved spelling, numbered
 *  by probe: two parts may each carry a `productId`. */
function referencedIdsLocal(field: string, probe: number, foreign = false): string {
  // `__00`, `__01`: a foreign probe's number is never an own one's.
  return `__${field.replace(/Ids?$/, "")}Ids__${foreign ? "0" : ""}${probe}`;
}

/** The reference values the row holds, as a `string[]` with absent ones
 *  dropped. */
function valuesExpr(r: Omit<ScopedReference, "scope">): string {
  const member = (n: string): string => escapeTargetFieldMember("ts", n);
  if (r.via.length === 0) {
    return r.collection
      ? `(aggregate.${member(r.field)} ?? []).map((v) => v as string)`
      : `[aggregate.${member(r.field)}].filter((v) => v != null).map((v) => v as string)`;
  }
  let expr = "[aggregate]";
  for (const step of r.via) {
    const m = member(step.contain);
    expr += step.collection
      ? `.flatMap((o) => o.${m})`
      : `.flatMap((o) => (o.${m} == null ? [] : [o.${m}]))`;
  }
  const f = member(r.field);
  expr += r.collection ? `.flatMap((o) => o.${f} ?? [])` : `.map((o) => o.${f})`;
  return `${expr}.filter((v) => v != null).map((v) => v as string)`;
}

/** The MikroORM twin of {@link refAdmissionLines}, at the head of the save
 *  transaction (4-space indent, the forked `em` in scope).  `em.count` keeps the
 *  target Row's schema filters on, which carry its read scope. */
export function mikroRefAdmissionLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): string[] {
  const out: string[] = [];
  ownProbes(agg, ctx).forEach(({ ref: r, kindOnly }, i) => {
    const values = referencedIdsLocal(r.field, i);
    const own = ctx.aggregates.find((a) => a.name === r.target)!;
    if (throughRepository(own)) {
      out.push(...repositoryProbe(own, "em", values, valuesExpr(r), [], "    "));
      return;
    }
    out.push(
      `    const ${values} = ${valuesExpr(r)};`,
      `    if (${values}.length > 0) {`,
      `      const found = await em.count(${rowRef(rowClassOf(r.target))}, { id: { $in: [...new ${jsGlobal("Set")}(${values})] } }${kindOnly ? ", { filters: false }" : ""});`,
      `      if (found !== new ${jsGlobal("Set")}(${values}).size) throw ${REFUSE}();`,
      `    }`,
    );
  });
  probedHere(foreign).forEach(({ ref, target }, i) => {
    const values = referencedIdsLocal(ref.field, i, true);
    if (throughRepository(target)) {
      const gate = foreignGateLines(ref, target, "      ");
      out.push(...repositoryProbe(target, "em", values, valuesExpr(ref), gate, "    "));
      return;
    }
    out.push(
      `    const ${values} = ${valuesExpr(ref)};`,
      `    if (${values}.length > 0) {`,
      ...foreignGateLines(ref, target, "      "),
      `      const found = await em.count(${rowRef(rowClassOf(ref.target))}, { id: { $in: [...new ${jsGlobal("Set")}(${values})] } }${hasTenantRegistry(target) ? ", { filters: false }" : ""});`,
      `      if (found !== new ${jsGlobal("Set")}(${values}).size) throw ${REFUSE}();`,
      `    }`,
    );
  });
  return out;
}
