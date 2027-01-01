// Which declaration a plain name in a formula names, where the grammar keeps the
// name as text: a binding, a member of a record, a function, a criterion, a policy or
// an operation of a domain service.  `rule-closure.ts` follows a rule through it and
// `canonical-form.ts` writes names as resolved, so both agree on what a name means.

import type { AstNode } from "langium";
import { projectDeclarations } from "./composed-roots.js";
import {
  type DomainService,
  isAggregate,
  isBoundedContext,
  isCriterion,
  isDomainService,
  isEntityPart,
  isFunctionDecl,
  isModel,
  isNameRef,
  isPolicyDecl,
  isPostfixChain,
  isSystem,
  isValueObject,
  type MemberSuffix,
  type NameRef,
} from "./generated/ast.js";
import { isAnyOperation } from "./operation-decl.js";
import { envForNode, stepIntoNode, suffixType, type Ty, typeOf } from "./type-system.js";

/** What `ref` names: the binding or the field in scope, else a function or an
 *  operation of an enclosing record or its bases, a criterion or a policy of the
 *  context, or a function of the project.  Undefined for a name the model does not
 *  declare (`currentUser`, a builtin) and for an enum's value. */
export function declarationOf(ref: NameRef): AstNode | undefined {
  return envForNode(ref).resolve(ref.name)?.origin ?? callableInScope(ref, ref.name);
}

/** The function, operation, criterion or policy `name` calls at `n`. */
export function callableInScope(n: AstNode, name: string): AstNode | undefined {
  for (let c = n.$container; c; c = c.$container) {
    for (const members of memberLists(c)) {
      const decl = members.find(
        (m) =>
          (m as { name?: unknown }).name === name &&
          (isFunctionDecl(m) ||
            isAnyOperation(m) ||
            isCriterion(m) ||
            (isPolicyDecl(m) && m.returnType !== undefined)),
      );
      if (decl) return decl;
    }
    if (isBoundedContext(c)) break;
  }
  return projectDeclarations(n).find(
    (m) =>
      isFunctionDecl(m) && m.name === name && (isModel(m.$container) || isSystem(m.$container)),
  );
}

/** The members of `owner`, then those of the aggregates it extends. */
function memberLists(owner: AstNode): (readonly AstNode[])[] {
  const members = (owner as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  if (!isAggregate(owner)) return [members as AstNode[]];
  const chain = new Set([owner]);
  for (const agg of chain) if (agg.superType?.ref) chain.add(agg.superType.ref);
  return [...chain].map((agg) => agg.members);
}

/** The declaration a `.member` names: an operation of a service, else the member of
 *  the receiver's type or of an aggregate it extends. */
export function memberDeclaration(suffix: MemberSuffix): AstNode | undefined {
  const chain = suffix.$container;
  if (!isPostfixChain(chain)) return undefined;
  const at = chain.suffixes.indexOf(suffix);
  if (at === 0 && isNameRef(chain.head)) {
    const service = serviceNamed(chain.head);
    if (service) return service.operations.find((op) => op.name === suffix.member);
  }
  const typed: Ty =
    at === 0 ? typeOf(chain.head, envForNode(suffix)) : suffixType(chain.suffixes[at - 1]!);
  const receiver = typed.kind === "optional" ? typed.inner : typed;
  const own = stepIntoNode(receiver, suffix.member);
  if (own) return own;
  return receiver.kind === "record" && receiver.shape.of === "aggregate"
    ? memberLists(receiver.shape.ref)
        .flat()
        .find((m) => (m as { name?: unknown }).name === suffix.member)
    : undefined;
}

/** The domain service `head` names, when nothing in scope has its name. */
export function serviceNamed(head: NameRef): DomainService | undefined {
  if (envForNode(head).resolve(head.name)) return undefined;
  return projectDeclarations(head).find(
    (m): m is DomainService => isDomainService(m) && m.name === head.name,
  );
}

/** `name` with its owner's before it, for a member of a record or a service; bare for
 *  a binding and for a declaration of a context or of the project. */
export function qualifiedName(decl: AstNode, name: string): string {
  const owner = decl.$container;
  return owner &&
    (isAggregate(owner) || isEntityPart(owner) || isValueObject(owner) || isDomainService(owner))
    ? `${owner.name}.${name}`
    : name;
}

/** The record whose member `decl` is, read through `this` where it stands bare. */
export function isRecordMember(decl: AstNode): boolean {
  const owner = decl.$container;
  return !!owner && (isAggregate(owner) || isEntityPart(owner) || isValueObject(owner));
}
