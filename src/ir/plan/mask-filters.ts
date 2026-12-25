// The reads that filter or order rows by a `secret`.
//
// Which rows a read answers tells what its predicate compared: harmless for
// the hash of a token, an oracle for a four-digit code.  A `mask unless`
// member in a predicate puts its mask on the read as a gate
// (`src/ir/enrich/mask-gates.ts`).  Nobody passes a `secret`'s, so the
// predicate itself says that the answer may tell: `exposed(hash == h)`, or
// `getBy(hash: exposed(h))` where the predicate is the key's.
//
// A dead letter's `payload` is redacted as it is read, and the database
// compares it as stored, so a predicate or an order over it depends on every
// field of the event some reader may not see.
//
// A query-time projection's own filter is read with its rows
// (`projection-mask-reads.ts`).

import { storedEventField } from "../../util/builtin-aggregates.js";
import { type Label, labelOf, NOBODY, revealsToNobody } from "../enrich/mask-flow.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  RetrievalIR,
  SortTermIR,
  TypeIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { eachContextBody } from "../util/bodies.js";
import { fieldMask } from "../util/mask-of.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import { forApiRead } from "../util/wire-access.js";
import { type MaskScope, maskScope } from "./mask-scope.js";

/** One read whose answer tells what it compared a `secret` with. */
export interface SecretFilter {
  /** The criterion, the retrieval, the body that reads by key, or the
   *  aggregate whose capability filter it is. */
  unit: string;
  /** `<Entity>.<member>` of the secret. */
  via: string;
  /** `key`: the read is by a key that has the secret in it.  `storedEvent`: the
   *  read filters or orders by a stored event, `via` being a field of it. */
  by: "filter" | "key" | "order" | "storedEvent";
}

export interface SecretFilters {
  filters: SecretFilter[];
  /** Every `exposed(…)` in a read's predicate, with what it accepts. */
  waived: ReadonlyMap<ExprIR, readonly string[]>;
}

const secretsIn = (l: Label): string[] =>
  [...l].filter(([, pred]) => revealsToNobody(pred)).map(([via]) => via);

/** The entity a `sort:` term's last member belongs to, and the member. */
function sortedBy(agg: AggregateIR, term: SortTermIR, scope: MaskScope): [string, string] {
  let owner = agg.name;
  const names = term.path.map((p) => p.name);
  for (const name of names.slice(0, -1)) {
    const type = scope.fieldOf(owner, name)?.type;
    owner = scope.partOf(owner, name) ?? (type?.kind === "valueobject" ? type.name : owner);
  }
  return [owner, names.at(-1) ?? ""];
}

/** Every read of `ctx` a `secret` shapes.  `contexts` are the system's: an
 *  `exists` may read a row of another one. */
export function secretFilters(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): SecretFilters {
  const scopes = new Map(contexts.map((c) => [c, maskScope(c)] as const));
  const own = scopes.get(ctx) ?? maskScope(ctx);
  const homeOf = (owner: string): BoundedContextIR => {
    const declares = (c: BoundedContextIR): boolean =>
      [...c.aggregates.flatMap((a) => [a, ...a.parts]), ...c.valueObjects].some(
        (h) => h.name === owner,
      );
    return declares(ctx) ? ctx : (contexts.find(declares) ?? ctx);
  };
  const scopeOf = (owner: string): MaskScope => scopes.get(homeOf(owner)) ?? own;
  // The hidden fields of the events a stored-event column was found to hold.
  const inStoredEvent = new Set<string>();
  const columnLabel = (owner: string, member: string): Label => {
    const home = homeOf(owner);
    const agg = home.aggregates.find((a) => a.name === owner);
    if (!agg || storedEventField(agg) !== member) return scopeOf(owner).memberLabel(owner, member);
    const vias = home.events.flatMap((e) => {
      const shown = forApiRead(e.fields).filter((f) => !fieldMask(f));
      return e.fields.filter((f) => !shown.includes(f)).map((f) => `${e.name}.${f.name}`);
    });
    for (const via of vias) inStoredEvent.add(via);
    return new Map(vias.map((via) => [via, NOBODY] as const));
  };

  const found = new Map<string, SecretFilter>();
  const waived = new Map<ExprIR, readonly string[]>();
  const add = (read: SecretFilter): void => {
    const filter = inStoredEvent.has(read.via) ? { ...read, by: "storedEvent" as const } : read;
    found.set(JSON.stringify(filter), filter);
  };
  const predicate = (unit: string, over: string | undefined, e: ExprIR | undefined): void => {
    const scope = {
      memberLabel: (o: string | undefined, m: string): Label => {
        const owner = o ?? over;
        return owner === undefined ? new Map() : columnLabel(owner, m);
      },
      functionOf: (o: string | undefined, n: string) => {
        const owner = o ?? over;
        return owner === undefined ? undefined : scopeOf(owner).functionOf(owner, n);
      },
    };
    const label = labelOf(e, scope, (x, l) => waived.set(x, [...l.keys()]));
    for (const via of secretsIn(label)) add({ unit, via, by: "filter" });
  };
  const targetOf = (t: TypeIR): string | undefined => (t.kind === "entity" ? t.name : undefined);

  // What a named criterion inlines is reported once, at the criterion.
  const reifies = (r: Pick<RetrievalIR, "criterionRef">): boolean => r.criterionRef !== undefined;
  for (const c of ctx.criteria) predicate(c.name, targetOf(c.targetType), c.body);
  for (const r of ctx.retrievals) {
    const target = targetOf(r.targetType);
    predicate(reifies(r) ? r.criterionRef!.name : r.name, target, r.where);
    const agg = ctx.aggregates.find((a) => a.name === target);
    if (!agg) continue;
    for (const term of r.sort) {
      const [owner, member] = sortedBy(agg, term, own);
      for (const via of secretsIn(columnLabel(owner, member))) {
        add({ unit: r.name, via, by: "order" });
      }
    }
  }
  for (const a of ctx.aggregates) {
    for (const f of loweredAggregate(a).contextFilters ?? []) predicate(a.name, a.name, f);
  }

  // A read by key compares each of the key's columns with its argument.
  const keyRead = (
    unit: string,
    agg: string,
    columns: readonly string[],
    args: readonly ExprIR[],
  ): void => {
    columns.forEach((column, i) => {
      const compared = own.memberLabel(agg, column);
      const vias = secretsIn(compared);
      const arg = args[i];
      if (vias.length === 0) return;
      if (arg?.kind === "paren" && arg.exposed) waived.set(arg, [...compared.keys()]);
      else for (const via of vias) add({ unit, via, by: "key" });
    });
  };
  eachContextBody(ctx, {}, (b) => {
    if (b.alias) return;
    const unit = b.source.split("/").slice(1).join(".");
    const visit = (e: ExprIR): void => {
      if (e.kind !== "call" || e.callKind !== "repo-read" || !e.repoRead?.key) return;
      keyRead(unit, e.repoRead.aggregate, e.repoRead.key.columns, e.args);
    };
    if (b.form === "expr") walkExprDeep(b.expr, visit);
    if (b.form === "stmts") for (const s of b.stmts) walkStmtExprsDeep(s, visit);
    if (b.form !== "workflow") return;
    for (const s of b.stmts) {
      walkWorkflowStmtExprsDeep(s, visit);
      walkWorkflowStmtsDeep(s, (n) => {
        if (n.kind === "repo-let" && n.key) keyRead(unit, n.aggName, n.key.columns, n.args);
        if (n.kind === "if-let" && n.key) {
          keyRead(unit, n.aggName, n.key.columns, n.retrievalArgs);
        }
      });
    }
  });
  return { filters: [...found.values()], waived };
}
