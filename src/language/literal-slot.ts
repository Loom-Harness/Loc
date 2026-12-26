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
import { contextMembers } from "./builtin-libraries.js";
import { bindCallArgs } from "./call-args.js";
import { chainProperties, factoryArgs, factoryCallOf } from "./factory-call.js";
import {
  type CallArg,
  type Expression,
  isActionDecl,
  isAggregate,
  isBoundedContext,
  isCallArg,
  isCallSuffix,
  isDomainService,
  isFunctionDecl,
  isLValue,
  isMatchArm,
  isMatchExpr,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPortDecl,
  isPostfixChain,
  isReturnStmt,
  isTypeRef,
  isUnaryExpr,
  isVariantArm,
  type LValue,
  type Parameter,
  type PostfixSuffix,
} from "./generated/ast.js";
import {
  envForNode,
  freeCallFunction,
  freeCallPredicate,
  resolveTypeRef,
  stepInto,
  stepIntoNode,
  suffixType,
  type Ty,
  typeOf,
} from "./type-system.js";
import { typingFor } from "./typing/shared.js";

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

function argumentType(arg: CallArg): Ty | undefined {
  const call = arg.$container;
  const made = factoryCallOf(isLValue(call) ? call : call.$container);
  if (made?.call.args.includes(arg)) {
    const input = factoryArgs(made.agg, made.call.args, made.call.member);
    const field =
      input.kind === "fields" ? input.fields.find((f) => f.value === arg.value) : undefined;
    const declared = chainProperties(made.agg).find((p) => p.name === field?.name);
    return declared && resolveTypeRef(declared.type);
  }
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

const calledParams = (member: AstNode | undefined): readonly Parameter[] | undefined =>
  isOperation(member) || isFunctionDecl(member) ? member.params : undefined;

/** An operation of a domain service or a port, called as `Name.op(…)`. */
function serviceParams(at: AstNode, name: string, op: string): readonly Parameter[] | undefined {
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const service = (ctx ? contextMembers(ctx) : []).find(
    (m) => (isDomainService(m) || isPortDecl(m)) && m.name === name,
  );
  if (!isDomainService(service) && !isPortDecl(service)) return undefined;
  return service.operations.find((o) => o.name === op)?.params;
}

/** The parameters of the call `suffix` makes in its chain. */
function suffixParams(suffix: PostfixSuffix): readonly Parameter[] | undefined {
  const chain = suffix.$container;
  if (!isPostfixChain(chain)) return undefined;
  const at = chain.suffixes.indexOf(suffix);
  const { head } = chain;
  const env = envForNode(chain);
  if (isCallSuffix(suffix)) {
    if (at !== 0 || !isNameRef(head)) return undefined;
    return freeParams(chain, head.name);
  }
  if (!isMemberSuffix(suffix)) return undefined;
  if (at === 0 && isNameRef(head) && !env.resolve(head.name)) {
    const params = serviceParams(chain, head.name, suffix.member);
    if (params) return params;
  }
  return onReceiver(
    at === 0 ? typeOf(head, env) : suffixType(chain.suffixes[at - 1]!),
    suffix.member,
  );
}

/** `op(…)` or `row.op(…)` written as a statement. */
function statementParams(target: LValue): readonly Parameter[] | undefined {
  const env = envForNode(target);
  const member = target.tail.at(-1);
  if (member === undefined) return freeParams(target, target.head);
  const head = env.resolve(target.head);
  if (!head) return serviceParams(target, target.head, member);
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
    typingFor(at).index.find("function", name, at)?.params
  );
}
