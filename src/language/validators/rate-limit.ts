// `rateLimited(n, per: <duration>, by: <key>)`.
//
//   loom.rate-limit-placement   only a `&&` conjunct of the header gate of a
//                               `commandHandler`, `queryHandler` or command
//                               `create` — nothing else counts a request.
//   loom.rate-limit-invalid     a positive call count, a `per:` window of
//                               `days(n)` / `hours(n)` / `minutes(n)`, and a
//                               `by:` key; one per declaration.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { durationUnitOf } from "../../util/temporal.js";
import {
  type Expression,
  isCallSuffix,
  isCommandHandler,
  isIntLit,
  isNameRef,
  isPostfixChain,
  isQueryHandler,
  isWorkflowCreateDecl,
  type Model,
} from "../generated/ast.js";
import { isRateLimitCall, type RateLimitCall, splitRateGate } from "../rate-limit.js";
import { modelContents } from "./model-contents.js";

/** The gates of a declaration that counts requests, else undefined. */
function countedGates(node: AstNode): readonly Expression[] | undefined {
  if ((isCommandHandler(node) || isQueryHandler(node)) && !node.extern) return node.gates;
  if (isWorkflowCreateDecl(node) && !node.correlation) return node.gates;
  return undefined;
}

export function checkRateLimits(model: Model, accept: ValidationAcceptor): void {
  const placed = new Set<RateLimitCall>();
  for (const node of modelContents(model)) {
    const gates = countedGates(node);
    if (!gates) continue;
    const limits = gates.flatMap((g) => splitRateGate(g).limits);
    for (const call of limits) placed.add(call);
    for (const call of limits.slice(1)) invalid(call, "one `rateLimited` per declaration", accept);
    if (limits[0]) checkArgs(limits[0], accept);
  }
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node) || !isRateLimitCall(node) || placed.has(node)) continue;
    accept("error", diagMessage("loom.rate-limit-placement", {}), {
      node,
      code: "loom.rate-limit-placement",
    });
  }
}

function invalid(call: AstNode, why: string, accept: ValidationAcceptor): void {
  accept("error", diagMessage("loom.rate-limit-invalid", { why }), {
    node: call,
    code: "loom.rate-limit-invalid",
  });
}

const positiveInt = (e: Expression | undefined): boolean =>
  e !== undefined && isIntLit(e) && Number(e.value) > 0;

function isWindow(e: Expression): boolean {
  if (!isPostfixChain(e) || !isNameRef(e.head) || e.suffixes.length !== 1) return false;
  const [call] = e.suffixes;
  return (
    durationUnitOf(e.head.name) !== undefined &&
    isCallSuffix(call!) &&
    call.args.length === 1 &&
    positiveInt(call.args[0]!.value)
  );
}

function checkArgs(call: RateLimitCall, accept: ValidationAcceptor): void {
  const [suffix] = call.suffixes;
  if (!suffix || !isCallSuffix(suffix)) return;
  const [first, ...named] = suffix.args;
  if (!first || first.name || !positiveInt(first.value))
    invalid(call, "the first argument is a positive call count, e.g. `rateLimited(5, …)`", accept);
  const per = named.find((a) => a.name === "per");
  if (!per || !isWindow(per.value))
    invalid(call, "`per:` is a window of `days(n)`, `hours(n)` or `minutes(n)`", accept);
  if (!named.some((a) => a.name === "by"))
    invalid(call, "`by:` names whose quota it is, e.g. `by: currentUser.id`", accept);
  if (named.some((a) => a.name !== "per" && a.name !== "by"))
    invalid(call, "it takes a count, `per:` and `by:`", accept);
}
