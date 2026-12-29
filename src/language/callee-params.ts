// The declared parameters a call written in a `.ddd` passes its arguments to.
//
// One resolver answers "what does this call call?" for every form of a call: `op(…)`,
// `row.op(…)`, `Service.op(…)`, `Port.op(…)`, `Store.action(…)`, `Criterion(…)`,
// `Retrieval(…)`, `Projection(…)`, as a value or as a statement.  The lowering reads its
// arguments through `boundArgs`, so a named argument reaches the parameter it names whatever
// the callee is and wherever the call stands; no place that lowers a call pairs the
// arguments with the parameters itself (`test/system/call-arg-binding-census.test.ts`).
//
// A resource verb (`files.put(key, body)`) has its parameters in the verb vocabulary and binds
// the same way.  An api call and an aggregate factory carry their argument names on to a
// request and a record that are keyed by name.  What is left (`Order.get(id)`, `navigate(to)`,
// a matcher) takes its arguments by position, and the validators refuse a name there
// (`loom.call-arg-unknown`).

import { type AstNode, AstUtils } from "langium";
import { findVerb, type ResourceVerbDef } from "../util/resource-verbs.js";
import { contextMembers } from "./builtin-libraries.js";
import { callArgOrder } from "./call-args.js";
import {
  type CallSuffix,
  type Expression,
  type FunctionDecl,
  isActionDecl,
  isAggregate,
  isApi,
  isBoundedContext,
  isCallSuffix,
  isDomainService,
  isFunctionDecl,
  isLValue,
  isMemberSuffix,
  isModel,
  isNameRef,
  isOperation,
  isPortDecl,
  isPostfixChain,
  isProjection,
  isRetrieval,
  isUi,
  isUiFunction,
  isWorkflow,
  type LValue,
  type MemberSuffix,
  type Parameter,
  type PostfixChain,
  type PostfixSuffix,
  type Resource,
  type UiFunction,
} from "./generated/ast.js";
import { isAnyOperation } from "./operation-decl.js";
import { resolvePageLink } from "./page-link.js";
import {
  envForNode,
  freeCallFunction,
  freeCallPredicate,
  stepInto,
  stepIntoNode,
  suffixType,
  typeOf,
} from "./type-system.js";
import { typingFor } from "./typing/shared.js";
import type { Ty } from "./typing/ty.js";
import { resolveComponent, resolveStoreAction } from "./ui-callees.js";

/** The type of the value `suffix` is applied to. */
export function typeBefore(suffix: PostfixSuffix): Ty {
  const chain = suffix.$container as PostfixChain;
  const at = chain.suffixes.indexOf(suffix);
  return at === 0 ? typeOf(chain.head, envForNode(chain)) : suffixType(chain.suffixes[at - 1]!);
}

const calledParams = (member: AstNode | undefined): readonly Parameter[] | undefined =>
  isAnyOperation(member) || isFunctionDecl(member) ? member.params : undefined;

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

/** `op(…)` or `row.op(…)` written as a statement.  The head is a local, else a member of
 *  the row the body runs on, else a declaration; `this.` skips the locals. */
function statementParams(target: LValue): readonly Parameter[] | undefined {
  const member = target.tail.at(-1);
  const steps = typingFor(target).lvalueStepsAt(target) ?? [];
  if (target.thisRef)
    return steps[0] && onReceiver(steps.at(target.tail.length)!, member ?? target.head);
  if (member === undefined) return freeParams(target, target.head);
  const local = envForNode(target).resolve(target.head);
  if (!local) {
    const params = namedParams(target, target.head, member);
    if (params) return params;
  }
  let receiver = local?.type ?? steps[1];
  if (!receiver) return undefined;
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
    calledParams(workflowFunction(at, name)) ??
    freeCallPredicate(name, env) ??
    typingFor(at).index.find("function", name, at)?.params ??
    queryParams(at, name) ??
    uiFunctionParams(at, name) ??
    componentParams(at, name)
  );
}

/** The parameters of a ui's `function … extern from "…"`. */
function uiFunctionParams(at: AstNode, name: string): readonly Parameter[] | undefined {
  return AstUtils.getContainerOfType(at, isUi)?.members.find(
    (m): m is UiFunction => isUiFunction(m) && m.name === name,
  )?.params;
}

function componentParams(at: AstNode, name: string): readonly Parameter[] | undefined {
  const model = AstUtils.getContainerOfType(at, isModel);
  return model && resolveComponent(name, at, model)?.params;
}

/** The parameters of a `retrieval` (`Order.all(ByAge(5))`) or a parameterised `projection`
 *  (`Totals(5).all()`) of the context. */
function queryParams(at: AstNode, name: string): readonly Parameter[] | undefined {
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const query = ctx?.members.find((m) => (isRetrieval(m) || isProjection(m)) && m.name === name);
  return isRetrieval(query) || isProjection(query) ? query.params : undefined;
}

/** The pure helper `name` of the workflow the call stands in. */
export function workflowFunction(at: AstNode, name: string): FunctionDecl | undefined {
  return AstUtils.getContainerOfType(at, isWorkflow)?.members.find(
    (m): m is FunctionDecl => isFunctionDecl(m) && m.name === name,
  );
}

/** The resource `name` serving the context `at` stands in. */
export function resourceNamed(at: AstNode, name: string): Resource | undefined {
  return typingFor(at)
    .index.resourcesFor(AstUtils.getContainerOfType(at, isBoundedContext))
    .find((r) => r.name === name);
}

/** The verb `files.put(…)` runs on a resource of the context. */
function resourceVerb(call: WrittenCall): ResourceVerbDef | undefined {
  const chain = call.$container;
  const at: { from: LValue | PostfixChain; head: string; verb: string } | undefined = isLValue(call)
    ? call.tail.length === 1 && !call.thisRef
      ? { from: call, head: call.head, verb: call.tail[0]! }
      : undefined
    : isMemberSuffix(call) &&
        isPostfixChain(chain) &&
        chain.suffixes[0] === call &&
        isNameRef(chain.head)
      ? { from: chain, head: chain.head.name, verb: call.member }
      : undefined;
  if (!at || envForNode(at.from).resolve(at.head)) return undefined;
  const resource = resourceNamed(at.from, at.head);
  // A handle bound to an api of the system has that api's operations, and no verb.
  if (!resource || isApi(resource.use?.ref)) return undefined;
  return findVerb(resource.kind as Parameters<typeof findVerb>[0], at.verb);
}

/** A node that is a call with arguments. */
export type WrittenCall = LValue | CallSuffix | MemberSuffix;

export const isWrittenCall = (node: AstNode): node is WrittenCall =>
  isLValue(node) || isCallSuffix(node) || isMemberSuffix(node);

/** The declared parameters of what `call` calls; `undefined` when it has none declared. */
export function calleeParams(call: WrittenCall): readonly Parameter[] | undefined {
  return isLValue(call) ? statementParams(call) : suffixParams(call);
}

/** One argument of a call: its value and the parameter it is bound to, by name. */
export interface BoundArg {
  readonly name?: string;
  readonly value: Expression;
}

/** The arguments of `call` in the order of the callee's parameters: `two(b: 1, a: x)` over
 *  `two(a, b)` answers `x, 1`, named `a, b`.  A call without names, one whose callee declares
 *  no parameters, and one the validator refuses (an unknown or doubled name, a wrong count)
 *  answer as written. */
export function boundArgs(call: WrittenCall): readonly BoundArg[] {
  if (!call.args.some((a) => a.name)) return call.args;
  const names = (calleeParams(call) ?? resourceVerb(call)?.params)?.map((p) => p.name);
  const order = names && callArgOrder(names, call.args);
  if (!order) return call.args;
  return order.map((at, i) => ({ name: names[i]!, value: call.args[at]!.value }));
}
