// A page's `use <name> = <value>` handle: the value is a call on an api
// operation, `<Api>.<operation>(args)`, whose parts the page reads as
// `<name>.data`, `<name>.isLoading` and `<name>.error`.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isApi,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isUseProp,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkUseHandles(model: Model, accept: ValidationAcceptor): void {
  const contents = [...modelContents(model)];
  const apis = new Set(contents.filter(isApi).map((a) => a.name));
  for (const node of contents) {
    if (!isUseProp(node)) continue;
    const v = node.value;
    const first = isPostfixChain(v) ? v.suffixes[0] : undefined;
    const ok =
      isPostfixChain(v) &&
      isNameRef(v.head) &&
      apis.has(v.head.name) &&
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
