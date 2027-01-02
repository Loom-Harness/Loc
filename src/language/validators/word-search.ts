// `matches(q, title, note)` — the word-search predicate (`src/util/word-search.ts`).
//
//   loom.word-search-position — it stands in the condition of a criterion, a
//                               retrieval or a projection, and nowhere else
//   loom.word-search-args     — the text asked first, then one field or more, by
//                               position, each a string
//
// A user declaration named `matches` shadows it.  That each field is a column, and
// one every reader may see, is phase ⑦'s (`src/ir/validate/checks/word-search-checks.ts`).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { MATCHES_FN } from "../../util/word-search.js";
import type { Model } from "../generated/ast.js";
import {
  isCallSuffix,
  isCriterion,
  isNameRef,
  isPostfixChain,
  isProjection,
  isRetrieval,
} from "../generated/ast.js";
import { envForNode, isAssignable, isFreeBuiltinCall, T, typeToString } from "../type-system.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** Whether `node` stands in a condition the database decides. */
function inQueryCondition(node: AstNode): boolean {
  const owner = AstUtils.getContainerOfType(
    node,
    (n): n is AstNode => isCriterion(n) || isRetrieval(n) || isProjection(n),
  );
  const condition = isCriterion(owner)
    ? owner.body
    : isRetrieval(owner)
      ? owner.where
      : isProjection(owner)
        ? owner.filter
        : undefined;
  for (let n: AstNode | undefined = node; n && n !== owner; n = n.$container)
    if (n === condition) return true;
  return false;
}

export function checkWordSearch(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node) || !isNameRef(node.head) || node.head.name !== MATCHES_FN) continue;
    const call = node.suffixes[0];
    if (!call || !isCallSuffix(call)) continue;
    const env = envForNode(node);
    if (!isFreeBuiltinCall(MATCHES_FN, env)) continue;
    if (!inQueryCondition(node)) {
      accept("error", diagMessage("loom.word-search-position", {}), {
        node,
        code: "loom.word-search-position",
      });
      continue;
    }
    if (call.args.length < 2 || call.args.some((a) => a.name)) {
      accept("error", diagMessage("loom.word-search-args", {}), {
        node,
        code: "loom.word-search-args",
      });
      continue;
    }
    const text = T.opt(T.prim("string"));
    for (const arg of call.args) {
      const bad = misfit(arg.value, env, (t) => isAssignable(t, text));
      if (!bad) continue;
      accept(
        "error",
        diagMessage("loom.word-search-args#type", { actual: typeToString(bad.type) }),
        { node: arg, property: "value", code: "loom.word-search-args" },
      );
    }
  }
}
