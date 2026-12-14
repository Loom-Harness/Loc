// What Loom code may not do with a built-in aggregate (`DeadLetter`;
// `src/util/builtin-aggregates.ts`).
//
//   loom.builtin-readonly  its rows are the runtime's: no `create`, and no
//                          repository write (`remove`).  Its operations are
//                          the only writes, and their effects are the
//                          runtime's.  The one exception is an observer's
//                          append to an append-only built-in (`AuditEntry`):
//                          the row is the record of the observed write, in
//                          that write's transaction (`changeAudited`).
//   loom.builtin-position  a `DeadLetter id` stands only where a request names
//                          one: a command / query / response record, a handler
//                          or workflow `create` parameter, a page or component
//                          parameter.  A domain row, an event, a value object
//                          or a domain signature never points at machinery.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { builtinAggregate } from "../../util/builtin-aggregates.js";
import { isRepoWriteName } from "../../util/repository-contract.js";
import { builtinDecl, builtinDocumentOf } from "../builtin-libraries.js";
import { observerAppendCallOf } from "../factory-call.js";
import {
  isAggregate,
  isIdType,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isRepository,
  isTypeRef,
  type Model,
} from "../generated/ast.js";
import { positionLabel, type TypePosition, typeRefPosition } from "../type-positions.js";
import { modelContents } from "./model-contents.js";

/** The positions a built-in aggregate's id may stand in. */
const ID_POSITIONS: ReadonlySet<TypePosition> = new Set<TypePosition>([
  "payload-field",
  "create-param",
  "create-return",
  "command-handler-param",
  "command-handler-return",
  "query-handler-param",
  "query-handler-return",
  "component-param",
  "page-param",
]);

/** The built-in aggregate `node` is, when it is one. */
function builtinAggregateOf(node: AstNode | undefined): string | undefined {
  if (!node || !isAggregate(node) || !builtinDocumentOf(node)) return undefined;
  return builtinAggregate(node.name)?.name;
}

export function checkBuiltinAggregateUses(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isIdType(node)) {
      const name = builtinAggregateOf(node.target?.ref);
      if (!name) continue;
      const typeRef = AstUtils.getContainerOfType(node.$container, isTypeRef);
      const position = typeRef ? typeRefPosition(typeRef) : "other";
      if (ID_POSITIONS.has(position)) continue;
      accept(
        "error",
        diagMessage("loom.builtin-position", { name, position: positionLabel(position) }),
        { node, code: "loom.builtin-position" },
      );
      continue;
    }
    const call = calledMember(node);
    if (!call) continue;
    const decl = builtinDecl(call.receiver, node);
    if (!decl) continue;
    const agg = isAggregate(decl)
      ? builtinAggregateOf(decl)
      : isRepository(decl)
        ? builtinAggregateOf(decl.aggregate?.ref)
        : undefined;
    if (!agg) continue;
    const writes = isAggregate(decl) ? call.member === "create" : isRepoWriteName(call.member);
    if (!writes) continue;
    if (
      isAggregate(decl) &&
      observerAppendCallOf(node) &&
      builtinAggregate(agg)?.capabilities.includes("appendOnly")
    )
      continue;
    accept(
      "error",
      diagMessage("loom.builtin-readonly", { name: agg, call: `${call.receiver}.${call.member}` }),
      { node, code: "loom.builtin-readonly" },
    );
  }
}

/** `Receiver.member(…)`, as an expression or as a call statement. */
function calledMember(node: AstNode): { receiver: string; member: string } | undefined {
  if (isPostfixChain(node) && isNameRef(node.head)) {
    const first = node.suffixes[0];
    if (first && isMemberSuffix(first) && first.call)
      return { receiver: node.head.name, member: first.member };
  }
  if (isLValue(node) && node.call && !node.thisRef && node.tail.length === 1)
    return { receiver: node.head, member: node.tail[0] as string };
  return undefined;
}
