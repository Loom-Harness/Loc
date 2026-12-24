import type { LValue, SendRhs, Statement } from "../generated/ast.js";
import {
  indentBlock,
  printCall,
  printExpr,
  printTypeAtomLite,
  registerStatementPrinter,
  withIndent,
  wrapBraced,
} from "./print-expr.js";
import { printTypeRef } from "./print-type.js";

// ---------------------------------------------------------------------------
// AST → `.ddd` source printer for statements (lambda block bodies;
// operation / workflow bodies route through the same printer when
// needed).  See `print-expr.ts` for the round-trip rationale.
//
// Every nested block routes through `indentBlock` (the shared `indent()` from
// print-expr.ts), NOT a first-line `"  " + …` prefix: prefixing only shifts a
// child's FIRST line, so a multi-line child (a nested `for`, an `if let`, a
// wrapped call) leaves its continuation lines and closing brace at the parent's
// depth.  A statement body is a block, so it indents as a block.
// ---------------------------------------------------------------------------

/** `<head> {\n  <stmts>\n}` — the canonical statement-block shape.  `{}` when
 *  the body is empty (the grammar accepts an empty block everywhere); an empty
 *  `head` yields the bare `{ … }` form a match arm needs. */
function stmtBlock(head: string, stmts: Statement[]): string {
  const prefix = head ? `${head} ` : "";
  if (stmts.length === 0) return `${prefix}{}`;
  const body = withIndent(() => stmts.map((s) => printStmt(s)).join("\n"));
  return `${prefix}{\n${indentBlock(body)}\n}`;
}

export function printStmt(node: Statement): string {
  switch (node.$type) {
    case "PreconditionStmt":
      return `precondition ${node.name ? `${node.name}: ` : ""}${printExpr(node.expr)}`;
    case "RequiresStmt":
      return `requires ${printExpr(node.expr)}`;
    case "LetStmt":
      return `let ${node.name}${node.type ? `: ${printTypeRef(node.type)}` : ""} = ${
        node.send ? printSendRhs(node.send) : printExpr(node.expr!)
      }`;
    case "EmitStmt": {
      const fields = withIndent(() => node.fields.map((f) => `${f.name}: ${printExpr(f.value)}`));
      return wrapBraced(`emit ${node.event.$refText} `, fields);
    }
    case "AssignOrCallStmt": {
      const target = printLValue(node.target);
      return node.op && node.value ? `${target} ${node.op} ${printExpr(node.value)}` : target;
    }
    case "ForStmt":
      return stmtBlock(`for ${node.var} in ${printExpr(node.iterable)}`, node.body);
    case "IfLetStmt": {
      const head = stmtBlock(`if let ${node.var} = ${printExpr(node.source)}`, node.thenBody);
      if ((node.elseBody ?? []).length === 0) return head;
      return stmtBlock(`${head} else`, node.elseBody);
    }
    case "IfStmt": {
      const head = stmtBlock(`if ${printExpr(node.cond)}`, node.thenBody);
      // `else if` prints as a chain, not as a nested block — the grammar's
      // `elseIf` field IS the next `IfStmt`, so printing it recursively
      // reproduces the source shape (`} else if c { … } else { … }`).
      if (node.elseIf) return `${head} else ${printStmt(node.elseIf)}`;
      if ((node.elseBody ?? []).length === 0) return head;
      return stmtBlock(`${head} else`, node.elseBody);
    }
    case "ReturnStmt":
      return `${node.fail ? "fail" : "return"} ${printExpr(node.value)}`;
    case "NotFoundStmt":
      return node.detail !== undefined ? `notFound ${JSON.stringify(node.detail)}` : "notFound";
    case "MatchStmt": {
      // Effect-form match statement (Stage 2).  Subject prints via the
      // expression printer (an `await <call>` subject renders `await …`).
      //
      // An arm body is a BLOCK of statements — `VariantStmtArm` in the grammar
      // is `'{' body+=Statement* '}'`, and the statement grammar has no `;`
      // separator, so a multi-statement arm must span lines.  Only a
      // single-statement arm keeps the compact `{ stmt }` form.
      const armText = (stmts: Statement[]): string => {
        if (stmts.length === 1) {
          const only = printStmt(stmts[0]!);
          // A single-line statement keeps the compact form; one that already
          // spans lines (a nested loop / match) would otherwise strand the
          // arm's closing brace beside the inner one.
          if (!only.includes("\n")) return `{ ${only} }`;
        }
        return stmtBlock("", stmts);
      };
      const parts = withIndent(() => {
        const rows = node.varArms.map(
          (a) =>
            `${printTypeAtomLite(a.varType)}${a.binding ? ` ${a.binding}` : ""} => ${armText(a.body)}`,
        );
        if (node.elseBody.length > 0) rows.push(`else => ${armText(node.elseBody)}`);
        return rows;
      });
      return `match ${printExpr(node.subject)} {\n${indentBlock(parts.join("\n"))}\n}`;
    }
    case "SendStmt":
      return printSendRhs(node.rhs);
    case "StepStmt": {
      const head = stmtBlock(`step ${node.name}`, node.body);
      if (node.final) return `${head} final`;
      if (node.hasUndo) return stmtBlock(`${head} undo`, node.undo);
      return head;
    }
    case "AsTenantStmt":
      return stmtBlock(`as tenant ${printExpr(node.row)}`, node.body);
    case "WithStmt":
      return stmtBlock(`with ${node.provider} = ${printExpr(node.value)}`, node.body);
    default: {
      const exhaustive: never = node;
      throw new Error(`printStmt: unhandled node ${(exhaustive as { $type: string }).$type}`);
    }
  }
}

/** `send <Record> { field: value, … }` — the shared right-hand side. */
function printSendRhs(rhs: SendRhs): string {
  const record = rhs.target.context
    ? `${rhs.target.context.$refText}.${rhs.target.record}`
    : rhs.target.record;
  const fields = withIndent(() => rhs.fields.map((f) => `${f.name}: ${printExpr(f.value)}`));
  const ignoring = rhs.bypassAll
    ? " ignoring *"
    : rhs.bypass.length > 0
      ? ` ignoring ${rhs.bypass.join(", ")}`
      : "";
  return wrapBraced(`send ${record} `, fields) + ignoring;
}

function printLValue(lv: LValue): string {
  // An explicit `this.` prefix is part of the source the user wrote and part of
  // what the path MEANS (it is what un-shadows a same-named parameter), so
  // `unfold` must eject it verbatim rather than normalising it away.
  const path = [
    ...(lv.thisRef ? ["this"] : []),
    (lv as { $sourceName?: string }).$sourceName ?? lv.head,
    ...lv.tail,
  ].join(".");
  return lv.call ? printCall(path, lv.args) : path;
}

// Break the expr↔stmt cycle: print-expr calls back here for lambda blocks.
registerStatementPrinter((stmt) => printStmt(stmt as Statement));
