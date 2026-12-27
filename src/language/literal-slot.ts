// The declared numeric type a bare number is written into.
//
// `r.confirm(50)`, `return 5` and `let z: money = 1` all put a number where the model
// declares a `money`, a `decimal` or a `long`, and the validators admit it there
// (`canPromoteLiteralTo`).  The lowering asks here what the number becomes, at the number
// itself, so no place that lowers an argument or a returned value has to remember to
// convert it: a `50` left as an `int` reaches the generated code as a plain number where
// a decimal object is called.
//
// An operand of `+` or `<` is not a slot: its type comes from the other operand, which the
// typing pass elaborates.

import { type AstNode, AstUtils } from "langium";
import { collectionOp } from "../util/collection-ops.js";
import { COMPARING_MATCHERS } from "../util/intrinsic-matchers.js";
import { intrinsicFor } from "../util/intrinsics.js";
import { repositoryName } from "../util/naming.js";
import { repositoryVerb } from "../util/repository-contract.js";
import { contextMembers } from "./builtin-libraries.js";
import { bindCallArgs } from "./call-args.js";
import { chainProperties, factoryArgs, factoryCallOf } from "./factory-call.js";
import {
  type BuilderEntry,
  type CallArg,
  type Expression,
  isActionDecl,
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallArg,
  isCallSuffix,
  isDomainService,
  isExpectStmt,
  isFunctionDecl,
  isLValue,
  isMatchArm,
  isMatchExpr,
  isMemberSuffix,
  isModel,
  isNameRef,
  isOperation,
  isPortDecl,
  isPostfixChain,
  isProjection,
  isProjectionSelect,
  isProperty,
  isReturnStmt,
  isStateField,
  isTestE2E,
  isTypeRef,
  isUnaryExpr,
  isVariantArm,
  type LValue,
  type MemberSuffix,
  type Parameter,
  type PostfixChain,
  type PostfixSuffix,
  type ProjectionSelect,
} from "./generated/ast.js";
import { resolvePageLink } from "./page-link.js";
import {
  envForNode,
  freeCallFunction,
  freeCallPredicate,
  resolveTypeRef,
  stepInto,
  stepIntoNode,
  suffixType,
  typeOf,
} from "./type-system.js";
import { typingFor } from "./typing/shared.js";
import { Ty } from "./typing/ty.js";
import { resolveComponent, resolveStoreAction } from "./ui-callees.js";
import { isWalkerPrimitive } from "./walker-stdlib.js";

/** The type `value`, a number or a negated one, is written into: an argument's, the answer's
 *  of a function, an operation, a handler or a service, or, for an arm of a
 *  `match` beside one that is a `money`, the whole's.  Undefined elsewhere. */
export function literalSlot(value: Expression): Ty | undefined {
  // The sign belongs to the number: `-5` is judged as one value.
  if (isUnaryExpr(value.$container)) return undefined;
  const whole = matchAround(value);
  if (whole !== value) {
    const type = typingFor(whole).typeAt(whole);
    return type?.kind === "optional" ? type.inner : type;
  }
  const at = value.$container;
  if (isCallArg(at)) return argumentType(at);
  if (isStateField(at)) return resolveTypeRef(at.type);
  if (isProjectionSelect(at)) return columnType(at);
  if (isBuilderEntry(at)) return propType(at);
  const answers =
    (isReturnStmt(at) && !at.fail) || (isFunctionDecl(at) && at.body === value)
      ? answerType(at)
      : undefined;
  const type = answers && resolveTypeRef(answers);
  return type?.kind === "optional" ? type.inner : type;
}

/** The outermost `match` one of whose arms answers `value`; `value` itself without one. */
function matchAround(value: Expression): Expression {
  let whole = value;
  for (;;) {
    const up: AstNode = whole.$container;
    if ((isMatchArm(up) || isVariantArm(up)) && up.value === whole) whole = up.$container;
    else if (isMatchExpr(up) && up.elseExpr === whole) whole = up;
    else return whole;
  }
}

/** The declared answer of the nearest body around `at` that can have one. */
function answerType(at: AstNode) {
  for (let n: AstNode | undefined = at; n && !isBoundedContext(n); n = n.$container) {
    const declared = "returnType" in n ? n.returnType : undefined;
    if (isTypeRef(declared)) return declared;
  }
  return undefined;
}

/** The column of a projection that `select total = 5` fills. */
function columnType(select: ProjectionSelect): Ty | undefined {
  const projection = AstUtils.getContainerOfType(select, isProjection);
  const column = projection?.members.find((m) => isProperty(m) && m.name === select.field);
  return isProperty(column) ? resolveTypeRef(column.type) : undefined;
}

/** The parameter of a component that `Tag { amount: 5 }` fills. */
function propType(entry: BuilderEntry): Ty | undefined {
  const use = entry.$container;
  const model = AstUtils.getContainerOfType(entry, isModel);
  if (!isBuilderCall(use) || !model || isWalkerPrimitive(use.type)) return undefined;
  const params = resolveComponent(use.type, use, model)?.params;
  const param =
    typeof entry.name === "string"
      ? params?.find((p) => p.name === entry.name)
      : params?.[use.entries.indexOf(entry)];
  return param && resolveTypeRef(param.type);
}

function argumentType(arg: CallArg): Ty | undefined {
  const call = arg.$container;
  const builtin = isMemberSuffix(call) ? builtinArgumentType(call, arg) : undefined;
  if (builtin) return builtin;
  const made = factoryCallOf(isLValue(call) ? call : call.$container);
  if (made?.call.args.includes(arg)) {
    const input = factoryArgs(made.agg, made.call.args, made.call.member);
    const field =
      input.kind === "fields" ? input.fields.find((f) => f.value === arg.value) : undefined;
    const declared = chainProperties(made.agg).find((p) => p.name === field?.name);
    return declared && resolveTypeRef(declared.type);
  }
  const key = isMemberSuffix(call) ? keyType(call, arg) : undefined;
  if (key) return key;
  const fired = firedType(call);
  if (fired) return fired;
  const params = isLValue(call)
    ? statementParams(call)
    : isCallSuffix(call) || isMemberSuffix(call)
      ? suffixParams(call)
      : undefined;
  if (!params) return undefined;
  const args = "args" in call ? call.args : [];
  const { byParam } = bindCallArgs(
    params.map((p) => p.name),
    args,
  );
  const param = params[byParam.indexOf(args.indexOf(arg))];
  return param && resolveTypeRef(param.type);
}

/** What `done(5)` fires, for a component's parameter `done: action(money)`. */
function firedType(call: CallArg["$container"]): Ty | undefined {
  const at = isLValue(call) ? call : call.$container;
  const name = isLValue(at)
    ? at.tail.length === 0 && at.head
    : isCallSuffix(call) && isPostfixChain(at) && isNameRef(at.head) && at.head.name;
  if (!name) return undefined;
  const bound = envForNode(at).resolve(name)?.type;
  const action = bound?.kind === "optional" ? bound.inner : bound;
  return action?.kind === "action" ? action.arg : undefined;
}

/** The field that `Order.getBy(code: 5)` names. */
function keyType(call: MemberSuffix, arg: CallArg): Ty | undefined {
  const chain = call.$container;
  if (repositoryVerb(call.member)?.args !== "key" || !isPostfixChain(chain)) return undefined;
  const { head } = chain;
  if (!isNameRef(head)) return undefined;
  // The receiver is the aggregate's own name, or its repository's.
  const ctx = AstUtils.getContainerOfType(chain, isBoundedContext);
  const read = ctx?.members
    .filter(isAggregate)
    .find((a) => a.name === head.name || repositoryName(a.name) === head.name);
  const field = read && chainProperties(read).find((p) => p.name === arg.name);
  return field && resolveTypeRef(field.type);
}

/** The argument of a function the language brings: `price.max(5)` and `prices.contains(5)`
 *  take what the receiver holds, and `expect(price).toBe(5)` compares with `price`. */
function builtinArgumentType(call: MemberSuffix, arg: CallArg): Ty | undefined {
  const chain = call.$container;
  if (!isPostfixChain(chain)) return undefined;
  if (isExpectStmt(chain.$container)) {
    // A `test e2e` compares with what the server sent, which is no value of the model.
    if (!COMPARING_MATCHERS.has(call.member) || isTestE2E(chain.$container.$container))
      return undefined;
    const subject = present(typeOf(chain.head, envForNode(chain)));
    return call.member === "toContain" && subject.kind === "array" ? subject.element : subject;
  }
  const receiver = present(typeBefore(call));
  if (receiver.kind === "array") {
    const param = collectionOp(call.member)?.params[call.args.indexOf(arg)];
    return param?.kind === "element" ? receiver.element : undefined;
  }
  if (receiver.kind !== "primitive") return undefined;
  const declared = intrinsicFor(receiver.name, call.member)?.params[call.args.indexOf(arg)];
  return declared === undefined
    ? undefined
    : Ty.prim(declared.replace("?", "") as Parameters<typeof Ty.prim>[0]);
}

const present = (type: Ty): Ty => (type.kind === "optional" ? type.inner : type);

/** The type of the value `suffix` is applied to. */
function typeBefore(suffix: PostfixSuffix): Ty {
  const chain = suffix.$container as PostfixChain;
  const at = chain.suffixes.indexOf(suffix);
  return at === 0 ? typeOf(chain.head, envForNode(chain)) : suffixType(chain.suffixes[at - 1]!);
}

const calledParams = (member: AstNode | undefined): readonly Parameter[] | undefined =>
  isOperation(member) || isFunctionDecl(member) ? member.params : undefined;

/** The parameters of `Name.op(…)`: an operation of a domain service or a port, or the action
 *  of a page's store. */
function namedParams(at: AstNode, name: string, op: string): readonly Parameter[] | undefined {
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const service = (ctx ? contextMembers(ctx) : []).find(
    (m) => (isDomainService(m) || isPortDecl(m)) && m.name === name,
  );
  if (!isDomainService(service) && !isPortDecl(service)) {
    const model = AstUtils.getContainerOfType(at, isModel);
    return model && resolveStoreAction(name, op, at, model)?.params;
  }
  return service.operations.find((o) => o.name === op)?.params;
}

/** The parameters of the call `suffix` makes in its chain. */
function suffixParams(suffix: PostfixSuffix): readonly Parameter[] | undefined {
  const chain = suffix.$container;
  if (!isPostfixChain(chain)) return undefined;
  const at = chain.suffixes.indexOf(suffix);
  const { head } = chain;
  const env = envForNode(chain);
  const link = resolvePageLink(chain);
  if (link) return link.page.params;
  if (isCallSuffix(suffix)) {
    if (at !== 0 || !isNameRef(head)) return undefined;
    return freeParams(chain, head.name);
  }
  if (!isMemberSuffix(suffix)) return undefined;
  if (at === 0 && isNameRef(head) && !env.resolve(head.name)) {
    const params = namedParams(chain, head.name, suffix.member);
    if (params) return params;
  }
  return onReceiver(typeBefore(suffix), suffix.member);
}

/** `op(…)` or `row.op(…)` written as a statement. */
function statementParams(target: LValue): readonly Parameter[] | undefined {
  const env = envForNode(target);
  const member = target.tail.at(-1);
  if (member === undefined) return freeParams(target, target.head);
  const head = env.resolve(target.head);
  if (!head) return namedParams(target, target.head, member);
  let receiver = head.type;
  for (const segment of target.tail.slice(0, -1)) receiver = stepInto(receiver, segment);
  return onReceiver(receiver, member);
}

function onReceiver(receiver: Ty, member: string): readonly Parameter[] | undefined {
  return calledParams(
    stepIntoNode(receiver.kind === "optional" ? receiver.inner : receiver, member),
  );
}

/** What `name(…)` calls where it stands. */
function freeParams(at: AstNode, name: string): readonly Parameter[] | undefined {
  const env = envForNode(at);
  const bound = env.resolve(name)?.origin;
  if (isActionDecl(bound)) return bound.params;
  const own = AstUtils.getContainerOfType(at, isAggregate)?.members.find(
    (m) => isOperation(m) && m.name === name,
  );
  const sibling = AstUtils.getContainerOfType(at, isDomainService)?.operations.find(
    (o) => o.name === name,
  );
  return (
    calledParams(bound) ??
    sibling?.params ??
    freeCallFunction(name, env)?.params ??
    calledParams(own) ??
    freeCallPredicate(name, env) ??
    typingFor(at).index.find("function", name, at)?.params ??
    componentParams(at, name)
  );
}

function componentParams(at: AstNode, name: string): readonly Parameter[] | undefined {
  const model = AstUtils.getContainerOfType(at, isModel);
  return model && resolveComponent(name, at, model)?.params;
}
