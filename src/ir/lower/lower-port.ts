// Port lowering — `.ddd` AST → PortIR (target-language.md §10).
//
// A `port` declares the operations of an outside system a context reaches
// through a hand-written adapter.  An operation has a signature and no body:
// its parameters and its return type lower through the ordinary type path.
//
// This is a leaf module: it never imports `lower.ts`.
import type { PortDecl, PortOperation } from "../../language/generated/ast.js";
import type { PortIR, PortOperationIR } from "../types/loom-ir.js";
import { lowerCallableParams } from "./callable-params.js";
import { type Env, lowerType } from "./lower-types.js";

export function lowerPort(decl: PortDecl, env: Env): PortIR {
  return { name: decl.name, operations: decl.operations.map((op) => lowerPortOperation(op, env)) };
}

function lowerPortOperation(op: PortOperation, env: Env): PortOperationIR {
  // A port operation declares no parameter default: it has no body to run one.
  const { params } = lowerCallableParams(
    op.params,
    { ...env, locals: new Map() },
    {
      defaults: false,
    },
  );
  const returnType = op.returnType ? lowerType(op.returnType, env) : undefined;
  return {
    name: op.name,
    // Any word but `effect` lowers as a read; `loom.port-op-kind` refuses it.
    kind: op.kind === "effect" ? "effect" : "read",
    params,
    ...(returnType ? { returnType } : {}),
  };
}
