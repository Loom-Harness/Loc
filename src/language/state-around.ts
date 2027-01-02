// Which state a bare assignment (`note := …`) writes.  A parameter or a `let` of the name
// does not stand before it: every target writes the state, so the type of the assignment
// and the rename of its head read the state here.

import { type AstNode, AstUtils } from "langium";
import {
  type Component,
  isComponent,
  isPage,
  isProjection,
  isProperty,
  isStateBlock,
  isStore,
  isWorkflow,
  type Page,
  type Projection,
  type Property,
  type StateField,
  type Store,
  type Workflow,
} from "./generated/ast.js";

/** The state an assignment at `node` can write: what the host around it declares. */
export function stateAround(node: AstNode): readonly (StateField | Property)[] {
  const host = AstUtils.getContainerOfType(
    node,
    (n): n is Component | Page | Store | Workflow | Projection =>
      isComponent(n) || isPage(n) || isStore(n) || isWorkflow(n) || isProjection(n),
  );
  if (!host) return [];
  if (isWorkflow(host) || isProjection(host)) return host.members.filter(isProperty);
  const members: readonly AstNode[] = isPage(host) ? host.props : host.decls;
  return members.filter(isStateBlock).flatMap((b) => b.fields);
}
