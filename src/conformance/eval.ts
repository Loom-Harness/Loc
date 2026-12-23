// A small evaluator over the part of `ExprIR` a gate, a mask predicate or an
// invariant is usually written in, and a search that finds claim or field
// values making a set of such predicates come out as wanted.
//
// The probe generator needs concrete inputs: a role value that grants a
// `requires` gate and one that does not, a field value that keeps every
// invariant and one that breaks exactly one.  It finds them by trying
// candidates (the literals the predicates mention, and a few values per type)
// and evaluating the predicates here.  The evaluator is a closed classifier:
// a node outside its vocabulary is `Undecidable`, and the generator then
// reports the rule as not probed, with the reason.  It never guesses.

import type { ExprIR } from "../ir/types/loom-ir.js";
import { walkExprDeep } from "../ir/util/walk.js";

/** Thrown for a node the evaluator has no arm for. */
class Undecidable extends Error {}

export interface EvalEnv {
  /** `currentUser`'s fields. */
  readonly user?: Readonly<Record<string, unknown>>;
  /** The row's fields, read by `this.<field>` and bare field references. */
  readonly row?: Readonly<Record<string, unknown>>;
}

/** Evaluate `e` in `env`; throws `Undecidable` outside the vocabulary. */
function evalExpr(e: ExprIR, env: EvalEnv): unknown {
  switch (e.kind) {
    case "literal":
      switch (e.lit) {
        case "string":
          return e.value;
        case "int":
        case "long":
        case "decimal":
          return Number(e.value);
        case "bool":
          return e.value === "true";
        case "null":
          return null;
        default:
          throw new Undecidable(`a ${e.lit} literal`);
      }
    case "ref":
      if (e.refKind === "current-user") {
        if (!env.user) throw new Undecidable("currentUser outside a principal");
        return env.user;
      }
      if (e.refKind === "this-prop" || e.refKind === "this-vo-prop") {
        if (!env.row) throw new Undecidable("a field outside a row");
        return env.row[e.name] ?? null;
      }
      throw new Undecidable(`a ${e.refKind} reference`);
    case "this":
      if (!env.row) throw new Undecidable("this outside a row");
      return env.row;
    case "member": {
      const recv = evalExpr(e.receiver, env);
      if (recv === null || recv === undefined) return null;
      if (typeof recv !== "object") throw new Undecidable(`.${e.member} of a scalar`);
      return (recv as Record<string, unknown>)[e.member] ?? null;
    }
    case "paren":
      return evalExpr(e.inner, env);
    case "unary": {
      const v = evalExpr(e.operand, env);
      if (e.op === "!") return !truthy(v);
      if (typeof v !== "number") throw new Undecidable("negating a non-number");
      return -v;
    }
    case "binary":
      return evalBinary(e.op, e.left, e.right, env);
    case "ternary":
      return truthy(evalExpr(e.cond, env)) ? evalExpr(e.then, env) : evalExpr(e.otherwise, env);
    case "coalesce": {
      const l = evalExpr(e.left, env);
      return l === null || l === undefined ? evalExpr(e.fallback, env) : l;
    }
    case "method-call": {
      if (e.member === "contains" && e.args.length === 1) {
        const recv = evalExpr(e.receiver, env);
        const arg = evalExpr(e.args[0]!, env);
        if (Array.isArray(recv)) return recv.some((x) => x === arg);
        if (typeof recv === "string" && typeof arg === "string") return recv.includes(arg);
        if (recv === null) return false;
      }
      throw new Undecidable(`.${e.member}(…)`);
    }
    default:
      throw new Undecidable(`a ${e.kind} expression`);
  }
}

/** Whether `e` holds in `env`; `"undecidable"` when it falls outside the
 *  evaluator or does not come out as a bool. */
export function holds(e: ExprIR, env: EvalEnv): boolean | "undecidable" {
  try {
    return truthy(evalExpr(e, env));
  } catch (err) {
    if (err instanceof Undecidable) return "undecidable";
    throw err;
  }
}

function truthy(v: unknown): boolean {
  if (typeof v !== "boolean") throw new Undecidable("a condition that is not a bool");
  return v;
}

function evalBinary(op: string, l: ExprIR, r: ExprIR, env: EvalEnv): unknown {
  if (op === "&&") return truthy(evalExpr(l, env)) && truthy(evalExpr(r, env));
  if (op === "||") return truthy(evalExpr(l, env)) || truthy(evalExpr(r, env));
  const a = evalExpr(l, env);
  const b = evalExpr(r, env);
  switch (op) {
    case "==":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (a === null || b === null) return false;
      if (typeof a !== typeof b || (typeof a !== "number" && typeof a !== "string")) {
        throw new Undecidable(`ordering ${typeof a} and ${typeof b}`);
      }
      const x = a as number | string;
      const y = b as number | string;
      return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : x >= y;
    }
    case "+":
    case "-":
    case "*":
    case "/":
    case "%": {
      if (op === "+" && typeof a === "string" && typeof b === "string") return a + b;
      if (typeof a !== "number" || typeof b !== "number")
        throw new Undecidable(`${op} on non-numbers`);
      if (op === "+") return a + b;
      if (op === "-") return a - b;
      if (op === "*") return a * b;
      if (b === 0) throw new Undecidable("division by zero");
      return op === "/" ? Math.trunc(a / b) : a % b;
    }
    default:
      throw new Undecidable(`the ${op} operator`);
  }
}

/** The literals a predicate mentions, each with the `currentUser` field or row
 *  field it is compared with when the comparison is direct. */
export function mentionedLiterals(e: ExprIR): {
  values: unknown[];
  byField: Map<string, unknown[]>;
} {
  const values: unknown[] = [];
  const byField = new Map<string, unknown[]>();
  const literalValue = (x: ExprIR): unknown => {
    try {
      return x.kind === "literal" ? evalExpr(x, {}) : undefined;
    } catch {
      return undefined;
    }
  };
  walkExprDeep(e, (n) => {
    const v = literalValue(n);
    if (v !== undefined && v !== null) values.push(v);
    if (n.kind === "binary") {
      for (const [side, other] of [
        [n.left, n.right],
        [n.right, n.left],
      ] as const) {
        const name = fieldName(side);
        const lit = literalValue(other);
        if (name && lit !== undefined && lit !== null) {
          byField.set(name, [...(byField.get(name) ?? []), lit]);
        }
      }
    }
    if (n.kind === "method-call" && n.member === "contains" && n.args.length === 1) {
      const name = fieldName(n.receiver);
      const lit = literalValue(n.args[0]!);
      if (name && lit !== undefined && lit !== null) {
        byField.set(name, [...(byField.get(name) ?? []), lit]);
      }
    }
  });
  return { values, byField };
}

/** `currentUser.f` → `f`, `this.f` / a field reference → `f`. */
function fieldName(e: ExprIR): string | undefined {
  if (e.kind === "member") return e.member;
  if (e.kind === "ref" && (e.refKind === "this-prop" || e.refKind === "this-vo-prop"))
    return e.name;
  return undefined;
}

/** The `currentUser` fields a predicate reads. */
export function userFieldsRead(e: ExprIR): Set<string> {
  const out = new Set<string>();
  walkExprDeep(e, (n) => {
    if (n.kind === "member" && n.receiver.kind === "ref" && n.receiver.refKind === "current-user") {
      out.add(n.member);
    }
  });
  return out;
}

/** The row fields a predicate reads. */
export function rowFieldsRead(e: ExprIR): Set<string> {
  const out = new Set<string>();
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && (n.refKind === "this-prop" || n.refKind === "this-vo-prop")) {
      out.add(n.name);
    }
    if (n.kind === "member" && n.receiver.kind === "this") out.add(n.member);
  });
  return out;
}

/** One predicate and the value it must take. */
export interface Want {
  readonly expr: ExprIR;
  readonly want: boolean;
  /** `token`: the gate runs on a tenant-less route, where `currentUser` is the
   *  token's own claims even for a member of a tenant. */
  readonly frame?: "token";
}

/** The most assignments {@link solve} tries. */
const SEARCH_CAP = 20000;

/**
 * Find values for `vary` (each with its candidates) over `base` such that
 * every `wants` predicate evaluates as wanted; the first found in candidate
 * order, `undefined` when there is none, `"undecidable"` when a predicate
 * falls outside the evaluator.
 */
export function solve(
  wants: readonly Want[],
  vary: ReadonlyMap<string, readonly unknown[]>,
  base: Readonly<Record<string, unknown>>,
  scope: "user" | "row",
): Record<string, unknown> | undefined | "undecidable" {
  const keys = [...vary.keys()];
  const lists = keys.map((k) => vary.get(k) ?? []);
  if (lists.some((l) => l.length === 0)) return undefined;
  const idx = keys.map(() => 0);
  for (let n = 0; n < SEARCH_CAP; n++) {
    const cand: Record<string, unknown> = { ...base };
    keys.forEach((k, i) => {
      cand[k] = lists[i]![idx[i]!];
    });
    const env: EvalEnv = scope === "user" ? { user: cand } : { row: cand };
    let ok = true;
    for (const w of wants) {
      let v: unknown;
      try {
        v = evalExpr(w.expr, env);
      } catch (err) {
        if (err instanceof Undecidable) return "undecidable";
        throw err;
      }
      if (v !== w.want) {
        ok = false;
        break;
      }
    }
    if (ok) return cand;
    // Next combination.
    let i = keys.length - 1;
    while (i >= 0) {
      idx[i] = idx[i]! + 1;
      if (idx[i]! < lists[i]!.length) break;
      idx[i] = 0;
      i--;
    }
    if (i < 0) return undefined;
  }
  return undefined;
}
