// Operations declared on an entity part: who calls one, and what its body may do.
//
//   loom.part-operation-call        only a body of the aggregate that may change the part
//                                   calls it, on a reference to the part.  It sees its own
//                                   members, so it calls none of the aggregate's.
//   loom.part-operation-emit        it raises no event: it has no name for its aggregate.
//   loom.part-operation-event-sourced
//                                   an event-sourced aggregate changes in `apply`, which
//                                   calls nothing.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isEventSourcedAst } from "../event-stream-ast.js";
import {
  type Aggregate,
  isAggregate,
  isAssignOrCallStmt,
  isCallSuffix,
  isCreate,
  isEmitStmt,
  isMemberSuffix,
  isNameRef,
  isPartOperation,
  isPostfixChain,
  type LValue,
  type Model,
  type PartOperation,
  type PostfixChain,
} from "../generated/ast.js";
import { declaredOutside, isAnyOperation, partOperation } from "../operation-decl.js";
import { namesPart } from "../part-reference.js";
import { envForNode } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import type { Ty } from "../typing/ty.js";
import { modelContents } from "./model-contents.js";
import { checkPartPresent } from "./value-sites.js";

export function checkPartOperations(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isPartOperation(node)) checkDeclaration(node, accept);
    else if (isAssignOrCallStmt(node) && !node.op && node.target.call)
      checkStatement(node.target, accept);
    else if (isPostfixChain(node)) checkChain(node, accept);
  }
}

const aggregateOf = (node: AstNode): Aggregate | undefined =>
  AstUtils.getContainerOfType(node, isAggregate);

function checkDeclaration(op: PartOperation, accept: ValidationAcceptor): void {
  const agg = aggregateOf(op);
  if (!agg) return;
  if (isEventSourcedAst(agg))
    accept("error", diagMessage("loom.part-operation-event-sourced", { agg: agg.name }), {
      node: op,
      property: "name",
      code: "loom.part-operation-event-sourced",
    });
  for (const n of AstUtils.streamAllContents(op)) {
    if (!isEmitStmt(n)) continue;
    accept("error", diagMessage("loom.part-operation-emit", { agg: agg.name, name: op.name }), {
      node: n,
      code: "loom.part-operation-emit",
    });
  }
}

/** The operation `name` of the part `t` is. */
function called(t: Ty | undefined, name: string): PartOperation | undefined {
  const held = t?.kind === "optional" ? t.inner : t;
  return held?.kind === "record" && held.shape.of === "part"
    ? partOperation(held.shape.ref, name)
    : undefined;
}

function checkStatement(lv: LValue, accept: ValidationAcceptor): void {
  if (lv.tail.length === 0) {
    if (!lv.thisRef) checkBare(lv, lv.head, accept);
    return;
  }
  const steps = typingFor(lv).lvalueStepsAt(lv) ?? [];
  const op = called(steps[lv.tail.length], lv.tail.at(-1)!);
  if (!op) return;
  const head = lv.thisRef ? undefined : lv.head;
  if (!checkCall(op, lv, namesPart(lv, head), accept)) return;
  checkPartPresent(lv, steps, accept);
}

function checkChain(chain: PostfixChain, accept: ValidationAcceptor): void {
  const typing = typingFor(chain);
  chain.suffixes.forEach((s, at) => {
    if (at === 0 && isCallSuffix(s) && isNameRef(chain.head)) {
      checkBare(chain, chain.head.name, accept);
      return;
    }
    if (!isMemberSuffix(s) || !s.call) return;
    const holder = typing.synthAt(at === 0 ? chain.head : chain.suffixes[at - 1]!);
    const op = called(holder, s.member);
    if (!op) return;
    const path = chain.suffixes.slice(0, at);
    const direct = path.every((x) => isMemberSuffix(x) && !x.call);
    const { head } = chain;
    const named =
      direct &&
      (isNameRef(head)
        ? namesPart(chain, head.name)
        : head.$type === "ThisRef" && namesPart(chain, undefined));
    checkCall(op, s, named, accept);
  });
}

/** Refuses a call of `op` at `site` from a body that may not change the part, and one on a
 *  part it only read.  Returns whether the call stands. */
function checkCall(
  op: PartOperation,
  site: AstNode,
  named: boolean,
  accept: ValidationAcceptor,
): boolean {
  const agg = aggregateOf(op);
  const { name } = op;
  const part = op.$container.name;
  const refuse = (message: string): false => {
    accept("error", message, { node: site, code: "loom.part-operation-call" });
    return false;
  };
  const body = AstUtils.getContainerOfType(
    site,
    (n): n is AstNode => isAnyOperation(n) || isCreate(n),
  );
  if (!body || aggregateOf(site) !== agg)
    return refuse(diagMessage("loom.part-operation-call#outside", { name, part, agg: agg?.name }));
  return (
    named ||
    refuse(diagMessage("loom.part-operation-call#receiver", { name, part, agg: agg?.name }))
  );
}

/** `name(…)` in the body of a part's operation, where only the aggregate declares it. */
function checkBare(site: AstNode, name: string, accept: ValidationAcceptor): void {
  const op = AstUtils.getContainerOfType(site, isPartOperation);
  const agg = op && aggregateOf(op);
  if (!op || !agg || envForNode(site).resolve(name)) return;
  const owner = declaredOutside(op.$container, name);
  if (owner === undefined) return;
  accept(
    "error",
    diagMessage("loom.part-operation-call#own-members", {
      name,
      owner,
      part: op.$container.name,
      agg: agg.name,
    }),
    { node: site, code: "loom.part-operation-call" },
  );
}
