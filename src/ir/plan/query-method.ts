// ---------------------------------------------------------------------------
// The name a retrieval's repository method carries on every backend.
//
// A retrieval reaches the IR under a name built for uniqueness across a
// context (`findAllByWalletsByOwner` for `Wallets.all(WalletsByOwner(o))`).
// On the wallet repository the aggregate goes without saying, so the method
// reads as one phrase: `wallets.findByOwner(o)`.
//
// Each backend cases the name its own way (`FindByOwnerAsync`,
// `find_by_owner`).  The method is DEFINED by the repository builders and CALLED
// from workflow, handler and domain-service bodies.  Both sides read this module, so a call
// always names a method that exists.
// ---------------------------------------------------------------------------

import { plural, upperFirst } from "../../util/naming.js";
import type { BoundedContextIR, RepositoryIR, RetrievalIR } from "../types/loom-ir.js";

/** The methods a generated repository may define or inherit itself, on any
 *  backend (Spring Data declares `findAllById` and `findOne`). */
const OWN_METHODS: readonly string[] = [
  "all",
  "canRead",
  "delete",
  "findAll",
  "findAllById",
  "findAllByTenant",
  "findById",
  "findByIdForUpdate",
  "findManyByIds",
  "findOne",
  "findPage",
  "getById",
  "hydrate",
  "save",
  "toWire",
  "readEventStream",
];

/** `text` without a leading `word`, when another capitalised word follows it —
 *  `ByByOwner` drops `By`, `Bypass` keeps it. */
function withoutLeading(text: string, word: string): string {
  const rest = text.slice(word.length);
  return text.startsWith(word) && /^[A-Z]/.test(rest) ? rest : text;
}

/** The names a retrieval could carry, best first: without the aggregate's
 *  plural, then with it, then saying that every match is returned, then the
 *  IR name — which is unique in the context, so one always fits. */
function candidates(retrieval: RetrievalIR, aggregate: string): string[] {
  const full = withoutLeading(upperFirst(retrieval.name), "FindAllBy");
  const collection = upperFirst(plural(aggregate));
  // Only a declared plural names the collection; the aggregate's own name may
  // be the first word of a longer term (`OrderTotalAbove`).
  const short = collection === aggregate ? full : withoutLeading(full, collection);
  return [`find${short}`, `find${full}`, `findAll${full}`, `run${upperFirst(retrieval.name)}`];
}

/** Every retrieval of `ctx` by IR name, to its repository method.
 *
 *  Two retrievals of one aggregate that want the same name both take their
 *  next one, so neither name depends on declaration order. */
function queryMethodNames(ctx: BoundedContextIR): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const byAggregate = new Map<string, RetrievalIR[]>();
  for (const r of ctx.retrievals ?? []) {
    if (r.targetType.kind !== "entity") continue;
    const own = byAggregate.get(r.targetType.name);
    if (own) own.push(r);
    else byAggregate.set(r.targetType.name, [r]);
  }
  for (const [aggregate, retrievals] of byAggregate) {
    const taken = new Set([
      ...OWN_METHODS,
      ...ctx.repositories
        .filter((repo) => repo.aggregateName === aggregate)
        .flatMap((repo) => repo.finds.map((f) => f.name)),
    ]);
    let open = retrievals.map((r) => ({ r, wants: candidates(r, aggregate) }));
    for (let level = 0; open.length > 0; level++) {
      const claims = new Map<string, number>();
      for (const o of open) {
        const name = o.wants[level]!;
        claims.set(name, (claims.get(name) ?? 0) + 1);
      }
      const last = level === open[0]!.wants.length - 1;
      const granted = open.filter(
        (o) => last || (claims.get(o.wants[level]!) === 1 && !taken.has(o.wants[level]!)),
      );
      for (const o of granted) {
        names.set(o.r.name, o.wants[level]!);
        taken.add(o.wants[level]!);
      }
      open = open.filter((o) => !granted.includes(o));
    }
  }
  return names;
}

/** The repository method that runs the retrieval called `retrieval` in `ctx`. */
export function queryMethodName(ctx: BoundedContextIR, retrieval: string): string {
  const name = queryMethodNames(ctx).get(retrieval);
  if (name === undefined) {
    throw new Error(`no retrieval '${retrieval}' in context '${ctx.name}'`);
  }
  return name;
}

/** Every paged read enrichment put on `repo`, by IR name, to its method:
 *  `orders.pageByTotal(…)` for a paged `Orders.all(OrdersByTotal(…))`.  A name
 *  two reads want goes to neither; both keep the collection's name in it, or
 *  the IR name. */
function pageMethodNames(repo: RepositoryIR): ReadonlyMap<string, string> {
  const collection = upperFirst(plural(repo.aggregateName));
  const wants = repo.finds
    .filter((f) => f.synthesized && /^(?:findAllBy|page)[A-Z]/.test(f.name))
    .map((f) => {
      const full = f.name.replace(/^(?:findAllBy|page)/, "");
      const short = collection === repo.aggregateName ? full : withoutLeading(full, collection);
      return { name: f.name, options: [`page${short}`, `page${full}`] };
    });
  const own = new Set(wants.map((w) => w.name));
  const taken = new Set([
    ...OWN_METHODS,
    ...repo.finds.map((f) => f.name).filter((name) => !own.has(name)),
  ]);
  const free = (option: string, by: string): boolean =>
    !taken.has(option) && wants.every((w) => w.name === by || !w.options.includes(option));
  return new Map(
    wants.map((w) => [w.name, w.options.find((option) => free(option, w.name)) ?? w.name]),
  );
}

/** `repo` with its paged reads under the names their methods carry — what a
 *  repository builder emits. */
export function withPageMethodNames(repo: RepositoryIR): RepositoryIR {
  const names = pageMethodNames(repo);
  if (names.size === 0) return repo;
  return { ...repo, finds: repo.finds.map((f) => ({ ...f, name: names.get(f.name) ?? f.name })) };
}

/** The repository method that runs the paged read called `find` on `aggregate`. */
export function pageMethodName(ctx: BoundedContextIR, aggregate: string, find: string): string {
  const repo = ctx.repositories.find((r) => r.aggregateName === aggregate);
  return (repo && pageMethodNames(repo).get(find)) ?? find;
}
