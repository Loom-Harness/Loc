// An unqualified name means the declaration of the enclosing context first.
//
// This is the one test of "does the enclosing context declare this name", read
// by the scope provider (`ddd-scope.ts`), the typing pass's by-name index
// (`typing/decl-index.ts`) and lowering's by-name lookups (`lower-types.ts`).
// All three rank a declaration of another context BELOW a local one of any
// kind: a local `event Thing` wins over a sibling's `valueObject Thing` even
// where the slot, or the lookup, asks for a value object.

import { type AstNode, AstUtils } from "langium";
import { projectNodes } from "./composed-roots.js";
import {
  isAggregate,
  isBoundedContext,
  isCriterion,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isPayloadDecl,
  isPolicyDecl,
  isPortDecl,
  isProjection,
  isRepository,
  isRetrieval,
  isValueObject,
  isWorkflow,
} from "./generated/ast.js";

/** The kinds a bare name in a type, receiver or call position can denote. */
function isNamedDeclaration(n: AstNode): boolean {
  return (
    isAggregate(n) ||
    isValueObject(n) ||
    isEnumDecl(n) ||
    isEventDecl(n) ||
    isPayloadDecl(n) ||
    isWorkflow(n) ||
    isProjection(n) ||
    isCriterion(n) ||
    isRetrieval(n) ||
    isPolicyDecl(n) ||
    isDomainService(n) ||
    isPortDecl(n) ||
    isRepository(n) ||
    isFunctionDecl(n)
  );
}

/** The enums `name` the model declares outside every context, which no `Context.Name`
 *  spells. */
export function systemEnums(from: AstNode, name: string): AstNode[] {
  return projectNodes(from)
    .filter(
      (n) => isEnumDecl(n) && n.name === name && !AstUtils.getContainerOfType(n, isBoundedContext),
    )
    .toArray();
}

/** What the context around `from` declares under `name`: its own members, plus
 *  the parts of the aggregate `from` sits in (a part is visible nowhere else).
 *  Empty when `from` is outside every context. */
export function localDeclarations(from: AstNode | undefined, name: string): AstNode[] {
  if (!from) return [];
  const ctx = AstUtils.getContainerOfType(from, isBoundedContext);
  if (!ctx) return [];
  const named = (n: AstNode): boolean => (n as { name?: unknown }).name === name;
  const out: AstNode[] = ctx.members.filter((m) => isNamedDeclaration(m) && named(m));
  const aggregate = AstUtils.getContainerOfType(from, isAggregate);
  if (aggregate) out.push(...aggregate.members.filter((m) => isEntityPart(m) && named(m)));
  return out;
}
