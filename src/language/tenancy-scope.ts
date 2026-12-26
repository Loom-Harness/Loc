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

/** The word that joins a context to a tenancy. */
const JOIN = "multitenancy";

/** One declared tenancy. */
export interface DeclaredTenancy {
  /** The registry's written name. */
  readonly registry: string;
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
  return flat(members).flatMap((subdomain) => {
    if (!isSubdomain(subdomain)) return [];
    const block = subdomain.tenancies[0];
    return block
      ? [
          {
            registry: block.registry?.$refText ?? "",
            subdomain,
            block,
            blocks: subdomain.tenancies,
          },
        ]
      : [];
  });
}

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
export function tenancyEntries(t: TenancyDecl | undefined): TenancyEntry[] {
  return (t?.blocks ?? []).flatMap((b) => [...b.entries]);
}

/** The aggregate the `<kind> using` entry of `t` binds, when one does. */
export function boundAggregate(
  t: TenancyDecl | undefined,
  kind: "membership" | "partnership",
): string | undefined {
  return tenancyEntries(t).find((e) => e.kind === kind && e.binding?.name)?.binding?.name;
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
  const registry = tenancyAt(loop, declared)?.block.registry?.ref;
  if (!registry) return undefined;
  // The read names the aggregate; macro expansion rewrites it to its repository.
  const name = e.head.name;
  const home = AstUtils.getContainerOfType(registry, isBoundedContext);
  const reads =
    name === registry.name ||
    (home?.members ?? []).some(
      (m) => isRepository(m) && m.name === name && m.aggregate?.ref === registry,
    );
  return reads ? registry : undefined;
}
