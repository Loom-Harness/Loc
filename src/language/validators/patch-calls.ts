// `patch(…)`: the statement that makes `operation update` a partial update, the
// calls that only such an operation takes, and a row's own `patch(cmd)`.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type {
  Aggregate,
  AssignOrCallStmt,
  CallArg,
  Create,
  Destroy,
  EntityPart,
  Expression,
  LValue,
  Parameter,
} from "../generated/ast.js";
import {
  isAggregate,
  isCommandHandler,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPostfixChain,
} from "../generated/ast.js";
import type { AnyOperation } from "../operation-decl.js";
import { isPatchStmt } from "../patch-stmt.js";
import { isServedOperation } from "../served-operation.js";
import {
  aggregateChainProperty,
  type Env,
  isAssignable,
  paramType,
  resolveTypeRef,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { misfit } from "./branch-values.js";
import { recordFieldTypes } from "./builder-call.js";

/** The field access modifiers a request never writes on update. */
const UNPATCHABLE = new Set(["immutable", "managed", "token", "internal"]);

/** `patch(a, b)`: the body statement of `operation update`, naming every
 *  parameter once, each the same-named writable field.  A parameter left out
 *  of it would be required while the rest are optional, and a second
 *  operation name would leave the frozen backends' update seam behind. */
export function checkPatch(
  stmt: AssignOrCallStmt,
  agg: Aggregate | EntityPart,
  op: AnyOperation | Create | Destroy,
  accept: ValidationAcceptor,
): void {
  const refuse = (reason: string, node: AstNode = stmt): void =>
    accept("error", diagMessage("loom.operation-patch", { reason }), {
      node,
      code: "loom.operation-patch",
    });
  if (
    !isAggregate(agg) ||
    !isOperation(op) ||
    op.name !== "update" ||
    !isServedOperation(op) ||
    op.extern ||
    op.returnType
  ) {
    refuse("it belongs to a public 'operation update(…)' that returns nothing");
    return;
  }
  if (stmt.$container !== op) refuse("it stands at the top level of the body");
  if (op.body.filter(isPatchStmt).indexOf(stmt) > 0) refuse("one body has one 'patch'");
  const params = new Map(op.params.map((p) => [p.name, p] as const));
  const named = new Set<string>();
  for (const arg of stmt.target.args) {
    const value = arg.value;
    if (arg.name || !isNameRef(value) || !params.has(value.name)) {
      refuse("each argument is the bare name of a parameter", arg);
      continue;
    }
    const name = value.name;
    if (named.has(name)) refuse(`'${name}' is named twice`, arg);
    named.add(name);
    const field = aggregateChainProperty(agg, name);
    if (!field) {
      refuse(`'${agg.name}' has no field '${name}'`, arg);
    } else if (field.access && UNPATCHABLE.has(field.access)) {
      refuse(`'${name}' is ${field.access}, which no update writes`, arg);
    }
    if (params.get(name)?.default) refuse(`parameter '${name}' has a default`, arg);
  }
  const unnamed = op.params.filter((p) => !named.has(p.name)).map((p) => p.name);
  if (unnamed.length > 0) refuse(`it must name every parameter; missing: ${unnamed.join(", ")}`);
}

/** `n.patch(cmd)`: in a `commandHandler`, one command, each of whose fields
 *  but the row's id names a field an update may write. */
export function checkRowPatch(row: Ty, lv: LValue, env: Env, accept: ValidationAcceptor): void {
  if (row.kind !== "record" || row.shape.of !== "aggregate") return;
  const agg = row.shape.ref;
  const refuse = (reason: string): void =>
    accept("error", diagMessage("loom.operation-patch#call", { label: "'patch'", reason }), {
      node: lv,
      code: "loom.operation-patch",
    });
  const [only] = lv.args;
  const actual = only && !only.name && lv.args.length === 1 ? typeOf(only.value, env) : undefined;
  const record =
    actual?.kind === "record" && actual.shape.of === "payload" ? actual.shape.ref : undefined;
  if (record?.kind !== "command" || !AstUtils.getContainerOfType(lv, isCommandHandler)) {
    refuse("it takes one 'command', in a 'commandHandler'");
    return;
  }
  for (const [name, type] of recordFieldTypes(record)) {
    if (name === "id" || (type.kind === "id" && type.name === agg.name)) continue;
    const field = aggregateChainProperty(agg, name);
    if (!field) {
      refuse(`field '${name}' of '${record.name}' names no field of '${agg.name}'`);
      continue;
    }
    if (field.access && UNPATCHABLE.has(field.access)) {
      refuse(`'${name}' is ${field.access}, which no update writes`);
    }
    if (field.provenanced) refuse(`'${name}' is provenanced; write it through an operation`);
    const expected = resolveTypeRef(field.type);
    const value = type.kind === "optional" ? type.inner : type;
    if (expected.kind !== "unknown" && value.kind !== "unknown" && !isAssignable(value, expected)) {
      refuse(
        `field '${name}' of '${record.name}' is ${typeToString(type, expected)}, '${agg.name}.${name}' is ${typeToString(expected, type)}`,
      );
    }
  }
}

/** The two spellings only a `patch(…)` operation takes, and the one it
 *  refuses.  True when the call was judged here.
 *
 *  - `n.update(cmd)` in a `commandHandler`: the record's fields go to the
 *    same-named parameters, and which of them the request carried goes with
 *    them.  Every field but the row's id names a parameter.
 *  - `n.update(title: "x")`: a parameter left out keeps its value.
 *  - refused: an optional record field passed on its own.  It reads `null`
 *    both when the request omitted it and when it sent `null`. */
export function checkPatchCall(
  params: Parameter[],
  callArgs: readonly CallArg[],
  env: Env,
  label: string,
  node: AstNode,
  accept: ValidationAcceptor,
  checkArg: (param: Parameter, value: Expression) => void,
): boolean {
  const refuse = (reason: string, at: AstNode): void =>
    accept("error", diagMessage("loom.operation-patch#call", { label, reason }), {
      node: at,
      code: "loom.operation-patch",
    });
  const [only] = callArgs;
  if (callArgs.length === 1 && only && !only.name) {
    const actual = typeOf(only.value, env);
    const record =
      actual.kind === "record" && actual.shape.of === "payload" ? actual.shape.ref : undefined;
    const first = params[0] ? paramType(params[0]) : undefined;
    // A record that is itself the sole parameter's value is an ordinary argument.
    const isThatParam =
      params.length === 1 &&
      first !== undefined &&
      !misfit(only.value, env, (type) => isAssignable(type, first));
    if (record && !isThatParam) {
      if (record.kind !== "command" || !AstUtils.getContainerOfType(node, isCommandHandler)) {
        refuse("only a 'command' is passed whole, and only from a 'commandHandler'", only);
        return true;
      }
      const rowId = AstUtils.getContainerOfType(params[0]!, isAggregate)?.name;
      for (const [name, type] of recordFieldTypes(record)) {
        const param = params.find((p) => p.name === name);
        if (!param) {
          if (name !== "id" && !(type.kind === "id" && type.name === rowId)) {
            refuse(`field '${name}' of '${record.name}' names no parameter`, only);
          }
          continue;
        }
        const expected = paramType(param);
        const value = type.kind === "optional" ? type.inner : type;
        if (
          expected.kind !== "unknown" &&
          value.kind !== "unknown" &&
          !isAssignable(value, expected)
        ) {
          refuse(
            `field '${name}' of '${record.name}' is ${typeToString(type, expected)}, parameter '${name}' is ${typeToString(expected, type)}`,
            only,
          );
        }
      }
      return true;
    }
  }
  for (const arg of callArgs) {
    const field = optionalRecordField(arg.value, env);
    if (field) {
      refuse(
        `'${field}' is null both when the request left it out and when it sent null; pass the record itself`,
        arg,
      );
    }
  }
  if (callArgs.length >= params.length || !callArgs.every((a) => a.name)) return false;
  const seen = new Set<string>();
  for (const arg of callArgs) {
    const param = params.find((p) => p.name === arg.name);
    if (!param || seen.has(param.name)) {
      refuse(`'${arg.name}' ${param ? "is passed twice" : "names no parameter"}`, arg);
      continue;
    }
    seen.add(param.name);
    checkArg(param, arg.value);
  }
  return true;
}

/** `cmd.note` where `note` is an optional field of a request record. */
function optionalRecordField(value: Expression, env: Env): string | undefined {
  if (!isPostfixChain(value) || value.suffixes.length !== 1 || !isNameRef(value.head))
    return undefined;
  const [suffix] = value.suffixes;
  if (!suffix || !isMemberSuffix(suffix) || suffix.call) return undefined;
  const base = typeOf(value.head, env);
  if (base.kind !== "record" || base.shape.of !== "payload") return undefined;
  const type = recordFieldTypes(base.shape.ref).get(suffix.member);
  return type?.kind === "optional" ? `${value.head.name}.${suffix.member}` : undefined;
}
