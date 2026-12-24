// ---------------------------------------------------------------------------
// The context functions that front a repository read.
//
// A context module holds the functions of all its aggregates, so a read names
// what it reads: `find_wallets_by_owner(…)`, `find_order_by_code(…)`,
// `page_drafts_by_title(…)`.  The repository method behind it leaves the
// aggregate out (`WalletRepository.page_by_owner`).  Both start from the name the
// shared plan gives the read (`src/ir/plan/query-method.ts`).
//
// The context also holds functions named by the model: `<operation>_<agg>`, the
// aggregates' own functions and the reading domain services.  A read whose name
// one of them takes, or two reads want, keeps the longer name built from its IR
// name, which is unique in the context.
// ---------------------------------------------------------------------------

import { pageMethodName, queryMethodName } from "../../ir/plan/query-method.js";
import type { BoundedContextIR, RetrievalIR } from "../../ir/types/loom-ir.js";
import { plural } from "../../util/naming.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";

const N = DOMAIN_NAMES.elixir;

/** The repository function of the read called `find` on `aggregate`. */
export function repositoryReadFn(ctx: BoundedContextIR, aggregate: string, find: string): string {
  return N.op(pageMethodName(ctx, aggregate, find));
}

/** Does `text` hold the capitalised word `word`? */
function holds(text: string, word: string): boolean {
  return new RegExp(`${word}(?![a-z])`).test(text);
}

const longFindFn = (find: string, aggregate: string): string =>
  `${N.op(find)}_${N.stem(aggregate)}`;
const longQueryFn = (retrieval: string, aggregate: string): string =>
  `run_${N.stem(retrieval)}_${N.stem(aggregate)}`;

/** `method`'s phrase with the collection in it: as it stands when it names the
 *  collection, `ActiveOrder` → `ActiveOrders` when it opens with one row's name,
 *  and behind the collection otherwise (`ByOwner` → `WalletsByOwner`). */
function namingCollection(method: string, aggregate: string): string {
  const one = N.type(aggregate);
  const collection = N.type(plural(aggregate));
  if (holds(method, collection) || holds(method, `${one}s`)) return method;
  const opening = new RegExp(`^((?:(?!By|For|From|In|Of|On|With)[A-Z][a-z0-9]*)*?)${one}(?![a-z])`);
  return opening.test(method)
    ? method.replace(opening, (_, before: string) => `${before}${collection}`)
    : `${collection}${method}`;
}

/** `WalletsByOwner` — the query, naming its collection. */
function queryPhrase(ctx: BoundedContextIR, retrieval: string, aggregate: string): string {
  const method = N.type(queryMethodName(ctx, retrieval)).replace(
    /^(?:FindAll|Find|Run)(?=[A-Z])/,
    "",
  );
  return namingCollection(method, aggregate);
}

/** The name a find would like on the context. */
function findWish(ctx: BoundedContextIR, find: string, aggregate: string): string {
  const method = pageMethodName(ctx, aggregate, find);
  const page = /^page([A-Z]\w*)$/.exec(method);
  if (page) return N.stem(`page${namingCollection(page[1]!, aggregate)}`);
  // `findByCode` reads one row: `find_order_by_code`.
  const by = /^((?:find|get)(?:Writable)?)(By[A-Z]\w*)$/.exec(method);
  if (by) return N.stem(`${by[1]}${N.type(aggregate)}${by[2]}`);
  return longFindFn(find, aggregate);
}

interface ReadNames {
  readonly finds: ReadonlyMap<string, string>;
  readonly queries: ReadonlyMap<string, string>;
}

const key = (aggregate: string, read: string): string => `${aggregate}.${read}`;

/** Every function `ctx`'s module may define that is not a read of this file. */
function otherFunctions(ctx: BoundedContextIR): Set<string> {
  const names = new Set<string>();
  for (const agg of ctx.aggregates) {
    const a = N.stem(agg.name);
    for (const verb of ["get", "create", "update", "delete", "destroy", "change"])
      names.add(`${verb}_${a}`);
    for (const n of [
      `list_${a}s`,
      `get_${a}_for_write`,
      `${a}_history`,
      `${a}_label`,
      `${a}_labels`,
    ])
      names.add(n);
    for (const op of [...agg.operations, ...(agg.creates ?? []), ...(agg.destroys ?? [])])
      for (const n of [`${N.stem(op.name)}_${a}`, `can_${N.stem(op.name)}_${a}`])
        names.add(n).add(`${n}_gate`);
    for (const fn of agg.functions) names.add(N.stem(fn.name));
  }
  for (const service of ctx.domainServices ?? [])
    for (const op of service.operations) names.add(N.stem(op.name));
  return names;
}

function readNames(ctx: BoundedContextIR): ReadNames {
  const finds = ctx.repositories.flatMap((r) =>
    r.finds.map((f) => ({
      key: key(r.aggregateName, f.name),
      wish: findWish(ctx, f.name, r.aggregateName),
      long: longFindFn(f.name, r.aggregateName),
    })),
  );
  const queries = (ctx.retrievals ?? []).flatMap((r) =>
    r.targetType.kind === "entity"
      ? [
          {
            key: key(r.targetType.name, r.name),
            wish: `find_${N.stem(queryPhrase(ctx, r.name, r.targetType.name))}`,
            long: longQueryFn(r.name, r.targetType.name),
          },
        ]
      : [],
  );
  const reads = [...finds, ...queries];
  const taken = otherFunctions(ctx);
  const settled = (r: (typeof reads)[number]): string =>
    taken.has(r.wish) || reads.some((o) => o !== r && (o.wish === r.wish || o.long === r.wish))
      ? r.long
      : r.wish;
  return {
    finds: new Map(finds.map((f) => [f.key, settled(f)])),
    queries: new Map(queries.map((q) => [q.key, settled(q)])),
  };
}

/** The context function of the repository read called `find` on `aggregate`. */
export function contextFindFn(
  ctx: BoundedContextIR | undefined,
  find: string,
  aggregate: string,
): string {
  return (ctx && readNames(ctx).finds.get(key(aggregate, find))) ?? longFindFn(find, aggregate);
}

/** The context function that runs the retrieval called `retrieval` over
 *  `aggregate`. */
export function contextQueryFn(
  ctx: BoundedContextIR | undefined,
  retrieval: string,
  aggregate: string,
): string {
  return (
    (ctx && readNames(ctx).queries.get(key(aggregate, retrieval))) ??
    longQueryFn(retrieval, aggregate)
  );
}

/** The query module of `r` under `Retrievals`: a retrieval the model declares
 *  keeps its name, one built from a criterion read takes its context function's
 *  (`WalletsByOwner`). */
export function queryModuleName(ctx: BoundedContextIR, r: RetrievalIR): string {
  const declared = N.type(r.name);
  if (r.targetType.kind !== "entity" || !/^findAllBy[A-Z]/i.test(r.name)) return declared;
  const phrase = queryPhrase(ctx, r.name, r.targetType.name);
  const others = (ctx.retrievals ?? []).filter((o) => o !== r && o.name !== r.name);
  const clash = others.some(
    (o) =>
      N.stem(o.name) === N.stem(phrase) ||
      (o.targetType.kind === "entity" &&
        N.stem(queryPhrase(ctx, o.name, o.targetType.name)) === N.stem(phrase)),
  );
  return clash ? declared : phrase;
}
