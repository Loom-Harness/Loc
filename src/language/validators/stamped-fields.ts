// A `stamped` field and the `stamp` rule that sets it belong together:
//
//   stamped createdAt: datetime
//   stamp onCreate { createdAt := now() }
//
// The word promises a reader that nothing else writes the field, and the rule
// has to exist, or the field has no value.  A stamp may also set an `internal`
// field, which no client sees, and a `token`, the version a save counts up.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { FILTER_ORIGIN_TAG } from "../../util/capability-tag.js";
import { takesStamp } from "../../util/field-access.js";
import { UNIGNORABLE_STAMP_CAPABILITY } from "../../util/unignorable-stamp.js";
import { chainProperties } from "../factory-call.js";
import {
  type Aggregate,
  type AssignOrCallStmt,
  isAggregate,
  isAssignOrCallStmt,
  isBoundedContext,
  isCapability,
  isEntityPart,
  isProperty,
  isStampDecl,
  type Model,
  type Property,
  type StampDecl,
} from "../generated/ast.js";
import { pathString } from "./_shared.js";
import { assignedField } from "./immutable-fields.js";
import { modelContents } from "./model-contents.js";

export function checkStampedFields(model: Model, accept: ValidationAcceptor): void {
  const judged = new Set<Property>();
  for (const node of modelContents(model)) {
    if (isProperty(node)) checkPlace(node, accept);
    else if (isStampDecl(node)) checkSets(node, accept);
    else if (isAggregate(node)) {
      checkTargets(node, judged, accept);
      checkEachHasStamp(node, accept);
    } else if (isAssignOrCallStmt(node) && node.op) {
      if (AstUtils.getContainerOfType(node, isStampDecl)) continue;
      if (assignedField(node)?.access === "stamped") {
        accept("error", diagMessage("loom.assign-to-stamped", { path: pathString(node.target) }), {
          node,
          property: "target",
          code: "loom.assign-to-stamped",
        });
      }
    }
  }
}

/** A stamp sets a value.  `n += 1` is written out, `n := n + 1`: a reader of the
 *  rule sees where the count starts from. */
function checkSets(stamp: StampDecl, accept: ValidationAcceptor): void {
  for (const stmt of stamp.assignments) {
    if (!stmt.$cstNode || !stmt.op || stmt.op === ":=") continue;
    accept(
      "error",
      diagMessage("loom.stamp-compound-assign", {
        field: targetName(stmt),
        op: stmt.op,
        value: stmt.value?.$cstNode?.text,
      }),
      { node: stmt, property: "op", code: "loom.stamp-compound-assign" },
    );
  }
}

/** Where a field may be `protected`: where an operation changes it, on an
 *  aggregate, a part of one or a capability.  A value object and a record are
 *  built whole, often by the client, so nothing there keeps the promise. */
function checkProtectedPlace(field: Property, accept: ValidationAcceptor): void {
  const owner: AstNode = field.$container;
  if (isAggregate(owner) || isEntityPart(owner) || isCapability(owner)) return;
  accept(
    "error",
    diagMessage("loom.protected-field-place", {
      field: field.name,
      owner: (owner as { name?: string }).name,
    }),
    { node: field, property: "access", code: "loom.protected-field-place" },
  );
}

/** Where a field may be `stamped`: an aggregate or a capability holds the
 *  rule.  An event-sourced aggregate changes by its folds alone.  A capability's
 *  field is judged where the capability declares it; on an event-sourced
 *  aggregate `loom.capability-event-sourced` refuses the capability. */
function checkPlace(field: Property, accept: ValidationAcceptor): void {
  if (!field.$cstNode) return;
  if (field.access === "protected") checkProtectedPlace(field, accept);
  if (field.access !== "stamped") return;
  const owner: AstNode = field.$container;
  const eventSourced = isAggregate(owner) && owner.persistedAs === "eventLog";
  const ownerName = (owner as { name?: string }).name;
  if (eventSourced || !(isAggregate(owner) || isCapability(owner))) {
    accept(
      "error",
      eventSourced
        ? diagMessage("loom.stamped-field-place#folded", { field: field.name, owner: ownerName })
        : diagMessage("loom.stamped-field-place", { field: field.name, owner: ownerName }),
      { node: field, property: "access", code: "loom.stamped-field-place" },
    );
  } else if (field.default) {
    accept("error", diagMessage("loom.stamped-field-default", { field: field.name }), {
      node: field,
      property: "default",
      code: "loom.stamped-field-default",
    });
  }
}

/** The targets of the stamps that land on `agg`: its own, a base's, a context's
 *  and a capability's (whose copy has no place in the source).  The field is
 *  the one `agg` has, which may redeclare a base's or a capability's.  The error
 *  stands on the statement of the aggregate's own stamp, else on the field, else
 *  on the aggregate; once per field, however many stamps set it. */
function checkTargets(agg: Aggregate, judged: Set<Property>, accept: ValidationAcceptor): void {
  // `loom.stamp-on-event-sourced-invalid` judges a stamp on folded state.
  if (agg.persistedAs === "eventLog") return;
  const fields = new Map(propertiesOf(agg).map((p) => [p.name, p]));
  for (const stamp of stampsOn(agg)) {
    const capability = (stamp as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
    // `tenantOwned` declares an `internal` field, so any other word is on a field
    // that stands in for it: `loom.tenant-field-collision` refuses that one.
    if (capability === UNIGNORABLE_STAMP_CAPABILITY) continue;
    for (const stmt of stamp.assignments) {
      const field = fields.get(targetName(stmt));
      if (!field || judged.has(field) || takesStamp(field.access)) continue;
      judged.add(field);
      const message = diagMessage("loom.stamp-target-not-stamped", {
        agg: agg.name,
        field: field.name,
        access: field.access,
        capability,
      });
      const code = "loom.stamp-target-not-stamped";
      if (stamp.$container === agg && stmt.$cstNode) {
        accept("error", message, { node: stmt, property: "target", code });
      } else {
        const here = field.$container === agg && field.$cstNode;
        accept("error", message, { node: here ? field : agg, property: "name", code });
      }
    }
  }
}

/** Every `stamped` field of an aggregate that can exist has a rule that sets
 *  it, and one that runs at creation unless the field may be absent. */
function checkEachHasStamp(agg: Aggregate, accept: ValidationAcceptor): void {
  if (agg.isAbstract || agg.persistedAs === "eventLog") return;
  const fields = propertiesOf(agg).filter((p) => p.access === "stamped");
  if (fields.length === 0) return;
  const stamps = stampsOn(agg);
  for (const field of fields) {
    const on = stamps.filter((s) => s.assignments.some((a) => targetName(a) === field.name));
    if (on.some((s) => s.events.includes("onCreate"))) continue;
    if (on.length > 0 && field.type.optional) continue;
    accept(
      "error",
      on.length > 0
        ? diagMessage("loom.stamped-without-stamp#on-create", { agg: agg.name, field: field.name })
        : diagMessage("loom.stamped-without-stamp", { agg: agg.name, field: field.name }),
      {
        node: field.$cstNode ? field : agg,
        property: "name",
        code: "loom.stamped-without-stamp",
      },
    );
  }
}

/** The field a stamp's statement sets (`at` and `this.at`). */
export const targetName = (stmt: AssignOrCallStmt): string => stmt.target.head;

const propertiesOf = (agg: Aggregate): readonly Property[] => chainProperties(agg);

/** The stamps that run on a save of `agg`: its own, its bases' and those of
 *  the contexts that hold them. */
export function stampsOn(agg: Aggregate): StampDecl[] {
  const out: StampDecl[] = [];
  const seen = new Set<Aggregate>();
  for (let a: Aggregate | undefined = agg; a && !seen.has(a); a = a.superType?.ref) {
    seen.add(a);
    out.push(...a.members.filter(isStampDecl));
    if (isBoundedContext(a.$container)) out.push(...a.$container.members.filter(isStampDecl));
  }
  return out;
}
