// The type of a tenant, as seen from a node: the id of the registry of the
// tenancy the node belongs to.  `currentTenant`, a row's own tenant and the claim a
// tenancy reads all have it.
//
// A built-in aggregate stands in no project, so its library names the registry it
// was built for (`builtin-libraries.ts`).

import { type AstNode, AstUtils } from "langium";
import { projectSystemMembers } from "./composed-roots.js";
import { type Aggregate, type BoundedContext, isBoundedContext } from "./generated/ast.js";
import { tenancyAt, tenancyDecls } from "./tenancy-scope.js";

const libraryRegistry = new WeakMap<BoundedContext, string>();

/** Record the registry a built-in library's tenant fields are typed by. */
export function setLibraryRegistry(ctx: BoundedContext, registry: string): void {
  libraryRegistry.set(ctx, registry);
}

/** The registry whose id names a tenant at `node`; undefined where the node
 *  belongs to no single tenancy. */
export function tenantRegistryAt(node: AstNode): string | undefined {
  return tenantIdTargetAt(node)?.name;
}

/** The same with its declaration, where the name resolved. */
export function tenantIdTargetAt(
  node: AstNode,
): { readonly name: string; readonly ref?: Aggregate } | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const built = ctx && libraryRegistry.get(ctx);
  if (built !== undefined) return { name: built };
  const own = tenancyAt(node, tenancyDecls(projectSystemMembers(node)));
  const name = own?.registry.split(".").pop();
  return name ? { name, ref: own?.block.registry?.ref } : undefined;
}
