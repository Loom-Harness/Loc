// `loom.assign-to-immutable`: an `immutable` field is given once, when its
// aggregate or part is made, and nothing the model runs later writes it.
//
// The bodies that run while the record is made may write one: a `create`, a
// `stamp onCreate`, and the `apply` of an event that no operation raises (the
// fold of a creation).  Every other assignment is refused, whoever calls the
// operation: `internal` and `private` operations change a stored record too.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { chainProperties } from "../factory-call.js";
import {
  type Aggregate,
  type Apply,
  type AssignOrCallStmt,
  type EntityPart,
  isAggregate,
  isApply,
  isAssignOrCallStmt,
  isBoundedContext,
  isCapability,
  isCreate,
  isDestroy,
  isEmitStmt,
  isEntityPart,
  isOperation,
  isProperty,
  isStampDecl,
  type LValue,
  type Model,
  type Property,
  type StampDecl,
} from "../generated/ast.js";
import { typingFor } from "../typing/shared.js";
import { pathString } from "./_shared.js";
import { modelContents } from "./model-contents.js";

export function checkImmutableFields(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isAssignOrCallStmt(node) || !node.op) continue;
    const stamp = AstUtils.getContainerOfType(node, isStampDecl);
    if (stamp ? !stamp.events.includes("onUpdate") : writesWhileMade(node)) continue;
    const field = stamp ? stampedField(stamp, node.target) : assignedField(node);
    if (field?.access !== "immutable") continue;
    // An aggregate's copy of a capability's stamp and field: reported on the capability.
    if (stamp && !node.$cstNode && !field.$cstNode) continue;
    const at = {
      node,
      property: "target",
      code: "loom.assign-to-immutable",
    } as const;
    const path = pathString(node.target);
    accept(
      "error",
      stamp
        ? diagMessage("loom.assign-to-immutable#stamp", { path, field: field.name })
        : diagMessage("loom.assign-to-immutable", { path, field: field.name }),
      at,
    );
  }
}

/** The body runs while the record is made. */
function writesWhileMade(stmt: AssignOrCallStmt): boolean {
  if (AstUtils.getContainerOfType(stmt, isCreate)) return true;
  const fold = AstUtils.getContainerOfType(stmt, isApply);
  return fold !== undefined && !raisedAfterCreation(fold);
}

/** An operation or a `destroy` of the aggregate raises the event `fold` folds,
 *  so the fold runs on a record that already exists. */
function raisedAfterCreation(fold: Apply): boolean {
  const event = fold.event.ref;
  if (!event || !isAggregate(fold.$container)) return false;
  return fold.$container.members
    .filter((m) => isOperation(m) || isDestroy(m))
    .some((m) => AstUtils.streamAllContents(m).some((n) => isEmitStmt(n) && n.event.ref === event));
}

const propertyOf = (holder: Aggregate | EntityPart, name: string): Property | undefined =>
  isAggregate(holder)
    ? chainProperties(holder).find((p) => p.name === name)
    : (holder.members as AstNode[]).filter(isProperty).find((p) => p.name === name);

/** The declared field an assignment in an aggregate's or a part's body writes:
 *  the last segment, on the holder the typing pass gave the path before it. */
function assignedField(stmt: AssignOrCallStmt): Property | undefined {
  const lv = stmt.target;
  const last = lv.tail.at(-1);
  if (last === undefined) {
    const owner =
      AstUtils.getContainerOfType(stmt, isEntityPart) ??
      AstUtils.getContainerOfType(stmt, isAggregate);
    return owner && propertyOf(owner, lv.head);
  }
  const at = typingFor(lv).lvalueStepsAt(lv)?.at(-2);
  const holder = at?.kind === "optional" ? at.inner : at;
  return holder?.kind === "record" &&
    (holder.shape.of === "aggregate" || holder.shape.of === "part")
    ? propertyOf(holder.shape.ref, last)
    : undefined;
}

/** The field a stamp writes.  A context's stamp lands on each of its
 *  aggregates, and one that declares the field `immutable` decides. */
function stampedField(stamp: StampDecl, lv: LValue): Property | undefined {
  const name = lv.head;
  const owner = stamp.$container;
  if (isAggregate(owner)) return propertyOf(owner, name);
  if (isCapability(owner)) return owner.members.filter(isProperty).find((p) => p.name === name);
  if (!isBoundedContext(owner)) return undefined;
  const fields = owner.members.filter(isAggregate).map((a) => propertyOf(a, name));
  return fields.find((f) => f?.access === "immutable");
}
