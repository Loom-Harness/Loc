// Which tenancies a source declares, and which one a context belongs to, read
// off the AST.  The macro expander, the validators and the lowering all ask
// here, so a context has one tenancy in every phase; the IR twin over lowered
// contexts is `src/ir/util/tenancy-view.ts`.
//
// Names are read as written (`$refText`): macro expansion runs before linking.

import { type AstNode, AstUtils } from "langium";
import { headerCalls } from "./decl-header.js";
import {
  type Aggregate,
  type BoundedContext,
  type Deployable,
  type ForStmt,
  isAggregate,
  isBoundedContext,
  isDeployable,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isRepository,
  isSubdomain,
  isSystem,
  type Model,
  type Subdomain,
  type TenancyBlock,
  type TenancyEntry,
} from "./generated/ast.js";
import { localDeclarations } from "./local-decl.js";

/** The word that joins a context to a tenancy. */
const JOIN = "multitenancy";

/** An aggregate a tenancy plays a role with, by its context and its name: two
 *  contexts may each declare one of that name. */
export interface BoundDecl {
  readonly context: string;
  readonly name: string;
}

/** What a tenancy binds, by the part it plays. */
export type TenancyPart = "registry" | "membership" | "partnership";

/** One declared tenancy. */
export interface DeclaredTenancy {
  /** The registry's written name, without its context. */
  readonly registry: string;
  /** The aggregates the name of a part may mean.  Exactly one is that part; two
   *  are refused (`loom.ambiguous-name`). */
  readonly candidates: (part: TenancyPart) => readonly Aggregate[];
  readonly subdomain: Subdomain;
  /** The subdomain's first `tenancy using` block. */
  readonly block: TenancyBlock;
  /** Every block of the subdomain (the validator refuses a second one). */
  readonly blocks: readonly TenancyBlock[];
  /** The claim its claim-source deployables' `tenant: user.<claim>` name, when
   *  one does. */
  readonly claim?: string;
}

/** The declarations of `members`, a `system { }` block's own ones included. */
function flat(members: Iterable<AstNode>): AstNode[] {
  return [...members].flatMap((m) => (isSystem(m) ? [...m.members] : [m]));
}

/** The join a context writes (`has multitenancy`), with the registry it names,
 *  unqualified, when it names one. */
export function tenancyJoin(ctx: BoundedContext): { registry?: string } | undefined {
  const call = headerCalls(ctx.header).find((c) => c.name === JOIN);
  if (!call) return undefined;
  const registry = call.registry?.split(".").pop();
  return registry !== undefined ? { registry } : {};
}

/** A declared tenancy without its claim. */
export type TenancyDecl = Omit<DeclaredTenancy, "claim">;

/** The `tenancy using` blocks among `members`, one tenancy per subdomain. */
export function tenancyDecls(members: Iterable<AstNode>): TenancyDecl[] {
  const all = flat(members);
  const declared: TenancyDecl[] = all.flatMap((subdomain) => {
    if (!isSubdomain(subdomain)) return [];
    const block = subdomain.tenancies[0];
    if (!block) return [];
    const found = new Map<TenancyPart, readonly Aggregate[]>();
    const decl: TenancyDecl = {
      registry: bareName(block.registry?.$refText ?? ""),
      subdomain,
      block,
      blocks: subdomain.tenancies,
      candidates: (part) => {
        const known = found.get(part);
        if (known) return known;
        const aggregates = candidatesOf(decl, part, all, declared);
        found.set(part, aggregates);
        return aggregates;
      },
    };
    return [decl];
  });
  return declared;
}

const bareName = (written: string): string => written.slice(written.lastIndexOf(".") + 1);

/** The aggregates of the subdomain `block` stands in, whichever file declares them. */
export function ownSubdomainAggregates(
  block: TenancyBlock,
  members: Iterable<AstNode>,
): Aggregate[] {
  const name = block.$container.name;
  return aggregatesIn(
    flat(members).flatMap((m) => (isSubdomain(m) && m.name === name ? [...m.contexts] : [])),
  );
}

const aggregatesIn = (contexts: readonly BoundedContext[]): Aggregate[] =>
  contexts.flatMap((c) => c.members.filter(isAggregate));

/** The one place a written name of a `tenancy using` block finds its aggregate.  It
 *  runs before linking, so it reads the declarations themselves.
 *
 *  A registry belongs to the block's subdomain, so a namesake in another one is no
 *  candidate; without one there, `loom.tenancy-block-registry-elsewhere` refuses the
 *  model and the others stand in for the messages.  A membership and a partnership
 *  live in any context of the tenancy, so every namesake there is a candidate. */
function candidatesOf(
  t: TenancyDecl,
  part: TenancyPart,
  all: readonly AstNode[],
  declared: readonly TenancyDecl[],
): readonly Aggregate[] {
  const written =
    part === "registry" ? (t.block.registry?.$refText ?? "") : writtenBinding(boundEntry(t, part));
  if (!written) return [];
  const [name, context] = written.split(".").reverse();
  const meant = (a: Aggregate): boolean =>
    a.name === name && (context === undefined || contextNameOf(a) === context);
  if (part === "registry") {
    const own = ownSubdomainAggregates(t.block, all).filter(meant);
    if (own.length > 0) return own;
  }
  const contexts = all
    .flatMap((m) => (isSubdomain(m) ? [...m.contexts] : [m]))
    .filter(isBoundedContext);
  const every = aggregatesIn(contexts).filter(meant);
  if (declared.length <= 1) return every;
  const mine = every.filter((a) => {
    const home = AstUtils.getContainerOfType(a, isBoundedContext);
    return home !== undefined && tenancyOf(home, declared) === t;
  });
  // `loom.tenancy-binding-elsewhere` refuses a binding of another tenancy.
  return mine.length > 0 ? mine : every;
}

const contextNameOf = (a: Aggregate): string | undefined =>
  AstUtils.getContainerOfType(a, isBoundedContext)?.name;

/** `agg` is tenant data: `is tenantOwned` on it or on its context, which is what
 *  the context's `has multitenancy` writes. */
export function isTenantData(agg: Aggregate): boolean {
  const owned = (c: { name: string }): boolean => c.name === "tenantOwned";
  if (headerCalls(agg.header).some(owned)) return true;
  const context = agg.$container;
  return (
    isBoundedContext(context) &&
    headerCalls(context.header).some((c) => c.name === JOIN || owned(c))
  );
}

/** The aggregate that plays `part` in `t`, by context and name.  Where the name is
 *  ambiguous, and the model refused for it, one of them stands in, so that the
 *  refusal is not followed by one for each use of the tenancy; it never reaches the
 *  IR (`soleDecl`).  A membership and a partnership are tenant data, so one that is
 *  stands in before one that is not. */
export function boundDecl(t: TenancyDecl | undefined, part: TenancyPart): BoundDecl | undefined {
  const all = t?.candidates(part) ?? [];
  const found = (part === "registry" ? undefined : all.find(isTenantData)) ?? all[0];
  const context = found && contextNameOf(found);
  return found && context !== undefined ? { context, name: found.name } : undefined;
}

/** The same, and nothing for an ambiguous name: what lowering asks. */
export const soleDecl = (t: TenancyDecl, part: TenancyPart): BoundDecl | undefined =>
  t.candidates(part).length === 1 ? boundDecl(t, part) : undefined;

/** Is `agg` the declaration `bound` names? */
export const isBoundDecl = (agg: Aggregate, bound: BoundDecl | undefined): boolean =>
  bound !== undefined && agg.name === bound.name && contextNameOf(agg) === bound.context;

/** The registry's declaration. */
export function registryNode(t: TenancyDecl | undefined): Aggregate | undefined {
  return t?.candidates("registry")[0];
}

/** How a declaration written at `from` names `bound`. */
export const spelledAt = (from: AstNode, bound: BoundDecl): string =>
  AstUtils.getContainerOfType(from, isBoundedContext)?.name === bound.context
    ? bound.name
    : `${bound.context}.${bound.name}`;

/** The tenancies declared among `members` (a system's members, or the root
 *  members of a project's files), each with its claim. */
export function declaredTenancies(members: Iterable<AstNode>): DeclaredTenancy[] {
  const all = flat(members);
  const declared = tenancyDecls(all);
  const deployables = all.filter(isDeployable);
  const claimOf = (d: Deployable): string | undefined =>
    d.tenant?.claim?.ref?.name ?? d.tenant?.claim?.$refText;
  const contexts = new Map(
    all
      .flatMap((m) => (isSubdomain(m) ? [...m.contexts] : [m]))
      .filter(isBoundedContext)
      .map((c) => [c.name, c] as const),
  );
  return declared.map((t): DeclaredTenancy => {
    const claim = deployables
      .filter(
        (d) =>
          declared.length === 1 ||
          d.contextRefs.some((r) => {
            const ctx = contexts.get(r.$refText);
            return ctx !== undefined && tenancyOf(ctx, declared) === t;
          }),
      )
      .map(claimOf)
      .find((c) => c !== undefined);
    return { ...t, ...(claim !== undefined ? { claim } : {}) };
  });
}

/** The root members of the project `model` is a file of, `others` being the
 *  workspace's other files: its own, those of every file without a `system`
 *  block (they compose into the project's system), and, when it has no system
 *  itself, those of the first file that does. */
export function projectMembers(model: Model, others: readonly Model[]): AstNode[] {
  const hasSystem = (m: Model): boolean => m.members.some(isSystem);
  const fragments = others.filter((m) => !hasSystem(m));
  const home = hasSystem(model)
    ? []
    : others
        .filter(hasSystem)
        .sort((a, b) => tenancyDecls(b.members).length - tenancyDecls(a.members).length)
        .slice(0, 1);
  return [model, ...fragments, ...home].flatMap((m) => [...m.members]);
}

/** The tenancy a declaration sits in: its context's. */
export function tenancyAt<T extends TenancyDecl>(
  node: AstNode,
  declared: readonly T[],
): T | undefined {
  if (declared.length <= 1) return declared[0];
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  return ctx ? tenancyOf(ctx, declared) : undefined;
}

/** The entries of `t`'s blocks. */
function tenancyEntries(t: TenancyDecl | undefined): TenancyEntry[] {
  return (t?.blocks ?? []).flatMap((b) => [...b.entries]);
}

/** The `<kind> using` entry of `t`, when it has one. */
export function boundEntry(
  t: TenancyDecl | undefined,
  kind: "membership" | "partnership",
): TenancyEntry | undefined {
  return tenancyEntries(t).find((e) => e.kind === kind && e.binding?.name);
}

/** The name an entry writes, with its context where it has one. */
export function writtenBinding(entry: TenancyEntry | undefined): string {
  if (!entry?.binding?.name) return "";
  return entry.context ? `${entry.context}.${entry.binding.name}` : entry.binding.name;
}

/** The tenancy of `declared` a context belongs to: the one it joins by name,
 *  else its own subdomain's, else none (it is shared).  With one tenancy every
 *  context is that tenancy's. */
export function tenancyOf<T extends TenancyDecl>(
  ctx: BoundedContext,
  declared: readonly T[],
): T | undefined {
  if (declared.length <= 1) return declared[0];
  const joined = tenancyJoin(ctx)?.registry;
  if (joined !== undefined) return declared.find((t) => t.registry === joined);
  const home = AstUtils.getContainerOfType(ctx, isSubdomain);
  return declared.find((t) => t.subdomain === home);
}

/** The registry `loop` runs over, when it lists every tenant:
 *  `for o in Org.all() { … }` with `Org` the registry of the loop's own tenancy.
 *  The registry may sit in another context: the platform reads it, not a
 *  repository of the body's context. */
export function tenantLoopRegistry(
  loop: ForStmt,
  declared: readonly TenancyDecl[],
): Aggregate | undefined {
  const e = loop.iterable;
  if (!isPostfixChain(e) || !isNameRef(e.head) || e.suffixes.length !== 1) return undefined;
  const read = e.suffixes[0]!;
  if (!isMemberSuffix(read) || read.member !== "all" || !read.call) return undefined;
  if (read.args.length > 0 || read.sorted) return undefined;
  const registry = registryNode(tenancyAt(loop, declared));
  if (!registry) return undefined;
  // The read names the aggregate; macro expansion rewrites it to its repository.
  const name = e.head.name;
  const home = AstUtils.getContainerOfType(registry, isBoundedContext);
  // A declaration of the body's own context takes the name first.
  const here = AstUtils.getContainerOfType(loop, isBoundedContext);
  if (here !== home && localDeclarations(loop, name).length > 0) return undefined;
  const reads =
    name === registry.name ||
    (home?.members ?? []).some(
      (m) => isRepository(m) && m.name === name && m.aggregate?.ref === registry,
    );
  return reads ? registry : undefined;
}
