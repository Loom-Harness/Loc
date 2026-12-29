// A `let`, or the variable of a `for` over a held list, binds a name once per
// body: it may not rebind an earlier one of its block or an enclosing one, nor a
// parameter of the enclosing callable.  Java and C# refuse a local that
// redeclares or shadows another local or parameter (`variable x is already
// defined`, CS0128 / CS0136) and TypeScript a second `const x` in one block
// (TS2451), so a rebinding emits code its own target rejects.  A `let` named like
// a MEMBER is fine: the member stays
// reachable through `this`.
//
// A loop of a workflow or handler may hide a name: lowering gives such a binding
// a name of its own (`src/ir/lower/body-names.ts`).
//
// The scope walk is lexical over the AST: from the binding, every earlier
// sibling statement of each enclosing statement list, up to and including the
// parameters of the first enclosing node that declares any.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type ForStmt,
  isApply,
  isForStmt,
  isLetStmt,
  isParameter,
  type LetStmt,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";
import { walksHeldList } from "./stmt-placement.js";

type Binding = LetStmt | ForStmt;

const nameOf = (b: Binding): string => (isLetStmt(b) ? b.name : b.var);

const isListLoop = (node: unknown): node is ForStmt => isForStmt(node) && walksHeldList(node);

export function checkLetRebindings(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isLetStmt(node) && !isListLoop(node)) continue;
    const prior = priorBinding(node);
    if (!prior) continue;
    accept(
      "error",
      diagMessage("loom.duplicate-let", {
        keyword: isLetStmt(node) ? "let" : "for",
        name: nameOf(node),
        what: isLetStmt(prior)
          ? "an earlier `let`"
          : isForStmt(prior)
            ? "the loop around it"
            : "a parameter",
      }),
      { node, property: isLetStmt(node) ? "name" : "var", code: "loom.duplicate-let" },
    );
  }
}

/** The earlier binding or parameter `stmt` would rebind, if any. */
function priorBinding(stmt: Binding): AstNode | undefined {
  const name = nameOf(stmt);
  for (let node: AstNode = stmt; node.$container; node = node.$container) {
    const owner = node.$container;
    if (isListLoop(owner) && owner.var === name) return owner;
    if (isApply(owner)) return owner.param === name ? owner : undefined;
    const list: unknown = node.$containerProperty
      ? Reflect.get(owner, node.$containerProperty)
      : undefined;
    if (Array.isArray(list) && node.$containerIndex !== undefined) {
      for (const sib of list.slice(0, node.$containerIndex))
        if (isLetStmt(sib) && sib.name === name) return sib;
    }
    const params: unknown = Reflect.get(owner, "params");
    if (Array.isArray(params) && params.some(isParameter)) {
      return params.find((p) => isParameter(p) && p.name === name);
    }
  }
  return undefined;
}
