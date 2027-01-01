// An aggregate is read through its own name: `Product.getBy(sku: s)`, `Order.all()`.
// There is no `repository` declaration to write.
//
// The reads are typed, lowered and rendered through a repository node, so this
// pass supplies one per aggregate as real AST — `repository <Aggregates> for
// <Aggregate>`, named by `repositoryName` — and spells every
// contract-verb read on an aggregate name as a read on that node.  Everything
// after phase ② therefore sees exactly the model a hand-written repository
// produced, and the generated repository class keeps its name.
//
// A `repository` an author wrote is refused (`loom.removed-repository`); the
// pass leaves its aggregate alone so the refusal is the only report.

import { type AstNode, AstUtils } from "langium";
import { contextsAmong } from "../../language/composed-roots.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isRepository,
  isTestBlock,
  type Model,
} from "../../language/generated/ast.js";
import { localDeclarations } from "../../language/local-decl.js";
import { BUILTIN_AGGREGATES } from "../../util/builtin-aggregates.js";
import { repositoryName } from "../../util/naming.js";
import { CONTRACT_VERBS } from "../../util/repository-contract.js";
import { repositoryDecl } from "../api/index.js";

/** Built-in aggregate → the repository its library declares. */
const BUILTIN_REPOSITORY: ReadonlyMap<string, string> = new Map(
  BUILTIN_AGGREGATES.map((b) => [b.name, b.repository]),
);

/** The aggregates of `ctx` that are read through a repository: every concrete
 *  aggregate, and every abstract base some concrete aggregate extends, at
 *  any depth (its reads answer the subtypes' rows). */
function readable(ctx: BoundedContext): Aggregate[] {
  const all = (ctx.members ?? []).filter(isAggregate);
  const byName = new Map(all.map((a) => [a.name, a]));
  const extended = new Set<string>();
  for (const concrete of all.filter((a) => !a.isAbstract)) {
    let base = concrete.superType?.$refText;
    while (base && !extended.has(base)) {
      extended.add(base);
      base = byName.get(base)?.superType?.$refText;
    }
  }
  return all.filter((a) => !a.isAbstract || extended.has(a.name));
}

/** The members of `ctx` that declare a name.  A `test`'s name is its title, a
 *  string nothing refers to, so it takes none. */
function declarations(ctx: BoundedContext) {
  return (ctx.members ?? []).flatMap((m) => {
    const name = (m as { name?: string }).name;
    return name && !isTestBlock(m) ? [{ name, node: m }] : [];
  });
}

/** The aggregates of `ctx` left without a repository because another member
 *  holds its name, each with that member. */
export function blockedRepositories(ctx: BoundedContext) {
  const named = new Set<string>(
    (ctx.members ?? []).filter(isRepository).map((r) => r.aggregate?.$refText ?? ""),
  );
  const members = declarations(ctx);
  return readable(ctx).flatMap((aggregate) => {
    if (named.has(aggregate.name)) return [];
    const name = repositoryName(aggregate.name);
    const holder = members.find((m) => m.name === name)?.node;
    return holder ? [{ aggregate, name, holder }] : [];
  });
}

/** The repository nodes to splice into `ctx`: one per readable aggregate that
 *  no repository declaration already names, skipping a name another member of
 *  the context already holds. */
export function aggregateRepositories(ctx: BoundedContext) {
  const taken = new Set<string>(declarations(ctx).map((m) => m.name));
  const named = new Set<string>(
    (ctx.members ?? []).filter(isRepository).map((r) => r.aggregate?.$refText ?? ""),
  );
  const out = [];
  for (const agg of readable(ctx)) {
    const name = repositoryName(agg.name);
    if (named.has(agg.name) || taken.has(name)) continue;
    taken.add(name);
    out.push(repositoryDecl(name, agg.name));
  }
  return out;
}

/** Spell every contract-verb read on an aggregate name as a read on its
 *  repository: `Product.all()` → `Products.all()`.  A name is rewritten
 *  through the aggregate of the context the read sits in, or the one context
 *  that declares the name. */
export function rewriteAggregateReads(model: Model): void {
  const byContext = new Map<BoundedContext, Set<string>>();
  const contextsOf = new Map<string, number>();
  for (const ctx of contextsAmong(model.members)) {
    const names = new Set(readable(ctx).map((a) => a.name));
    byContext.set(ctx, names);
    for (const n of names) contextsOf.set(n, (contextsOf.get(n) ?? 0) + 1);
  }
  const respell = (node: AstNode, name: string): string | undefined => {
    // an integration test reads by aggregate name; it does not resolve a repository name
    if (AstUtils.getContainerOfType(node, isTestBlock)) return undefined;
    // a ui page reads the aggregate by its own name through its api handle
    const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
    if (!ctx) return undefined;
    // a projection, value object, … of this context is what the name means
    // here, whatever another context declares under it (`local-decl.ts`)
    const local = localDeclarations(node, name);
    if (local.length > 0 && !local.some(isAggregate)) return undefined;
    // another context's aggregate is read through its repository the same way,
    // when no two contexts declare the name
    if (byContext.get(ctx)?.has(name) || contextsOf.get(name) === 1) return repositoryName(name);
    // a built-in aggregate (`DeadLetter`) reads through its library's repository
    return BUILTIN_REPOSITORY.get(name);
  };
  for (const node of AstUtils.streamAllContents(model)) {
    if (isLValue(node) && node.call && !node.thisRef && node.tail.length === 1) {
      if (!CONTRACT_VERBS.has(node.tail[0] as string)) continue;
      const to = respell(node, node.head);
      if (to) {
        (node as { $sourceName?: string }).$sourceName = node.head;
        node.head = to;
      }
      continue;
    }
    if (!isPostfixChain(node) || !isNameRef(node.head)) continue;
    const first = node.suffixes[0];
    if (!isMemberSuffix(first) || !first.call || !CONTRACT_VERBS.has(first.member)) continue;
    const to = respell(node, node.head.name);
    if (to) {
      (node.head as { $sourceName?: string }).$sourceName = node.head.name;
      node.head.name = to;
    }
  }
}
