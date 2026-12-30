// `rateLimited(n, per: <duration>, by: <key>)` in a callable's header.
//
//   loom.rate-limit-placement   it counts requests, so it stands only on a
//                               declaration a caller reaches: a
//                               `commandHandler`, a `queryHandler`, a command
//                               `create` of a workflow, a public operation of an
//                               aggregate (`CALLABLE_SITES`), or the aggregate
//                               for all of them.
//   loom.rate-limit-invalid     one clause per declaration, with a positive
//                               count, a `per:` window and a `by:` key that is
//                               one value and never absent.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { callableSiteOf } from "../callable-sites.js";
import {
  type Expression,
  isAggregate,
  isNameRef,
  isOperation,
  isPartOperation,
  isRateLimit,
  isThisRef,
  isWorkflowCreateDecl,
  type Model,
  type RateLimit,
} from "../generated/ast.js";
import { readRateLimit } from "../rate-limit.js";
import { isServedOperation } from "../served-operation.js";
import { envForNode, type Ty, typeOf, typeToString } from "../type-system.js";
import { modelContents } from "./model-contents.js";

export function checkRateLimits(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isRateLimit(node)) continue;
    const owner = node.$container;
    // Refused with the other header clauses it takes none of (`callable-sites.ts`).
    if (isPartOperation(owner)) continue;
    const onRow = isAggregate(owner) || isOperation(owner);
    const label = refusedSite(owner);
    if (label !== undefined) {
      accept("error", diagMessage("loom.rate-limit-placement#site", { label }), {
        node,
        code: "loom.rate-limit-placement",
      });
      continue;
    }
    if (isWorkflowCreateDecl(owner) && owner.correlation) {
      accept("error", diagMessage("loom.rate-limit-placement#event", {}), {
        node,
        code: "loom.rate-limit-placement",
      });
      continue;
    }
    if (node.$containerIndex) invalid(node, "one clause per declaration", accept);
    else checkArgs(node, onRow, accept);
  }
}

/** How a diagnostic names an owner that takes no clause; undefined for one that
 *  does. */
function refusedSite(owner: RateLimit["$container"]): string | undefined {
  if (isAggregate(owner)) return undefined;
  if (isOperation(owner) && !isServedOperation(owner))
    return `${owner.private ? "a private" : "an internal"} operation`;
  const site = callableSiteOf(owner.$type);
  return site?.clauses.includes("rateLimited") ? undefined : (site?.label ?? "this declaration");
}

/** Whether every name the key reads is the caller. */
function readsCallerOnly(key: Expression): boolean {
  return [key, ...AstUtils.streamAllContents(key)].every(
    (n) => !(isThisRef(n) || (isNameRef(n) && n.name !== "currentUser")),
  );
}

function invalid(node: AstNode, why: string, accept: ValidationAcceptor): void {
  accept("error", diagMessage("loom.rate-limit-invalid", { why }), {
    node,
    code: "loom.rate-limit-invalid",
  });
}

function checkArgs(limit: RateLimit, onRow: boolean, accept: ValidationAcceptor): void {
  const args = readRateLimit(limit);
  if (args.max === undefined)
    invalid(limit, "the first argument is a positive whole number of calls", accept);
  if (args.windowMs === undefined)
    invalid(limit, "`per:` is a window of `days(n)`, `hours(n)` or `minutes(n)`", accept);
  if (args.key === undefined)
    invalid(limit, "`by:` names whose quota it is, e.g. `by: currentUser.id`", accept);
  if (args.extra.length > 0)
    invalid(args.extra[0]!, "it takes a count, `per:` and `by:`, each once", accept);
  if (args.key === undefined) return;
  if (onRow && !readsCallerOnly(args.key)) {
    invalid(
      args.key,
      "on an operation or an aggregate `by:` reads only `currentUser`, because the call is counted before the row is loaded; to count by a field of the request, put the clause on the handler",
      accept,
    );
    return;
  }
  const type = typeOf(args.key, envForNode(args.key));
  if (type.kind === "optional")
    invalid(
      args.key,
      `\`by:\` may be absent (it is \`${typeToString(type)}\`), and every caller without it would share one quota; give it a fallback (\`x ?? y\`)`,
      accept,
    );
  else if (!isOneValue(type))
    invalid(
      args.key,
      `\`by:\` is one value (text, a number, an id or an enum), not \`${typeToString(type)}\``,
      accept,
    );
}

/** A type the counter can key on; an untyped expression is another rule's error. */
function isOneValue(type: Ty): boolean {
  return ["primitive", "id", "enum", "any", "unknown", "never"].includes(type.kind);
}
