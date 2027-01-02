// A page's `use <name> = <value>` handle: the value is a call on an api
// operation, `<Api>.<operation>(args)`, whose parts the page reads as
// `<name>.data`, `<name>.isLoading` and `<name>.error`.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isUseProp,
  type Model,
} from "../generated/ast.js";
import { typingFor } from "../typing/shared.js";
import { modelContents } from "./model-contents.js";

/** Whether an `api` of that name stands in the project, in whichever file. */
const declaresApi = (name: string, from: AstNode): boolean =>
  typingFor(from).index.apis.some((a) => a.name === name);

export function checkUseHandles(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isUseProp(node)) continue;
    const v = node.value;
    const first = isPostfixChain(v) ? v.suffixes[0] : undefined;
    const ok =
      isPostfixChain(v) &&
      isNameRef(v.head) &&
      declaresApi(v.head.name, node) &&
      v.suffixes.length === 1 &&
      isMemberSuffix(first) &&
      first.call === true;
    if (ok) {
      // The page asks the api only where its body reads the handle.
      const reads = AstUtils.streamAllContents(node.$container).some(
        (n) => isNameRef(n) && n.name === node.name,
      );
      if (!reads)
        accept("warning", diagMessage("loom.unused-use", { name: node.name }), {
          node,
          property: "name",
          code: "loom.unused-use",
        });
      continue;
    }
    accept("error", diagMessage("loom.api-use-not-a-call", { name: node.name }), {
      node,
      property: "value",
      code: "loom.api-use-not-a-call",
    });
  }
}
