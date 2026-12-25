// The base name of an operation's handler and request record.  A multi-word
// operation is named by itself (`Order.addLine` → `AddLine`) when that name is
// unambiguous across the project; otherwise, and for a one-word operation, the
// aggregate qualifies it (`ConfirmOrder`, `AddLineOrder`).  The scope is the
// whole project because one OpenAPI document can carry several apis, and the
// handler name is the operationId.
//
// A context hosted on a frozen backend keeps `<Op><Agg>`: that backend's
// emitters spell the name themselves, and a context has one host.

import { type AstNode, AstUtils } from "langium";
import { contextMembers } from "../../../language/builtin-libraries.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isCreate,
  isDeployable,
  isModel,
  isOperation,
  type Model,
} from "../../../language/generated/ast.js";
import { originOf } from "../../../language/macro-origin.js";
import { factsFor } from "../../../platform/metadata.js";
import { plural, upperFirst } from "../../../util/naming.js";

/** The files a project's names are unique over, per root document. */
const projectRoots = new WeakMap<Model, readonly Model[]>();

export function setNamingScope(model: Model, roots: readonly Model[]): void {
  projectRoots.set(model, roots);
}

const isMultiWord = (name: string): boolean => /[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(name);

function modelOf(node: AstNode): Model | undefined {
  let at: AstNode | undefined = node;
  while (at && !isModel(at)) at = at.$container;
  return at;
}

/** Whether a frozen backend hosts the context of `agg`. */
function hostedOnFrozen(agg: Aggregate): boolean {
  const root = modelOf(agg);
  const context = AstUtils.getContainerOfType(agg, isBoundedContext)?.name;
  if (!root || context === undefined) return false;
  return (projectRoots.get(root) ?? [root]).some((model) =>
    AstUtils.streamAllContents(model)
      .filter(isDeployable)
      .some(
        (d) =>
          factsFor(d.platform)?.frozen === true &&
          d.contextRefs.some((r) => r.$refText === context),
      ),
  );
}

/** Whether `name` alone identifies the operation `opName` of `agg`. */
function isFree(name: string, opName: string, agg: Aggregate): boolean {
  const root = modelOf(agg);
  if (!root) return false;
  for (const model of projectRoots.get(root) ?? [root]) {
    for (const node of AstUtils.streamAllContents(model)) {
      if (!isBoundedContext(node)) continue;
      for (const member of contextMembers(node)) {
        // A declaration the author wrote under this name keeps it.
        const own = (member as { name?: string }).name;
        if (own === name && originOf(member) === undefined) return false;
        if (!isAggregate(member)) continue;
        if (
          name === `Create${member.name}` ||
          name === `Destroy${member.name}` ||
          name === `Get${member.name}ById` ||
          name === `List${plural(member.name)}`
        ) {
          return false;
        }
        for (const m of member.members ?? []) {
          if (isCreate(m) && m.name && name === `${upperFirst(m.name)}${member.name}`) return false;
          if (!isOperation(m) || m.private) continue;
          const same = member.name === agg.name && m.name === opName;
          if (same) continue;
          // Another operation of this name, or one whose qualified name is it.
          if (upperFirst(m.name) === name) return false;
          if (`${upperFirst(m.name)}${member.name}` === name) return false;
        }
      }
    }
  }
  return true;
}

export function operationBaseName(opName: string, agg: Aggregate): string {
  const short = upperFirst(opName);
  if (isMultiWord(opName) && !hostedOnFrozen(agg) && isFree(short, opName, agg)) return short;
  return `${short}${upperFirst(agg.name)}`;
}
