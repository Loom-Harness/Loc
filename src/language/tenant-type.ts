// The type of a tenant, as seen from a node: the id of the registry of the
// tenancy the node belongs to.  `currentTenant`, a row's own tenant and the claim a
// tenancy reads all have it.
//
// A built-in aggregate stands in no project, so its library names the registry it
// was built for (`builtin-libraries.ts`).

import { type AstNode, AstUtils } from "langium";
import { projectSystemMembers } from "./composed-roots.js";
import { type Aggregate, type BoundedContext, isBoundedContext } from "./generated/ast.js";
import {
  type BoundDecl,
  boundDecl,
  registryNode,
  type TenancyDecl,
  tenancyAt,
  tenancyDecls,
} from "./tenancy-scope.js";

const libraryRegistry = new WeakMap<BoundedContext, BoundDecl>();

/** Record the registry a built-in library's tenant fields are typed by. */
export function setLibraryRegistry(ctx: BoundedContext, registry: BoundDecl): void {
  libraryRegistry.set(ctx, registry);
}

/** The registry whose id names a tenant at `node`; undefined where the node
 *  belongs to no single tenancy. */
export function tenantRegistryAt(node: AstNode): BoundDecl | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const built = ctx && libraryRegistry.get(ctx);
  return built ?? boundDecl(ownTenancy(node), "registry");
}

const ownTenancy = (node: AstNode): TenancyDecl | undefined =>
  tenancyAt(node, tenancyDecls(projectSystemMembers(node)));

/** Its written name, with its declaration where the name means one. */
export function tenantIdTargetAt(
  node: AstNode,
): { readonly name: string; readonly ref?: Aggregate } | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const built = ctx && libraryRegistry.get(ctx);
  if (built !== undefined) return { name: built.name };
  const own = ownTenancy(node);
  return own?.registry ? { name: own.registry, ref: registryNode(own) } : undefined;
}
