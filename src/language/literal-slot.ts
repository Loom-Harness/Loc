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
import { bindCallArgs } from "./call-args.js";
import { calleeParams, isWrittenCall, typeBefore } from "./callee-params.js";
import { chainProperties, factoryArgs, factoryCallOf } from "./factory-call.js";
import {
  type BuilderEntry,
  type CallArg,
  type Expression,
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallArg,
  isCallSuffix,
  isExpectStmt,
  isFunctionDecl,
  isLValue,
  isMatchArm,
  isMatchExpr,
  isMemberSuffix,
  isModel,
  isNameRef,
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
  type MemberSuffix,
  type ProjectionSelect,
} from "./generated/ast.js";
import { envForNode, resolveTypeRef, typeOf } from "./type-system.js";
import { typingFor } from "./typing/shared.js";
import { Ty } from "./typing/ty.js";
import { resolveComponent } from "./ui-callees.js";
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
  const params = isWrittenCall(call) ? calleeParams(call) : undefined;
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
