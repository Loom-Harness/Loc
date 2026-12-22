// The read port of a context: what the contexts of a deployable's OTHER
// databases read of it.
//
// A deployable may keep its contexts in several databases (`databasesOf`).  No
// query and no transaction spans two of them, so a context reaches the rows of
// a context in another database only through the port generated in that
// producer's own folder.  The port runs on the producer's database and applies
// the producer's read contract inside itself (its by-id read gate, its row
// scope and its masks), so a reader holds no table, scope or repository of the
// producer and has nothing to forget.
//
// `readPorts` lists, per producer, exactly the reads some hosted context makes:
//
//   - `admits`: a save of a persisted `X id` asks whether every id names a row
//     the caller may read (`foreignReferences` → `reach: "port"`);
//   - `rows`: a projection's `join` reads rows by id.  Each row carries only the
//     members some join reads, with every masked one withheld from a caller its
//     mask refuses;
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
import { walkExprDeep } from "../util/walk.js";
import { type GatheredSource, gatheredRead, producerReadContract } from "./gathered-read.js";
import type { ReadMask } from "./mask-points.js";
import { foreignReferences } from "./ref-scope.js";

/** One aggregate whose ids a save in another database checks. */
export interface ReadPortAggregate<A extends AggregateIR = AggregateIR> {
  aggregate: A;
  /** The producer's by-id read gate, evaluated as the caller; undefined when
   *  ungated. */
  gate?: ExprIR;
}

/** One member a reader takes off a joined row. */
export interface JoinedMember {
  name: string;
  /** A `function` of the aggregate, read by calling it. */
  call: boolean;
}

/** One aggregate whose rows a join in another database reads by id. */
export interface ReadPortRows<A extends AggregateIR = AggregateIR> extends ReadPortAggregate<A> {
  /** The members the joins read, once each. */
  members: JoinedMember[];
  /** The masks over those members. */
  masks: ReadMask[];
}

/** The port of one producer context. */
export interface ReadPort<C extends BoundedContextIR = BoundedContextIR> {
  context: C;
  admits: ReadPortAggregate<C["aggregates"][number]>[];
  rows: ReadPortRows<C["aggregates"][number]>[];
  /** The projections of other contexts whose `from` query runs here. */
  sources: ProjectionIR[];
}

/** The members projection `p` reads off the row it joins as `alias`: in its
 *  `select`s, and in the reference of a later join that follows this one. */
export function joinedMembers(p: ProjectionIR, alias: string): JoinedMember[] {
  const out = new Map<string, JoinedMember>();
  const exprs = [
    ...(p.query?.selects ?? []).map((s) => s.expr),
    ...(p.query?.joins ?? []).map((j) => j.idRef),
  ];
  for (const e of exprs) {
    walkExprDeep(e, (n) => {
      if (n.kind !== "member" && n.kind !== "method-call") return;
      if (n.receiver.kind !== "ref" || n.receiver.name !== alias) return;
      const call = n.kind === "method-call";
      out.set(`${n.member}${call ? "()" : ""}`, { name: n.member, call });
    });
  }
  return [...out.values()];
}

/** Whether mask `m` covers member `r`. */
export function maskCovers(m: ReadMask, r: JoinedMember): boolean {
  return m.name === r.name && (m.call === true) === r.call;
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
  const joined = new Map<string, { source: GatheredSource; members: JoinedMember[] }[]>();
  const sources = new Map<string, ProjectionIR[]>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      for (const ref of foreignReferences(agg, ctx, contexts, deployment)) {
        if (ref.reach === "port") admitted.add(`${ref.context}.${ref.target}`);
      }
    }
    for (const p of ctx.projections ?? []) {
      for (const source of gatheredRead<BoundedContextIR>(p, ctx, { contexts, deployment })) {
        if (source.form !== "readPort") continue;
        if (source.role === "from") {
          sources.set(source.context, [...(sources.get(source.context) ?? []), p]);
          continue;
        }
        const key = `${source.context}.${source.aggregate.name}`;
        const members = joinedMembers(p, source.alias!);
        joined.set(key, [...(joined.get(key) ?? []), { source, members }]);
      }
    }
  }
  return contexts.flatMap((context) => {
    const admits = context.aggregates
      .filter((a) => admitted.has(`${context.name}.${a.name}`))
      .map((aggregate) => {
        const repo = context.repositories.find((r) => r.aggregateName === aggregate.name);
        const gate = byIdRouteFind(repo)?.requires;
        return { aggregate, ...(gate ? { gate } : {}) };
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
          masks: contract.masks.filter((m) => members.some((r) => maskCovers(m, r))),
        },
      ];
    });
    const from = sources.get(context.name) ?? [];
    return admits.length + rows.length + from.length > 0
      ? [{ context, admits, rows, sources: from }]
      : [];
  });
}
