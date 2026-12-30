// `loom.assign-to-immutable`: an `immutable` field is given once, when its
// aggregate, part or workflow instance is made, and nothing the model runs later
// writes it.
//
// The bodies that run while the record is made may write one: a `create`, a
// `stamp onCreate`, and the `apply` of an event that no operation raises (the
// fold of a creation).  Every other assignment is refused, whoever calls the
// operation: `internal` and `private` operations change a stored record too, and
// so does an `on` of a workflow.
//
// `loom.projection-immutable-field`: a projection's row has no body that makes it,
// since any event may be the first one folded, so the word is refused there.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { FILTER_ORIGIN_TAG } from "../../util/capability-tag.js";
import { chainProperties } from "../factory-call.js";
import {
  type Aggregate,
  type Apply,
  type AssignOrCallStmt,
  type EntityPart,
  isAggregate,
  isApply,
  isAssignOrCallStmt,
  isCapability,
  isCreate,
  isDestroy,
  isEmitStmt,
  isEntityPart,
  isOnDecl,
  isOperation,
  isProjection,
  isProperty,
  isStampDecl,
  isWorkflow,
  isWorkflowCreateDecl,
  type Model,
  type Property,
  type StampDecl,
  type Workflow,
} from "../generated/ast.js";
import { typingFor } from "../typing/shared.js";
import { pathString } from "./_shared.js";
import { modelContents } from "./model-contents.js";

export function checkImmutableFields(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isProperty(node) && node.access === "immutable" && isProjection(node.$container)) {
      accept(
        "error",
        diagMessage("loom.projection-immutable-field", {
          projection: node.$container.name,
          field: node.name,
        }),
        { node, property: "access", code: "loom.projection-immutable-field" },
      );
      continue;
    }
    if (!isAssignOrCallStmt(node) || !node.op) continue;
    const stamp = AstUtils.getContainerOfType(node, isStampDecl);
    if (stamp) checkStamp(stamp, node, accept);
    else if (!writesWhileMade(node)) {
      const field = assignedField(node);
      if (field?.access !== "immutable") continue;
      const path = pathString(node.target);
      accept(
        "error",
        isWorkflow(field.$container)
          ? diagMessage("loom.assign-to-immutable#workflow", { path, field: field.name })
          : diagMessage("loom.assign-to-immutable", { path, field: field.name }),
        { node, property: "target", code: "loom.assign-to-immutable" },
      );
    }
  }
}

/** A stamp on update, judged on each aggregate it lands on: a capability's is
 *  read from the aggregate's copy, since the field may come from the aggregate
 *  or from another capability.  The copy has no place in the source, so the
 *  error stands on the field, or on the aggregate where the field is a copy too. */
function checkStamp(stamp: StampDecl, stmt: AssignOrCallStmt, accept: ValidationAcceptor): void {
  if (!stamp.events.includes("onUpdate") || isCapability(stamp.$container)) return;
  const owner = stamp.$container;
  const name = stmt.target.head;
  const landsOn = isAggregate(owner) ? [owner] : owner.members.filter(isAggregate);
  for (const agg of landsOn) {
    const field = propertyOf(agg, name);
    if (field?.access !== "immutable") continue;
    const message = diagMessage("loom.assign-to-immutable#stamp", {
      agg: agg.name,
      field: name,
      capability: (stamp as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG],
    });
    const code = "loom.assign-to-immutable";
    if (stmt.$cstNode) {
      accept("error", message, { node: stmt, property: "target", code });
      return;
    }
    accept("error", message, { node: field.$cstNode ? field : agg, property: "name", code });
  }
}

/** The body runs while the record is made. */
function writesWhileMade(stmt: AssignOrCallStmt): boolean {
  if (AstUtils.getContainerOfType(stmt, isCreate)) return true;
  if (AstUtils.getContainerOfType(stmt, isWorkflowCreateDecl)) return true;
  const fold = AstUtils.getContainerOfType(stmt, isApply);
  return fold !== undefined && !raisedAfterCreation(fold);
}

/** An operation or a `destroy` of the aggregate, or an `on` of the workflow, raises
 *  the event `fold` folds, so the fold runs on a record that already exists. */
function raisedAfterCreation(fold: Apply): boolean {
  const event = fold.event.ref;
  if (!event) return false;
  return (fold.$container.members as AstNode[])
    .filter((m) => isOperation(m) || isDestroy(m) || isOnDecl(m))
    .some((m) => AstUtils.streamAllContents(m).some((n) => isEmitStmt(n) && n.event.ref === event));
}

const propertyOf = (
  holder: Aggregate | EntityPart | Workflow,
  name: string,
): Property | undefined =>
  isAggregate(holder)
    ? chainProperties(holder).find((p) => p.name === name)
    : (holder.members as AstNode[]).filter(isProperty).find((p) => p.name === name);

/** The declared field an assignment in an aggregate's, a part's or a workflow's body writes:
 *  the last segment, on the holder the typing pass gave the path before it. */
function assignedField(stmt: AssignOrCallStmt): Property | undefined {
  const lv = stmt.target;
  const last = lv.tail.at(-1);
  if (last === undefined) {
    const owner =
      AstUtils.getContainerOfType(stmt, isEntityPart) ??
      AstUtils.getContainerOfType(stmt, isAggregate) ??
      AstUtils.getContainerOfType(stmt, isWorkflow);
    return owner && propertyOf(owner, lv.head);
  }
  const at = typingFor(lv).lvalueStepsAt(lv)?.at(-2);
  const holder = at?.kind === "optional" ? at.inner : at;
  return holder?.kind === "record" &&
    (holder.shape.of === "aggregate" ||
      holder.shape.of === "part" ||
      holder.shape.of === "workflow")
    ? propertyOf(holder.shape.ref, last)
    : undefined;
}
