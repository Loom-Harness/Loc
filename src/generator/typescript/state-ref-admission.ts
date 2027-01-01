// Reference admission on the save of a record that is no aggregate: a workflow's
// state row, the events a stream stores (a workflow's or an aggregate's), a folded
// projection's row
// (docs/tenancy.md → "Reference admission"; the decision is `stateReferences` in
// `src/ir/plan/ref-scope.ts`).
//
// A store file declares one `admits<Target>` per referenced aggregate and calls it in
// the save, before the write, with the references the record does not hold yet:
//
//   await admitsNote(work, added([state.note], [held?.note]));
//
// A save for a request admits what an aggregate's save admits: a row the caller may
// read.  A save for a reaction refuses a row of another tenant and admits a missing
// one, which an event may name.  The refusal is an aggregate's, so a request answers
// it as a dangling reference and a delivery fails.

import {
  inValueObject,
  referencedRows,
  referencePath,
  type StateReference,
} from "../../ir/plan/ref-scope.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { escapeTargetFieldMember } from "../../util/target-identifiers.js";
import { ref as symbolRef } from "../_imports/symbol.js";
import { jsGlobal, tsNamed } from "../_imports/ts.js";
import { acrossTenants } from "./emit/database-handle.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { rowRef } from "./emit/mikroorm-shared.js";
import {
  admitsMethod,
  readPortRef,
  byIdThroughRepository as readsThroughRepository,
  repositoryClass,
  rivalMethod,
  rowTenantsExpr,
} from "./emit/read-port.js";
import { NODE_MODULES } from "./layout.js";
import { openOnWork, STORE_WORK } from "./open-repository.js";
import { danglingReferenceErrorLines, idsBelow, nobodyLines, REFUSE } from "./ref-admission.js";
import { probedRows } from "./referenced-rows.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { drizzleRowsScope, repoTableName } from "./repository-find-predicate.js";
import { T, TT } from "./ts-symbols.js";
import { tsNot, tsPlain } from "./ts-syntax.js";

/** A reference a store's save checks, with its target. */
export interface StateProbe {
  readonly ref: StateReference;
  readonly target: EnrichedAggregateIR;
  readonly producer: EnrichedBoundedContextIR;
  /** The property of the record's row that stores the reference.  A stored event
   *  has none: it is read whole. */
  readonly stored: () => string;
  /** Row-level security is on: the database shows a caller no row of another tenant. */
  readonly rowsSecured?: boolean;
}

/** The references a stored event of an aggregate's stream holds. */
export interface StreamProbes {
  readonly event: string;
  readonly probes: readonly StateProbe[];
}

const admitsFn = (target: { name: string }): string => `admits${target.name}`;

/** `const found = …;`: the ids among `ids` the caller of `work` may read. */
function foundLines(probe: StateProbe, usingMikro: boolean): string[] {
  const { target, producer } = probe;
  const set = `new ${jsGlobal("Set")}<string>`;
  if (readsThroughRepository(target, false))
    return [
      `  const found = ${set}((await ${openOnWork(repositoryClass(target.name))}.findManyByIds(ids.map((id) => ${T.Ids}.${target.name}Id(id)))).map((row) => row.id as string));`,
    ];
  const rows = probedRows(target, producer);
  if (usingMikro)
    return [
      "  const found = await work.run(async (handle) => {",
      `    const db = ${symbolRef(tsNamed(NODE_MODULES.callerFilters, "managerFor"))}(${T.sqlOf}<${TT.EntityManager}>(handle), work.caller);`,
      ...(rows.length === 1
        ? [
            `    return ${set}((await db.find(${rowRef(rowClassOf(rows[0]!.name))}, { id: { $in: [...ids] } })).map((row) => row.id));`,
          ]
        : [
            `    const found = ${set}();`,
            ...rows.map(
              (r) =>
                `    for (const row of await db.find(${rowRef(rowClassOf(r.name))}, { id: { $in: [...ids] } })) found.add(row.id);`,
            ),
            "    return found;",
          ]),
      "  });",
    ];
  const table = `${T.schema}.${repoTableName(rows[0]!, producer)}`;
  const scope = drizzleRowsScope(rows, producer, "work.caller");
  return [
    "  const found = await work.run(async (handle) => {",
    `    const db = ${T.sqlOf}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(handle);`,
    `    return ${set}((await db.select({ id: ${table}.id }).from(${table}).where(${T.and}(${T.inArray}(${table}.id, [...ids]), ${scope}))).map((row) => row.id as string));`,
    "  });",
  ];
}

const handleLine = (usingMikro: boolean): string =>
  usingMikro
    ? `    const db = ${T.sqlOf}<${TT.EntityManager}>(handle).fork({ keepTransactionContext: true });`
    : `    const db = ${T.sqlOf}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(handle);`;

/** Whether some id names a row of another tenant, or of another type: read without the caller's scope, and
 *  answered as a yes or no. */
function rivalLines({ target, producer, rowsSecured }: StateProbe, usingMikro: boolean): string[] {
  return [
    `/** Whether some id names a ${target.name} of another tenant, or a row of another type. */`,
    `async function ${rivalMethod(target)}(work: ${STORE_WORK}, ids: readonly string[]): Promise<boolean> {`,
    `  const tenants = await ${acrossTenants(rowsSecured, "work")}.run(async (handle) => {`,
    handleLine(usingMikro),
    `    return ${rowTenantsExpr(target, producer, "[...ids]", usingMikro)};`,
    "  });",
    "  return tenants.some((tenant) => tenant !== work.caller.tenant);",
    "}",
    "",
  ];
}

function admitsLines(probe: StateProbe, usingMikro: boolean): string[] {
  const { ref, target, producer } = probe;
  const { owned } = ref;
  const head = [
    `/** Refuse a reference to a ${target.name} ${owned ? "of another tenant" : "the caller may not read"}.  An event may name a row that is`,
    " *  gone, so a reaction's missing one is let through. */",
    `async function ${admitsFn(target)}(work: ${STORE_WORK}, ids: readonly string[]): Promise<void> {`,
    "  if (ids.length === 0) return;",
  ];
  // No tenant owns the row: which rows a level narrows is asked of a user.
  const reaction = (rows: readonly string[]): readonly string[] =>
    owned ? rows : ['  if (work.caller.kind === "reaction") return;'];
  if (ref.reach === "port") {
    const port = readPortRef(producer.name);
    return [
      ...head,
      ...reaction([
        '  if (work.caller.kind === "reaction") {',
        `    if (await ${port}.${rivalMethod(target)}(work, ids)) throw ${REFUSE}();`,
        "    return;",
        "  }",
      ]),
      `  if (!(await ${port}.${admitsMethod(target)}(work, ids))) throw ${REFUSE}();`,
      "}",
      "",
    ];
  }
  const gate = ref.gate
    ? renderModuleExpr(ref.gate, { thisName: "this", principalExpr: `${T.userOf}(work.caller)` })
    : undefined;
  return [
    ...(owned ? rivalLines(probe, usingMikro) : []),
    ...head,
    ...(owned ? [] : reaction([])),
    ...nobodyLines(target, producer, ref.gate, "work.caller", "  "),
    // Where no tenant owns the row a reaction has returned by now, and tsc refuses to
    // compare the narrowed kind once more.
    ...(gate
      ? [
          `  if (${owned ? 'work.caller.kind !== "reaction" && ' : ""}${tsNot(tsPlain(gate))}) throw ${REFUSE}();`,
        ]
      : []),
    ...foundLines(probe, usingMikro),
    "  const rest = ids.filter((id) => !found.has(id));",
    "  if (rest.length === 0) return;",
    ...(owned
      ? [
          `  if (work.caller.kind !== "reaction") throw ${REFUSE}();`,
          `  if (await ${rivalMethod(target)}(work, rest)) throw ${REFUSE}();`,
        ]
      : [`  throw ${REFUSE}();`]),
    "}",
    "",
  ];
}

/** The module-level functions a store file whose saves make `probes` declares. */
export function stateRefHelpers(probes: readonly StateProbe[], usingMikro: boolean): string[] {
  if (probes.length === 0) return [];
  const targets = new Map(probes.map((p) => [p.target.name, p]));
  const set = `new ${jsGlobal("Set")}`;
  return [
    ...danglingReferenceErrorLines(),
    "/** The references among `named` that are not in `held`, once each. */",
    "function added(named: readonly unknown[], held: readonly unknown[]): string[] {",
    `  const known = ${set}(held);`,
    `  return [...${set}(named)].filter((id): id is string => typeof id === "string" && id !== "" && !known.has(id));`,
    "}",
    "",
    ...[...targets.values()].flatMap((p) => admitsLines(p, usingMikro)),
  ];
}

const member = (record: string, field: string): string =>
  `${record}.${escapeTargetFieldMember("ts", field)}`;

/** The references `record` holds, as the elements of an array literal. */
function heldBy(record: string, refs: readonly StateReference[]): string {
  return refs
    .map((r) => {
      if (inValueObject(r))
        return r.path.some((s) => s.collection)
          ? `...[${record}]${idsBelow(r.path)}`
          : [record, ...r.path.map((s) => escapeTargetFieldMember("ts", s.name))]
              .join("?.")
              .replace("?.", ".");
      const field = member(record, referencePath(r));
      return r.path[0]!.collection ? `...(${field} ?? [])` : field;
    })
    .join(", ");
}

/** One statement per reference of a state: `state`'s fields against those of the
 *  stored `held` (an expression that may be undefined).  `flat`: `state` is a row
 *  itself, which holds a value object as its columns. */
export function admitStateLines(
  probes: readonly StateProbe[],
  a: { work: string; state: string; held: string; flat: boolean; pad: string },
): string[] {
  return probes.map(({ ref, target, stored }) => {
    const nested = inValueObject(ref);
    const held = member(`${a.held}?`, stored());
    const old = !nested && ref.path[0]!.collection ? `${held} ?? []` : `[${held}]`;
    const now = nested && a.flat ? member(a.state, stored()) : heldBy(a.state, [ref]);
    return `${a.pad}await ${admitsFn(target)}(${a.work}, added([${now}], ${old}));`;
  });
}

/** The aggregate whose stream it is: a reference to itself needs no asking, and before
 *  the first append there is no row to find.  `names`: whether a reference can name it. */
interface OwnRow {
  readonly id: string;
  readonly names: (probe: StateProbe) => boolean;
}

/** One statement per aggregate the stored events of a stream name: those of `events`
 *  against those of `prior`.  The stream's key is a reference of its own. */
export function admitEventLines(
  key: readonly StateProbe[],
  events: readonly { event: string; probes: readonly StateProbe[] }[],
  a: { work: string; events: string; prior: string; pad: string; own?: OwnRow },
): string[] {
  const all = [...key, ...events.flatMap((e) => e.probes)];
  const targets = new Map(all.map((p) => [p.target.name, p]));
  return [...targets.values()].flatMap((probe, i) => {
    const { target } = probe;
    const arms = events.flatMap(({ event, probes }) => {
      const refs = probes.filter((p) => p.target.name === target.name).map((p) => p.ref);
      return refs.length > 0
        ? [`ev.type === ${JSON.stringify(event)} ? [${heldBy("ev", refs)}] : `]
        : [];
    });
    const keyed = key.some((p) => p.target.name === target.name);
    const names = `named${i}`;
    return [
      `${a.pad}const ${names} = (evs: ${TT.Events}.DomainEvent[]): unknown[] => evs.flatMap((ev): unknown[] => ${arms.join("")}[]);`,
      `${a.pad}await ${admitsFn(target)}(${a.work}, added([${keyed ? "key, " : ""}...${names}(${a.events})], [${keyed ? `...(${a.prior}.length > 0 ? [key] : []), ` : ""}${a.own?.names(probe) ? `${a.own.id}, ` : ""}...${names}(${a.prior})]));`,
    ];
  });
}

/** The row properties a store's save reads back to tell a new reference from a held one. */
export const probedFields = (probes: readonly StateProbe[]): string[] => [
  ...new Set(probes.map((p) => p.stored())),
];

/** The check ahead of an event-sourced aggregate's append, over its `pending` events.
 *  `load`: the stream's stored events.  A new stream has none. */
export function admitStreamLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  events: readonly StreamProbes[],
  a: { pending: string; load: string; pad: string },
): string[] {
  if (events.every((e) => e.probes.length === 0)) return [];
  return [
    `${a.pad}const prior = aggregate._streamVersion === 0 ? [] : ${a.load};`,
    ...admitEventLines([], events, {
      work: "work",
      events: a.pending,
      prior: "prior",
      pad: a.pad,
      own: {
        id: "aggregate.id",
        names: ({ target, producer }) =>
          producer.name === ctx.name &&
          referencedRows(target, ctx.aggregates).some((x) => x.name === agg.name),
      },
    }),
  ];
}
