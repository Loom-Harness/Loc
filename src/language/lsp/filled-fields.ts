// A parameter of a `create` fills the field of its name: the input of an aggregate's create
// does, and the one that gives a workflow its id, unless the body assigns the field itself.
// So does one that an operation names in `patch(…)`.
// The name is all that joins the two, so they are renamed together.

import { type AstNode, AstUtils } from "langium";
import { projectNodes } from "../composed-roots.js";
import { chainProperties } from "../factory-call.js";
import {
  type Aggregate,
  isAggregate,
  isAssignOrCallStmt,
  isCreate,
  isIdType,
  isLValue,
  isNameRef,
  isOperation,
  isParameter,
  isProperty,
  isWorkflow,
  isWorkflowCreateDecl,
  type Operation,
  type Parameter,
  type Property,
  type Statement,
  type Workflow,
} from "../generated/ast.js";
import { isPatchStmt } from "../patch-stmt.js";

/** `target`, and the field it fills or the parameters that fill it. */
export function renamedTogether(target: AstNode): readonly AstNode[] {
  const field = isParameter(target) ? filledBy(target) : target;
  if (!field || !isProperty(field)) return [target];
  const filling = hostsOf(field)
    .flatMap((host): readonly AstNode[] => host.members)
    .filter((m) => isCreate(m) || isWorkflowCreateDecl(m) || isOperation(m))
    .flatMap((c) => c.params)
    .filter((p) => p.$cstNode && p.name === field.name && filledBy(p) === field);
  return [...new Set<AstNode>([target, field, ...filling])];
}

/** The aggregates and the workflow whose creates can fill `field`. */
function hostsOf(field: Property): readonly (Aggregate | Workflow)[] {
  const owner = field.$container;
  if (isWorkflow(owner)) return [owner];
  if (!isAggregate(owner)) return [];
  return projectNodes(owner)
    .filter(isAggregate)
    .filter((a) => chainProperties(a).includes(field))
    .toArray();
}

/** The field that `param` fills by its name alone. */
function filledBy(param: Parameter): AstNode | undefined {
  const create = param.$container;
  if (isOperation(create))
    return patches(create, param.name)
      ? chainProperties(create.$container).find((f) => f.name === param.name)
      : undefined;
  const fields = isCreate(create)
    ? aggregateFields(create.$container)
    : isWorkflowCreateDecl(create) && !create.correlation
      ? idFields(create.$container)
      : [];
  const field = fields.find((f) => f.name === param.name);
  return field && !(create as { body?: Statement[] }).body?.some((s) => assigns(s, field.name))
    ? field
    : undefined;
}

/** What an aggregate's create takes its input into; an event-sourced one stores events. */
const aggregateFields = (host: AstNode): readonly Property[] =>
  isAggregate(host) && host.persistedAs !== "eventLog" ? chainProperties(host) : [];

/** The one field of a workflow's state that is an id names its instances. */
function idFields(workflow: Workflow): readonly Property[] {
  const ids = workflow.members.filter(isProperty).filter((f) => isIdType(f.type?.base));
  return ids.length === 1 ? ids : [];
}

/** Whether the body of `operation` has a `patch(…)` that names `param`. */
const patches = (operation: Operation, param: string): boolean =>
  operation.body
    .filter(isPatchStmt)
    .some((s) => s.target.args.some((a) => isNameRef(a.value) && a.value.name === param));

const assigns = (s: Statement, field: string): boolean =>
  isAssignOrCallStmt(s) &&
  AstUtils.streamContents(s).some(
    (t) => isLValue(t) && !t.call && t.head === field && t.tail.length === 0,
  );
