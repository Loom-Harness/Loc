// The base name of an operation's handler and request record.  A multi-word
// operation is named by itself (`Order.addLine` → `AddLine`) when that name is
// unambiguous across the project; otherwise, and for a one-word operation, the
// aggregate qualifies it (`ConfirmOrder`, `AddLineOrder`).  The scope is the
// whole project because one OpenAPI document can carry several apis, and the
// handler name is the operationId.

import { type AstNode, AstUtils } from "langium";
import { contextMembers } from "../../../language/builtin-libraries.js";
import { headerCalls } from "../../../language/decl-header.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isCommandHandler,
  isCreate,
  isModel,
  isOperation,
  type Model,
} from "../../../language/generated/ast.js";
import { originOf } from "../../../language/macro-origin.js";
import { takesCommand } from "../../../language/served-operation.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { BUILTIN_MULTI_WORD_OPERATIONS } from "../builtin-operation-names.js";

/** The files a project's names are unique over, per root document. */
const projectRoots = new WeakMap<Model, readonly Model[]>();

export function setNamingScope(model: Model, roots: readonly Model[]): void {
  projectRoots.set(model, roots);
}

/** An operation named like one the built-in macros write (`has softDelete`)
 *  keeps the aggregate: models put it on several aggregates, so its short name
 *  would not last.  Keyed on the name, so an unfolded macro keeps it. */
const BUILTIN_NAMES_KEEP_AGGREGATE = true;

const isMultiWord = (name: string): boolean => /[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(name);

function modelOf(node: AstNode): Model | undefined {
  let at: AstNode | undefined = node;
  while (at && !isModel(at)) at = at.$container;
  return at;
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
          if (!isOperation(m) || !takesCommand(m)) continue;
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

/** Whether `ctx` says `has handlers`. */
export function writesHandlers(ctx: BoundedContext): boolean {
  return headerCalls(ctx.header).some((c) => c.name === "handlers");
}

/** The name the source of `agg`'s context gives the operation's handler, where the
 *  context does not say `has handlers`: an unfolded handler keeps the name it was
 *  written under, though the short name now has a declaration of the author's. */
function writtenName(short: string, agg: Aggregate): string | undefined {
  const ctx = agg.$container;
  if (!isBoundedContext(ctx) || writesHandlers(ctx)) return undefined;
  return [`${short}${upperFirst(agg.name)}`, short].find((name) =>
    ctx.members.some((m) => isCommandHandler(m) && m.name === name),
  );
}

export function operationBaseName(opName: string, agg: Aggregate): string {
  const short = upperFirst(opName);
  const written = isMultiWord(opName) ? writtenName(short, agg) : undefined;
  if (written) return written;
  if (
    isMultiWord(opName) &&
    !(BUILTIN_NAMES_KEEP_AGGREGATE && BUILTIN_MULTI_WORD_OPERATIONS.has(opName)) &&
    isFree(short, opName, agg)
  ) {
    return short;
  }
  return `${short}${upperFirst(agg.name)}`;
}
