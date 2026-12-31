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
// Only a reference the save CHANGES is probed: a value the aggregate's stored
// rows already hold in that field is left alone, so a row stays writable for a
// caller who cannot read what it already points at.  The stored values are read
// inside the save, scoped to this aggregate's own rows (its root row, its pivot
// rows, or the part rows that chain up to its id), never taken from the caller.
// A reference inside a value object is read off the value object, and its stored
// value off the column `storedReference` names: the row's own, or one of the child
// table a list of value objects has.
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
  inValueObject,
  type ReferenceStep,
  referencePath,
  type ScopedReference,
  storedReference,
  unkeyedReferences,
} from "../../ir/plan/ref-scope.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { hasTenantRegistry } from "../../ir/util/tenant-stance.js";
import { wireFixedDetail } from "../../ir/util/wire-policy.js";
import { nestedKey } from "../../util/naming.js";
import { escapeTargetFieldMember } from "../../util/target-identifiers.js";
import { jsGlobal } from "../_imports/ts.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../_persistence/pg-sqlstate.js";
import { tsTableConst } from "../_symbols/plan.js";
import {
  joinRowClassOf,
  partRowClassOf,
  rowClassOf,
  valueCollectionRowClassOf,
} from "./emit/mikroorm-entities.js";
import { rowRef } from "./emit/mikroorm-shared.js";
import {
  admitsMethod,
  byIdThroughRepository,
  readPortRef,
  repositoryClass,
} from "./emit/read-port.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { OWN_CALLER, openOnWork, WORK_USER } from "./open-repository.js";
import { drizzlePartRows, mikroPartRows, type PartPlace, placesBelow } from "./part-rows.js";
import { mikroCount, probedRows } from "./referenced-rows.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { associationsOf } from "./repository-associations-builder.js";
import {
  anyScope,
  drizzleKindPredicate,
  drizzleRowsScope,
  readScopeUsesPrincipal,
  repoTableName,
} from "./repository-find-predicate.js";
import { DB, T } from "./ts-symbols.js";
import { tsNot, tsPlain } from "./ts-syntax.js";

/** A reference into another context the save checks, with the producer's
 *  context (its tables and read scope, or its read port). */
export interface ForeignProbe {
  ref: ForeignReference;
  target: EnrichedAggregateIR;
  producer: EnrichedBoundedContextIR;
}

/** The name of the module-level helper a repository with admitted references
 *  declares. */
export const REFUSE = "danglingReferenceError";

/** A same-context reference the save probes.  `kindOnly`: the target is global,
 *  so only the row and its subtype are asked, not the scope its reads carry. */
interface OwnProbe {
  ref: ScopedReference;
  kindOnly: boolean;
}

const ownProbes = (agg: AggregateIR, ctx: BoundedContextIR): OwnProbe[] => [
  ...admittedReferences(agg, ctx).map((ref) => ({ ref, kindOnly: false })),
  ...unkeyedReferences(agg, ctx).map((ref) => ({ ref, kindOnly: true })),
];

/** True when `agg`'s save probes at least one reference. */
export function hasAdmittedReferences(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): boolean {
  return ownProbes(agg, ctx).length > 0 || foreign.length > 0;
}

/** The module-level helper: the refusal a probe miss throws.  Empty when the
 *  aggregate admits no reference, so its repository is unchanged. */
export function refAdmissionHelper(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): string[] {
  return hasAdmittedReferences(agg, ctx, foreign) ? danglingReferenceErrorLines() : [];
}

/** The refusal itself, as a module-level function. */
export function danglingReferenceErrorLines(): string[] {
  return [
    "/** A reference to a row the write may not name: outside the row's tenant,",
    " *  or one the caller could not read.  It carries the foreign-key violation",
    " *  SQLSTATE, so it is answered exactly as a reference to a row that does",
    " *  not exist. */",
    `function ${REFUSE}(): ${jsGlobal("Error")} {`,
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
    const values = referencedIdsLocal(r, i);
    const held = `__held__${i}`;
    const fresh = `__fresh__${i}`;
    if (throughRepository(target)) {
      const stored = { held, fresh, lines: drizzleHeldLines(r, agg, ctx, "tx", held, "        ") };
      const nobody = kindOnly ? [] : nobodyLines(target, ctx, undefined, OWN_CALLER, "          ");
      out.push(...repositoryProbe(target, values, valuesExpr(r), stored, nobody, "      "));
      return;
    }
    const rows = probedRows(target, ctx);
    const table = `${T.schema}.${repoTableName(rows[0]!, ctx)}`;
    const scope = kindOnly
      ? anyScope(rows.map((row) => drizzleKindPredicate(row, ctx)))
      : drizzleRowsScope(rows, ctx, OWN_CALLER);
    const named = `${T.inArray}(${table}.id, ${fresh})`;
    const where = scope ? `${T.and}(${named}, ${scope})` : named;
    out.push(
      `      const ${values} = ${valuesExpr(r)};`,
      `      if (${values}.length > 0) {`,
      ...drizzleHeldLines(r, agg, ctx, "tx", held, "        "),
      `        const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
      `        if (${fresh}.length > 0) {`,
      ...(kindOnly ? [] : nobodyLines(target, ctx, undefined, OWN_CALLER, "          ")),
      `          const found = await tx.select({ id: ${table}.id }).from(${table}).where(${where});`,
      `          if (new ${jsGlobal("Set")}(found.map((row) => row.id as string)).size !== new ${jsGlobal("Set")}(${fresh}).size) throw ${REFUSE}();`,
      `        }`,
      `      }`,
    );
  });
  probedHere(foreign).forEach((probe, i) => {
    const { ref, target, producer } = probe;
    const values = referencedIdsLocal(ref, i, true);
    const held = `__held__0${i}`;
    const fresh = `__fresh__0${i}`;
    if (throughRepository(target)) {
      const stored = {
        held,
        fresh,
        lines: drizzleHeldLines(ref, agg, ctx, "tx", held, "        "),
      };
      const gate = foreignGateLines(probe, "          ");
      out.push(...repositoryProbe(target, values, valuesExpr(ref), stored, gate, "      "));
      return;
    }
    const rows = probedRows(target, producer);
    const table = `${T.schema}.${repoTableName(rows[0]!, producer)}`;
    const scope = hasTenantRegistry(target)
      ? undefined
      : drizzleRowsScope(rows, producer, OWN_CALLER);
    const where = scope
      ? `${T.and}(${T.inArray}(${table}.id, ${fresh}), ${scope})`
      : `${T.inArray}(${table}.id, ${fresh})`;
    out.push(
      `      const ${values} = ${valuesExpr(ref)};`,
      `      if (${values}.length > 0) {`,
      ...drizzleHeldLines(ref, agg, ctx, "tx", held, "        "),
      `        const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
      `        if (${fresh}.length > 0) {`,
      ...foreignGateLines(probe, "          "),
      `          const found = await tx.select({ id: ${table}.id }).from(${table}).where(${where});`,
      `          if (new ${jsGlobal("Set")}(found.map((row) => row.id as string)).size !== new ${jsGlobal("Set")}(${fresh}).size) throw ${REFUSE}();`,
      `        }`,
      `      }`,
    );
  });
  return out;
}

/** The containment chain of a part reference as places, root first. */
function partChain(
  r: Omit<ScopedReference, "scope">,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): PartPlace[] {
  const out: PartPlace[] = [];
  for (const step of r.via)
    out.push(placesBelow(agg, ctx, out.at(-1)).find((p) => p.containment.name === step.contain)!);
  return out;
}

/** `const <held> = new Set(…)`: the values this aggregate's stored rows hold in
 *  the reference's field, read through drizzle handle `db`.  A new row holds
 *  none, so every reference of a create is probed. */
function drizzleHeldLines(
  r: Omit<ScopedReference, "scope">,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  db: string,
  held: string,
  pad: string,
): string[] {
  const set = `new ${jsGlobal("Set")}`;
  const out: string[] = [];
  const assoc = refListOf(r, agg);
  if (assoc) {
    const join = `${T.schema}.${joinTableConstName(assoc)}`;
    out.push(
      `${pad}const ${held} = ${set}((await ${db}.select({ ref: ${join}.${joinColumnName(assoc.targetFk)} }).from(${join}).where(${T.eq}(${join}.${joinColumnName(assoc.ownerFk)}, aggregate.id as string))).map((row) => row.ref as string));`,
    );
    return out;
  }
  const chain = partChain(r, agg, ctx);
  const { list, prop } = storedReference(r, chain.at(-1)?.part ?? agg, ctx);
  const refs = (table: string, where: string): string =>
    `${pad}const ${held} = ${set}((await ${db}.select({ ref: ${table}.${prop} }).from(${table}).where(${where})).map((row) => row.ref as string));`;
  const listed = list && `${T.schema}.${list.tableConst}`;
  if (r.via.length === 0) {
    if (listed) out.push(refs(listed, `${T.eq}(${listed}.parentId, aggregate.id as string)`));
    else {
      const own = `${T.schema}.${tsTableConst(tableOwnerName(agg, ctx.aggregates))}`;
      out.push(refs(own, `${T.eq}(${own}.id, aggregate.id as string)`));
    }
    return out;
  }
  const tableOf = (p: PartPlace): string => `${T.schema}.${tsTableConst(p.part.name)}`;
  const rowsIn = (p: PartPlace, ids: string): string => drizzlePartRows(p, tableOf(p), { ids });
  let parents = "[aggregate.id as string]";
  // The rows of the last part are what is asked, unless they own the list that is.
  (listed ? chain : chain.slice(0, -1)).forEach((place, depth) => {
    const ids = `__parentIds__${depth}`;
    const table = tableOf(place);
    out.push(
      `${pad}const ${ids} = (await ${db}.select({ id: ${table}.id }).from(${table}).where(${rowsIn(place, parents)})).map((row) => row.id as string);`,
    );
    parents = ids;
  });
  const last = chain[chain.length - 1]!;
  out.push(
    listed
      ? refs(listed, `${T.inArray}(${listed}.parentId, ${parents})`)
      : refs(tableOf(last), rowsIn(last, parents)),
  );
  return out;
}

/** The pivot table of a root's own `X id[]`. */
const refListOf = (r: Omit<ScopedReference, "scope">, agg: EnrichedAggregateIR) =>
  r.via.length === 0 && r.collection && !inValueObject(r)
    ? associationsOf(agg).find((a) => a.fieldName === referencePath(r))
    : undefined;

/** The MikroORM twin of {@link drizzleHeldLines}.  The read ignores the row
 *  filters and runs on its own fork, so it sees the stored values and leaves
 *  the save's identity map alone. */
function mikroHeldLines(
  r: Omit<ScopedReference, "scope">,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  held: string,
  pad: string,
): string[] {
  const set = `new ${jsGlobal("Set")}`;
  const em = "__storedEm";
  const read = (cls: string, where: string): string =>
    `(await ${em}.find(${cls}, ${where}, { filters: false }))`;
  const out = [`${pad}const ${em} = em.fork({ keepTransactionContext: true });`];
  const assoc = refListOf(r, agg as EnrichedAggregateIR);
  if (assoc) {
    const rows = read(
      rowRef(joinRowClassOf(assoc)),
      `{ ${joinColumnName(assoc.ownerFk)}: aggregate.id as string }`,
    );
    out.push(
      `${pad}const ${held} = ${set}(${rows}.map((row) => row.${joinColumnName(assoc.targetFk)} as string));`,
    );
    return out;
  }
  const chain = partChain(r, agg, ctx);
  const { list, prop } = storedReference(r, chain.at(-1)?.part ?? agg, ctx);
  const refs = (rows: string): string =>
    `${pad}const ${held} = ${set}(${rows}.map((row) => row.${prop} as string));`;
  const listed = list && rowRef(valueCollectionRowClassOf(list));
  if (r.via.length === 0) {
    out.push(
      refs(
        listed
          ? read(listed, "{ parentId: aggregate.id as string }")
          : read(rowRef(rowClassOf(agg.name)), "{ id: aggregate.id as string }"),
      ),
    );
    return out;
  }
  const rowsIn = (p: PartPlace, ids: string): string =>
    read(rowRef(partRowClassOf(p.part.name)), mikroPartRows(p, `{ $in: ${ids} }`));
  let parents = "[aggregate.id as string]";
  (listed ? chain : chain.slice(0, -1)).forEach((place, depth) => {
    const ids = `__parentIds__${depth}`;
    out.push(`${pad}const ${ids} = ${rowsIn(place, parents)}.map((row) => row.id);`);
    parents = ids;
  });
  out.push(
    refs(
      listed
        ? read(listed, `{ parentId: { $in: ${parents} } }`)
        : rowsIn(chain[chain.length - 1]!, parents),
    ),
  );
  return out;
}

/** The foreign references the save probes on its own storage. */
const probedHere = (foreign: readonly ForeignProbe[]): readonly ForeignProbe[] =>
  foreign.filter((f) => f.ref.reach === "checked");

/** The checks of the references whose target lives in another database, ahead
 *  of the save transaction (4-space indent).  The port owns the producer's
 *  database handle; the stored values come off the writer's own `work`. */
export function refPortLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  foreign: readonly ForeignProbe[],
  adapter: "drizzle" | "mikroorm",
): string[] {
  return foreign
    .filter((f) => f.ref.reach === "port")
    .flatMap(({ ref, target, producer }, i) => {
      const held = `__heldPort__${i}`;
      const values = `__${localStem(ref)}PortIds__${i}`;
      const fresh = `__freshPort__${i}`;
      return [
        `    const ${values} = ${valuesExpr(ref)};`,
        `    if (${values}.length > 0) {`,
        ...(adapter === "drizzle"
          ? [
              `      const ${held} = await this.#work.run(async (handle) => {`,
              `        const db = ${T.sqlOf}<${DB}>(handle);`,
              ...drizzleHeldLines(ref, agg, ctx, "db", held, "        "),
              `        return ${held};`,
              `      });`,
            ]
          : [
              `      const ${held} = await this.#query(async (em) => {`,
              ...mikroHeldLines(ref, agg, ctx, held, "        "),
              `        return ${held};`,
              `      });`,
            ]),
        `      const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
        `      if (${fresh}.length > 0 && !(await ${readPortRef(producer.name)}.${admitsMethod(target)}(this.#work, ${fresh}))) throw ${REFUSE}();`,
        `    }`,
      ];
    });
}

const throughRepository = (target: AggregateIR): boolean =>
  byIdThroughRepository(target, admitsByExistence(target));

/** A probe of a target its repository reads: the ids it answers, on the save's
 *  own transaction (its `work`), for the values the stored row does not hold
 *  (`stored`). */
function repositoryProbe(
  target: AggregateIR,
  values: string,
  read: string,
  stored: { held: string; fresh: string; lines: readonly string[] },
  gate: readonly string[],
  pad: string,
): string[] {
  const set = jsGlobal("Set");
  const { held, fresh } = stored;
  return [
    `${pad}const ${values} = ${read};`,
    `${pad}if (${values}.length > 0) {`,
    ...stored.lines,
    `${pad}  const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
    `${pad}  if (${fresh}.length > 0) {`,
    ...gate,
    `${pad}    const wanted = [...new ${set}(${fresh})].map((id) => ${T.Ids}.${target.name}Id(id));`,
    `${pad}    const found = await ${openOnWork(repositoryClass(target.name))}.findManyByIds(wanted);`,
    `${pad}    if (found.length !== wanted.length) throw ${REFUSE}();`,
    `${pad}  }`,
    `${pad}}`,
  ];
}

/** Refuses a reference saved by a caller who is not signed in, when the target's read
 *  `gate` or read scope asks who the caller is: nobody may read such a row, so it is
 *  answered as a missing one. */
export function nobodyLines(
  target: EnrichedAggregateIR,
  producer: EnrichedBoundedContextIR,
  gate: ExprIR | undefined,
  caller: string,
  pad: string,
): string[] {
  const asks =
    (gate && exprUsesCurrentUser(gate)) ||
    probedRows(target, producer).some((r) => readScopeUsesPrincipal(r, producer));
  return asks
    ? [`${pad}if (${T.stampedBy}(${caller}).currentUser === null) throw ${REFUSE}();`]
    : [];
}

/** The producer's read gate on a foreign reference, as the caller: a refused
 *  caller names no row of it. */
function foreignGateLines({ ref, target, producer }: ForeignProbe, pad: string): string[] {
  if (hasTenantRegistry(target)) return [];
  const nobody = nobodyLines(target, producer, ref.gate, OWN_CALLER, pad);
  if (!ref.gate) return nobody;
  const gate = renderModuleExpr(ref.gate, { thisName: "this", principalExpr: WORK_USER });
  return [...nobody, `${pad}if (${tsNot(tsPlain(gate))}) throw ${REFUSE}();`];
}

/** The local holding the ids a save probes, after the field that carries them
 *  (`customerId`, `customerIds` → `customerIds`).  Reserved spelling, numbered
 *  by probe: two parts may each carry a `productId`. */
function referencedIdsLocal(
  r: Pick<ScopedReference, "path">,
  probe: number,
  foreign = false,
): string {
  // `__00`, `__01`: a foreign probe's number is never an own one's.
  return `__${localStem(r)}Ids__${foreign ? "0" : ""}${probe}`;
}

const localStem = (r: Pick<ScopedReference, "path">): string =>
  r.path
    .map((s) => s.name)
    .reduce(nestedKey)
    .replace(/Ids?$/, "");

/** The reference values the row holds, as a `string[]` with absent ones
 *  dropped. */
function valuesExpr(r: Omit<ScopedReference, "scope">): string {
  const member = (n: string): string => escapeTargetFieldMember("ts", n);
  if (r.via.length === 0 && !inValueObject(r)) {
    const field = `aggregate.${member(referencePath(r))}`;
    return r.collection
      ? `(${field} ?? []).map((v) => v as string)`
      : `[${field}].filter((v) => v != null).map((v) => v as string)`;
  }
  let expr = "[aggregate]";
  for (const step of r.via) {
    const m = member(step.contain);
    expr += step.collection
      ? `.flatMap((o) => o.${m})`
      : `.flatMap((o) => (o.${m} == null ? [] : [o.${m}]))`;
  }
  return `${expr}${idsBelow(r.path)}.filter((v) => v != null).map((v) => v as string)`;
}

/** What follows a list of records to answer the ids at `path` below each. */
export function idsBelow(path: readonly ReferenceStep[]): string {
  return path
    .map((step, i) => {
      const m = `o.${escapeTargetFieldMember("ts", step.name)}`;
      if (step.collection) return `.flatMap((o) => ${m}${step.optional ? " ?? []" : ""})`;
      return i === path.length - 1 || !step.optional
        ? `.map((o) => ${m})`
        : `.flatMap((o) => (${m} == null ? [] : [${m}]))`;
    })
    .join("");
}

/** The MikroORM twin of {@link refAdmissionLines}, at the head of the save
 *  transaction (4-space indent, the forked `em` in scope).  `em.count` keeps the
 *  target Row's schema filters on, which carry its read scope. */
export function mikroRefAdmissionLines(
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
  foreign: readonly ForeignProbe[] = [],
): string[] {
  const out: string[] = [];
  ownProbes(agg, ctx).forEach(({ ref: r, kindOnly }, i) => {
    const values = referencedIdsLocal(r, i);
    const held = `__held__${i}`;
    const fresh = `__fresh__${i}`;
    const own = ctx.aggregates.find((a) => a.name === r.target)!;
    if (throughRepository(own)) {
      const stored = { held, fresh, lines: mikroHeldLines(r, agg, ctx, held, "      ") };
      const nobody = kindOnly ? [] : nobodyLines(own, ctx, undefined, OWN_CALLER, "        ");
      out.push(...repositoryProbe(own, values, valuesExpr(r), stored, nobody, "    "));
      return;
    }
    out.push(
      `    const ${values} = ${valuesExpr(r)};`,
      `    if (${values}.length > 0) {`,
      ...mikroHeldLines(r, agg, ctx, held, "      "),
      `      const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
      `      if (${fresh}.length > 0) {`,
      ...(kindOnly ? [] : nobodyLines(own, ctx, undefined, OWN_CALLER, "        ")),
      `        const found = ${mikroCount("em", probedRows(own, ctx), `[...new ${jsGlobal("Set")}(${fresh})]`, kindOnly)};`,
      `        if (found !== new ${jsGlobal("Set")}(${fresh}).size) throw ${REFUSE}();`,
      `      }`,
      `    }`,
    );
  });
  probedHere(foreign).forEach((probe, i) => {
    const { ref, target } = probe;
    const values = referencedIdsLocal(ref, i, true);
    const held = `__held__0${i}`;
    const fresh = `__fresh__0${i}`;
    if (throughRepository(target)) {
      const stored = { held, fresh, lines: mikroHeldLines(ref, agg, ctx, held, "      ") };
      const gate = foreignGateLines(probe, "        ");
      out.push(...repositoryProbe(target, values, valuesExpr(ref), stored, gate, "    "));
      return;
    }
    out.push(
      `    const ${values} = ${valuesExpr(ref)};`,
      `    if (${values}.length > 0) {`,
      ...mikroHeldLines(ref, agg, ctx, held, "      "),
      `      const ${fresh} = ${values}.filter((v) => !${held}.has(v));`,
      `      if (${fresh}.length > 0) {`,
      ...foreignGateLines(probe, "        "),
      `        const found = ${mikroCount("em", probedRows(target, probe.producer), `[...new ${jsGlobal("Set")}(${fresh})]`, hasTenantRegistry(target))};`,
      `        if (found !== new ${jsGlobal("Set")}(${fresh}).size) throw ${REFUSE}();`,
      `      }`,
      `    }`,
    );
  });
  return out;
}
