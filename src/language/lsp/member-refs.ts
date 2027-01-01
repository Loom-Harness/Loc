// ---------------------------------------------------------------------------
// Shared member-access resolution for References and Rename.
//
// `MemberAccess.member` and a bare `NameRef` to a `this`-member are plain
// string tokens, not Langium cross-references, so the index-driven default
// References/Rename providers can't see them.  This module computes, for a
// given member declaration, every usage-site CST token across a document by
// reusing the same `typeOf` / `stepIntoNode` resolution the definition
// provider uses — never textual matching.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils, type CstNode, GrammarUtils, type LangiumDocument } from "langium";
import {
  type Aggregate,
  type Component,
  type EntityPart,
  isAggregate,
  isBoundedContext,
  isComponent,
  isEntityPart,
  isEnumDecl,
  isEnumValue,
  isEventDecl,
  isLetStmt,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPage,
  isPayloadDecl,
  isPostfixChain,
  isProjection,
  isProperty,
  isStateBlock,
  isStore,
  isValueObject,
  isWorkflow,
  type LValue,
  type MemberSuffix,
  type NameRef,
  type Page,
  type Projection,
  type Property,
  type StateField,
  type Store,
  type ValueObject,
  type Workflow,
} from "../generated/ast.js";
import { writtenNodes } from "../page-macro-sites.js";
import {
  envForNode,
  iterateEntityMembers,
  resolveTypeRef,
  stepInto,
  stepIntoNode,
  suffixType,
  type Ty,
  typeOf,
} from "../type-system.js";

type EntityLike = Aggregate | EntityPart | ValueObject;

function isEntityLike(n: AstNode | undefined): n is EntityLike {
  return !!n && (isAggregate(n) || isEntityPart(n) || isValueObject(n));
}

/** Member declarations addressed through member-access / bare this-refs —
 *  the kinds whose usages live in plain string tokens, not cross-references.
 *  `Operation` is included: operation call sites (`order.close()`) are
 *  `MemberSuffix` tokens invisible to the cross-reference index, so renaming an
 *  operation must go through the member-usage rewrite path, not the default
 *  index-driven rename (which would leave every call site stale). */
export function isRenameableMember(node: AstNode): boolean {
  // Enum values are referenced through string-token NameRefs (`state := Open`)
  // / member access (`Status.Open`) the cross-reference index can't see, so —
  // like aggregate members — they rename through the member-usage path.
  if (isEnumValue(node)) return true;
  // an event's or a record's field is read through member access and written by
  // `emit` / `send` or a literal
  if (node.$type === "Property" && (isEventDecl(node.$container) || isPayloadDecl(node.$container)))
    return true;
  if (!isEntityLike(node.$container)) return false;
  const t = node.$type;
  return (
    t === "Property" ||
    t === "Containment" ||
    t === "DerivedProp" ||
    t === "FunctionDecl" ||
    t === "Operation" ||
    t === "PartOperation"
  );
}

/** The CST node of the `.member` identifier token of a member access
 *  suffix. */
export function memberNameCst(ms: MemberSuffix): CstNode | undefined {
  return GrammarUtils.findNodeForProperty(ms.$cstNode, "member");
}

/** Walk head + prior suffixes of a PostfixChain to compute the
 *  receiver type at the given MemberSuffix.  Mirrors the same walk
 *  used by the definition / completion / semantic-tokens providers. */
function receiverTypeForSuffix(ms: MemberSuffix): Ty | undefined {
  const chain = ms.$container;
  if (!isPostfixChain(chain)) return undefined;
  const idx = chain.suffixes.indexOf(ms);
  if (idx < 0) return undefined;
  // The single pass's answer: the head's type, or the previous suffix's.
  return idx === 0 ? typeOf(chain.head, envForNode(ms)) : suffixType(chain.suffixes[idx - 1]!);
}

/** The member declaration a `MemberSuffix` resolves to via its receiver's
 *  type, or `undefined` when the receiver type is unknown. */
function stepFromReceiver(ms: MemberSuffix): AstNode | undefined {
  const recvType = receiverTypeForSuffix(ms);
  return recvType ? stepIntoNode(recvType, ms.member) : undefined;
}

/** The CST node of a `NameRef`'s identifier token. */
export function nameRefCst(nr: NameRef): CstNode | undefined {
  return GrammarUtils.findNodeForProperty(nr.$cstNode, "name");
}

/** If `cstNode` sits on a member-access token, resolve the member's
 *  declaration via the receiver's type. */
export function memberDeclAt(cstNode: CstNode): AstNode | undefined {
  const ast = cstNode.astNode;
  if (isMemberSuffix(ast)) {
    // Qualified enum access (`Status.Open`) first: the head `Status` is an
    // enum NAME, which types as `unknown` as a value expression, so the
    // receiver-type walk below can't reach the value.  Resolve it directly.
    const enumVal = qualifiedEnumValueDecl(ast);
    if (enumVal) return enumVal;
    const recvType = receiverTypeForSuffix(ast);
    if (!recvType) return undefined;
    return stepIntoNode(recvType, ast.member);
  }
  if (isNameRef(ast)) {
    return nameRefDecl(ast);
  }
  return undefined;
}

/** Resolve a bare `NameRef` to the member declaration it names, if any. Uses
 *  the same `envForNode` the type system uses, so it sees members reachable in
 *  every expression position — aggregate/VO bodies, and the source aggregate of
 *  repository find filters (where the aggregate comes
 *  through a cross-reference, not containment) — and a closer param / let /
 *  lambda binding correctly shadows the member (env precedence). */
export function nameRefDecl(nr: NameRef): AstNode | undefined {
  const name = nr.name;
  if (typeof name !== "string") return undefined;
  // A closer same-named binding (lambda param, operation/function/workflow
  // param, `let`) shadows the member — that reference is not a member usage,
  // so renaming the member must leave it alone.  `envForNode` doesn't always
  // model lambda-param shadowing, so guard explicitly.
  if (localShadows(nr, name)) return undefined;
  const sym = envForNode(nr).resolve(name);
  if (sym && isRenameableMember(sym.origin)) return sym.origin;
  // Fallback: a bare reference to an entity member the expression env doesn't
  // surface — notably a bare function call (`tax()`), which the type system
  // resolves through a separate call-lookup, not `env.resolve`.  Resolve it
  // against the enclosing entity's members, mirroring `collectLValueUsages`'
  // head resolution.
  const owner = nearestEntity(nr);
  if (owner) {
    const info = iterateEntityMembers(owner).find((m) => m.name === name);
    if (info && isRenameableMember(info.node)) return info.node;
  }
  // Enum value: a bare reference (`state := Open`) resolves to the first enum
  // in the enclosing context with a value of that name — mirroring lower-expr's
  // `resolveNameRef` enum-value lookup exactly (so usages match how the model
  // actually lowers).  Falls last, after locals / members.
  return resolveEnumValue(nr, name);
}

/** The enum value a bare `NameRef` resolves to in its context, or `undefined`.
 *  Mirrors `lower-expr.ts:resolveNameRef` — first `enum` (in context order)
 *  with a value of that name. */
function resolveEnumValue(node: AstNode, name: string): AstNode | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  if (!ctx) return undefined;
  for (const m of ctx.members) {
    if (isEnumDecl(m)) {
      const v = m.values.find((val) => val.name === name);
      if (v) return v;
    }
  }
  return undefined;
}

/** The enum value a *qualified* access (`Status.Open`) names, or `undefined`.
 *  Resolves the head `NameRef` ("Status") to the like-named `enum` in the
 *  enclosing context, then the suffix `.member` ("Open") to that enum's value.
 *  This is the qualified counterpart of `resolveEnumValue`: it pins the enum by
 *  the head name (not context order), and it reaches values the receiver-type
 *  walk can't — the head types as `unknown` as a value expression. */
function qualifiedEnumValueDecl(ms: MemberSuffix): AstNode | undefined {
  const chain = ms.$container;
  if (!isPostfixChain(chain)) return undefined;
  // Only the first suffix is a bare-name `enum.value` access; deeper suffixes
  // (`Status.Open.something`) are member access on a value, not enum-qualified.
  if (chain.suffixes.indexOf(ms) !== 0) return undefined;
  const head = chain.head;
  if (!isNameRef(head)) return undefined;
  const ctx = AstUtils.getContainerOfType(ms, isBoundedContext);
  if (!ctx) return undefined;
  for (const m of ctx.members) {
    if (isEnumDecl(m) && m.name === head.name) {
      return m.values.find((v) => v.name === ms.member);
    }
  }
  return undefined;
}

function nearestEntity(node: AstNode): EntityLike | undefined {
  let n: AstNode | undefined = node.$container;
  while (n) {
    if (isEntityLike(n)) return n;
    n = n.$container;
  }
  return undefined;
}

/** Conservative: any enclosing lambda param, function/operation/workflow
 *  parameter, or `let` binding with the same name shadows the member. */
function localShadows(node: AstNode, name: string): boolean {
  let n: AstNode | undefined = node.$container;
  while (n && !isEntityLike(n)) {
    // Every kind that binds says so with one of these three properties: a lambda, a
    // reactor and a fold their `param`, a callable its `params`, a block its `let`s.
    const { param, params, body } = n as { param?: unknown; params?: unknown; body?: unknown };
    if (param === name) return true;
    if (Array.isArray(params) && params.some((p) => p.name === name)) return true;
    if (Array.isArray(body) && body.some((s) => isLetStmt(s) && s.name === name)) return true;
    n = n.$container;
  }
  return false;
}

/** The state an assignment at `node` can write: what the host around it declares. */
function stateAround(node: AstNode): readonly (StateField | Property)[] {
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

/** The member of the entity around it, or the state of the component, page, store, workflow
 *  or projection, that the head of `lv` names.  An assignment writes that whatever local has
 *  its name (`note := note`), as it is lowered; a call (`order.confirm()`) is on the local. */
function lvalueMember(lv: LValue): { node: AstNode; type: Ty } | undefined {
  if (lv.call && !lv.thisRef && localShadows(lv, lv.head)) return undefined;
  const state = lv.call ? undefined : stateAround(lv).find((f) => f.name === lv.head);
  if (state) return { node: state, type: resolveTypeRef(state.type) };
  const seen = new Set<AstNode>();
  let owner = nearestEntity(lv);
  while (owner && !seen.has(owner)) {
    seen.add(owner);
    const own = iterateEntityMembers(owner).find((m) => m.name === lv.head);
    if (own) return own;
    owner = isAggregate(owner) ? owner.superType?.ref : undefined;
  }
  return undefined;
}

/** The declaration the head of `lv` names: that member, else what the name is bound to. */
export const lvalueDecl = (lv: LValue): AstNode | undefined =>
  lvalueMember(lv)?.node ?? envForNode(lv).resolve(lv.head)?.origin;

/** The member segments of an `LValue` — a `this`-member target (`status := …`,
 *  `a.b := …`) or a call statement on a value (`order.confirm()`).  A head that
 *  is a member of the enclosing entity is itself a usage; any other head is the
 *  local, parameter or loop variable it resolves to, and only the segments after
 *  it are.  Walks them through the type system, collecting the tokens that
 *  resolve to `target`. */
function collectLValueUsages(lv: LValue, target: AstNode, out: CstNode[]): void {
  const head = lv.head;
  const info = lvalueMember(lv);
  if (info?.node === target) pushCst(memberNameCstOf(lv, "head"), out);
  let cur: Ty | undefined = info?.type ?? envForNode(lv).resolve(head)?.type;
  if (!cur) return;
  const tailCsts = GrammarUtils.findNodesForProperty(lv.$cstNode, "tail");
  lv.tail.forEach((seg, i) => {
    const recv: Ty = cur!.kind === "optional" ? cur!.inner : cur!;
    if (stepIntoNode(recv, seg) === target) pushCst(tailCsts[i], out);
    cur = stepInto(recv, seg);
  });
}

function memberNameCstOf(lv: LValue, prop: "head"): CstNode | undefined {
  return GrammarUtils.findNodeForProperty(lv.$cstNode, prop);
}

function pushCst(cst: CstNode | undefined, out: CstNode[]): void {
  if (cst) out.push(cst);
}

/** Every usage-site token in `doc` whose member resolves to `target`. */
export function collectMemberUsages(doc: LangiumDocument, target: AstNode): CstNode[] {
  const root = doc.parseResult?.value;
  if (!root) return [];
  const out: CstNode[] = [];
  for (const node of writtenNodes(root)) {
    if (isMemberSuffix(node)) {
      // Qualified enum access (`Status.Open`) before the receiver-type walk —
      // the head enum NAME types as `unknown`, so `stepIntoNode` misses it.
      const decl = qualifiedEnumValueDecl(node) ?? stepFromReceiver(node);
      if (decl === target) {
        const cst = memberNameCst(node);
        if (cst) out.push(cst);
      }
    } else if (isNameRef(node)) {
      if (nameRefDecl(node) === target) {
        const cst = nameRefCst(node);
        if (cst) out.push(cst);
      }
    } else if (isLValue(node)) {
      collectLValueUsages(node, target, out);
    }
  }
  return out;
}
