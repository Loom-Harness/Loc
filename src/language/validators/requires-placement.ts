// `loom.requires-in-body` — a gate lives in the declaration header.
//
// A `requires` gate says who may call a declaration, and it runs before the
// load, before `when` and before the body (docs/auth.md → "Gate order").  The
// header is the one place that reads in that order, so it is the one place a
// gate is written:
//
//   - in an `operation` / `create` / `destroy` body a `requires` statement is
//     an error wherever it sits: the entity carries no principal, and a gate
//     past the first statement would run inside it;
//   - in a `commandHandler` / `queryHandler` / workflow `create` body a
//     `requires` is legal only after a binding (`let`, `if let`, `for`, a
//     `match` arm): it gates on something the body loaded, so its position is
//     its execution point.  Before any binding it is the header's gate.
//
// The header form lowers to the same leading `requires` a body run did, one
// statement per clause, so moving a gate never changes generated code.  The
// quick fix (`src/language/lsp/code-actions.ts`) moves a leading run into the
// header as repeated `requires` clauses, in order.
//
// The handlers' header gates are typed here too; the aggregate members' are
// typed with their bodies (`statements.ts`).

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Expression,
  isCommandHandler,
  isCreate,
  isDestroy,
  isForStmt,
  isIfLetStmt,
  isLetStmt,
  isMatchStmt,
  isQueryHandler,
  isRequiresStmt,
  isWorkflowCreateDecl,
  type Model,
  type RequiresStmt,
  type Statement,
} from "../generated/ast.js";
import { isAnyOperation } from "../operation-decl.js";
import { envForNode, typeToString } from "../type-system.js";
import { notBool } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** The header keyword a declaration's diagnostic names it by. */
function declLabel(node: AstNode): string | undefined {
  if (isAnyOperation(node)) return `operation ${node.name}`;
  if (isCreate(node)) return node.name ? `create ${node.name}` : "create";
  if (isDestroy(node)) return node.name ? `destroy ${node.name}` : "destroy";
  if (isCommandHandler(node)) return `commandHandler ${node.name}`;
  if (isQueryHandler(node)) return `queryHandler ${node.name}`;
  if (isWorkflowCreateDecl(node)) return node.name ? `create ${node.name}` : "create";
  return undefined;
}

/** Every `requires` statement below `stmts`, at any depth. */
function* requiresDeep(stmts: readonly AstNode[]): Generator<RequiresStmt> {
  for (const s of stmts) {
    if (isRequiresStmt(s)) {
      yield s;
      continue;
    }
    for (const [k, v] of Object.entries(s)) {
      if (k.startsWith("$")) continue;
      const kids = Array.isArray(v) ? v : [v];
      const nodes = kids.filter(
        (c): c is AstNode => !!c && typeof c === "object" && typeof c.$type === "string",
      );
      if (nodes.length) yield* requiresDeep(nodes);
    }
  }
}

/** The `requires` statements of an entry body that no binding precedes: a
 *  top-level one before the first binding statement.  A `requires` nested in
 *  a block sits after that block's own head, so only a top-level run is a
 *  header gate in disguise. */
function unboundRequires(body: readonly Statement[]): RequiresStmt[] {
  const out: RequiresStmt[] = [];
  for (const s of body) {
    if (isLetStmt(s) || isIfLetStmt(s) || isForStmt(s) || isMatchStmt(s)) break;
    if (isRequiresStmt(s)) out.push(s);
  }
  return out;
}

export function checkRequiresPlacement(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const label = declLabel(node);
    if (!label) continue;
    const decl = node as AstNode & { gates: Expression[]; body: Statement[] };
    const body = decl.body ?? [];
    const misplaced =
      isAnyOperation(node) || isCreate(node) || isDestroy(node)
        ? [...requiresDeep(body)]
        : unboundRequires(body);
    for (const stmt of misplaced) {
      accept(
        "error",
        diagMessage("loom.requires-in-body", { decl: label, gate: stmt.expr.$cstNode?.text ?? "" }),
        { node: stmt, code: "loom.requires-in-body" },
      );
    }
    // The aggregate member and workflow-create headers are typed with their
    // bodies' environments elsewhere (`statements.ts`, `structural.ts`).
    if (isAnyOperation(node) || isCreate(node) || isDestroy(node) || isWorkflowCreateDecl(node))
      continue;
    decl.gates.forEach((gate, index) => {
      const bad = notBool(gate, envForNode(gate));
      if (bad) {
        accept(
          "error",
          diagMessage("loom.requires-not-bool", {
            actual: typeToString(bad.type),
            branch: bad.branch,
          }),
          {
            node,
            property: "gates",
            index,
            code: "loom.requires-not-bool",
          },
        );
      }
    });
  }
}
