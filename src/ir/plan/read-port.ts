// The read port of a context: what the contexts of a deployable's OTHER
// databases read of it.
//
// A deployable may keep its contexts in several databases (`databasesOf`).  No
// query and no transaction spans two of them, so a context reaches the rows of
// a context in another database only through the port generated in that
// producer's own folder.  The port runs on the producer's database and applies
// the producer's by-id read gate and its row scope inside itself, so a reader
// holds no table, scope or repository of the producer.  A masked member crosses
// as it is stored: what the projection computes from one is nulled in its own
// row, wherever the row it was read off lives (`ProjectionQueryIR.rowMasks`).
//
// `readPorts` lists, per producer, exactly the reads some hosted context makes:
//
//   - `admits`: a save of a persisted `X id` asks whether every id names a row
//     the caller may read (`foreignReferences` → `reach: "port"`), and the save of a
//     workflow's state or a fold's row asks the same (`stateReferences`);
//   - `rows`: a projection's `join` reads rows by id.  Each row carries only the
//     members some join reads, or is the row itself where one is handed on whole;
//   - `sources`: a projection's `from` aggregates the producer's rows in SQL.
//     The whole query runs in the port; the reader gets its result.
//
// A producer nobody reads across databases has no port.

import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  ProjectionIR,
  SystemIR,
} from "../types/loom-ir.js";
import { byIdRouteFind } from "../util/read-gates.js";
import { hasTenantRegistry } from "../util/tenant-stance.js";
import { concretes, gatheredRecord, recordMembers } from "./disclosures.js";
import { findLadder, ladderPredicates } from "./gate-ladder.js";
import {
  type GatheredSource,
  gatheredRead,
  type JoinedMember,
  joinedMembers,
  producerReadContract,
} from "./gathered-read.js";
import { contextStateReferences, foreignReferences } from "./ref-scope.js";

/** One aggregate whose ids a save in another database checks. */
export interface ReadPortAggregate<A extends AggregateIR = AggregateIR> {
  aggregate: A;
  /** The producer's by-id read gate, evaluated as the caller; undefined when
   *  ungated. */
  gate?: ExprIR;
  /** The tenancy registry: global from any context, so a reference to it asks
   *  only whether the tenant exists, under no gate and no read scope. */
  existsOnly?: true;
  /** A workflow's or a fold's save in another database asks it too: for a reaction,
   *  whether another tenant owns one of the rows. */
  rivals?: true;
}

/** One aggregate whose rows a join in another database reads by id. */
export interface ReadPortRows<A extends AggregateIR = AggregateIR> extends ReadPortAggregate<A> {
  /** The members the joins read, once each. */
  members: JoinedMember[];
  /** A join hands the row on as a value, so it is answered as it is. */
  whole: boolean;
  /** The concretes of an abstract base whose rows a reader records: a record
   *  names the one a row is. */
  concretes?: string[];
}

/** The port of one producer context. */
export interface ReadPort<C extends BoundedContextIR = BoundedContextIR> {
  context: C;
  admits: ReadPortAggregate<C["aggregates"][number]>[];
  rows: ReadPortRows<C["aggregates"][number]>[];
  /** The projections of other contexts whose `from` query runs here. */
  sources: ProjectionIR[];
}

/** Whether a reference to `aggregate` asks only that the row exists: the tenancy
 *  registry, which a row of any tenant may name. */
export function admitsByExistence(aggregate: Pick<AggregateIR, "capabilities">): boolean {
  return hasTenantRegistry(aggregate);
}

/** The read ports deployable `dep` needs, in hosting order, over the hosted
 *  `contexts`. */
export function readPorts<C extends BoundedContextIR>(
  contexts: readonly C[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
  },
): ReadPort<C>[] {
  const admitted = new Set<string>();
  const rivals = new Set<string>();
  const joined = new Map<
    string,
    { source: GatheredSource; members: JoinedMember[]; whole: boolean }[]
  >();
  const recorded = new Set<string>();
  const sources = new Map<string, ProjectionIR[]>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      for (const ref of foreignReferences(agg, ctx, contexts, deployment)) {
        if (ref.reach === "port") admitted.add(`${ref.context}.${ref.target}`);
      }
    }
    for (const ref of contextStateReferences(ctx, contexts, deployment)) {
      if (ref.reach !== "port") continue;
      admitted.add(`${ref.context}.${ref.target}`);
      if (ref.owned) rivals.add(`${ref.context}.${ref.target}`);
    }
    for (const p of ctx.projections ?? []) {
      for (const source of gatheredRead<BoundedContextIR>(p, ctx, { contexts, deployment })) {
        if (source.form !== "readPort") continue;
        if (source.role === "from") {
          sources.set(source.context, [...(sources.get(source.context) ?? []), p]);
          continue;
        }
        const key = `${source.context}.${source.aggregate.name}`;
        const row = gatheredRecord(p, ctx, contexts)?.sources.find((s) => s.alias === source.alias);
        const read = joinedMembers(p, source.alias!);
        const members = [
          ...read.members,
          ...(row ? recordMembers(row) : []).map((name) => ({ name, call: false })),
        ];
        if (row && source.aggregate.isAbstract) recorded.add(key);
        joined.set(key, [...(joined.get(key) ?? []), { source, members, whole: read.whole }]);
      }
    }
  }
  return contexts.flatMap((context) => {
    const admits = context.aggregates
      .filter((a) => admitted.has(`${context.name}.${a.name}`))
      .map((aggregate) => {
        if (admitsByExistence(aggregate)) return { aggregate, existsOnly: true as const };
        const repo = context.repositories.find((r) => r.aggregateName === aggregate.name);
        const [gate] = ladderPredicates(findLadder(byIdRouteFind(repo)));
        const asked = rivals.has(`${context.name}.${aggregate.name}`);
        return {
          aggregate,
          ...(gate ? { gate } : {}),
          ...(asked ? { rivals: true as const } : {}),
        };
      });
    const rows = context.aggregates.flatMap((aggregate) => {
      const reads = joined.get(`${context.name}.${aggregate.name}`);
      if (!reads) return [];
      const members = [
        ...new Map(
          reads.flatMap((r) => r.members).map((m) => [`${m.name}${m.call ? "()" : ""}`, m]),
        ).values(),
      ];
      const contract = producerReadContract(reads[0]!.source);
      return [
        {
          aggregate,
          ...(contract.gate ? { gate: contract.gate } : {}),
          members,
          whole: reads.some((r) => r.whole),
          ...(recorded.has(`${context.name}.${aggregate.name}`)
            ? { concretes: concretes(aggregate, context).map((c) => c.name) }
            : {}),
        },
      ];
    });
    const from = sources.get(context.name) ?? [];
    return admits.length + rows.length + from.length > 0
      ? [{ context, admits, rows, sources: from }]
      : [];
  });
}
