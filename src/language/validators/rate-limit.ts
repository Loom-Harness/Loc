// `rateLimited(n, per: <duration>, by: <key>)` in a callable's header.
//
//   loom.rate-limit-placement   it counts requests, so it stands only on a
//                               declaration a caller reaches: a
//                               `commandHandler`, a `queryHandler` or a command
//                               `create` of a workflow (`CALLABLE_SITES`).
//   loom.rate-limit-invalid     one clause per declaration, with a positive
//                               count, a `per:` window and a `by:` key that is
//                               one value and never absent.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { callableSiteOf } from "../callable-sites.js";
import { isRateLimit, isWorkflowCreateDecl, type Model, type RateLimit } from "../generated/ast.js";
import { readRateLimit } from "../rate-limit.js";
import { envForNode, type Ty, typeOf, typeToString } from "../type-system.js";
import { modelContents } from "./model-contents.js";

export function checkRateLimits(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isRateLimit(node)) continue;
    const owner = node.$container;
    const site = callableSiteOf(owner.$type);
    if (!site?.clauses.includes("rateLimited")) {
      accept(
        "error",
        diagMessage("loom.rate-limit-placement#site", { label: site?.label ?? "this" }),
        { node, code: "loom.rate-limit-placement" },
      );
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
    else checkArgs(node, accept);
  }
}

function invalid(node: AstNode, why: string, accept: ValidationAcceptor): void {
  accept("error", diagMessage("loom.rate-limit-invalid", { why }), {
    node,
    code: "loom.rate-limit-invalid",
  });
}

function checkArgs(limit: RateLimit, accept: ValidationAcceptor): void {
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
