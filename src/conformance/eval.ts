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
import { onEveryRun } from "./run-text.js";

/** Thrown for a node the evaluator has no arm for. */
class Undecidable extends Error {}

export interface EvalEnv {
  /** `currentUser`'s fields. */
  readonly user?: Readonly<Record<string, unknown>>;
  /** The row's fields, read by `this.<field>` and bare field references. */
  readonly row?: Readonly<Record<string, unknown>>;
  /** The rows of an aggregate the caller may read (or also write), for
   *  `exists`; `undefined` where they are not known.  Only the attack sweep
   *  knows them. */
  readonly rowsOf?: (
    aggregate: string,
    forWrite: boolean,
  ) => readonly Readonly<Record<string, unknown>>[] | undefined;
  /** The parameters of the request the predicate gates. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** The rows an enclosing `exists` binds, by name. */
  readonly bound?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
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
          // Past 2^53 a number is another integer.
          if (!Number.isSafeInteger(Number(e.value))) throw new Undecidable("a wide integer");
          return Number(e.value);
        case "decimal":
        case "money":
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
      if (e.refKind === "row" && env.bound?.[e.name]) return env.bound[e.name];
      if (e.refKind === "param" && env.params && e.name in env.params) return env.params[e.name];
      // A stored enum value is its name.
      if (e.refKind === "enum-value" && env.rowsOf) return e.name;
      throw new Undecidable(`a ${e.refKind} reference`);
    case "this":
      if (!env.row) throw new Undecidable("this outside a row");
      return env.row;
    case "member": {
      const recv = evalExpr(e.receiver, env);
      if (recv === null || recv === undefined) return null;
      if (typeof recv === "string" && e.member === "length") {
        const length = onEveryRun(recv, (sent) => [...sent].length);
        if (length === undefined) throw new Undecidable("the length of a text the run fills in");
        return length;
      }
      if (typeof recv !== "object") throw new Undecidable(`.${e.member} of a scalar`);
      if (Array.isArray(recv) && e.member === "count") return recv.length;
      if (e.receiver.kind === "ref" && e.receiver.refKind === "row" && !(e.member in recv)) {
        throw new Undecidable(`a row without its ${e.member}`);
      }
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
    case "exists":
      return evalExists(e, env);
    case "method-call": {
      if (e.member === "contains" && e.args.length === 1) {
        const recv = evalExpr(e.receiver, env);
        const arg = evalExpr(e.args[0]!, env);
        if (Array.isArray(recv)) return recv.some((x) => x === arg);
        if (typeof recv === "string" && typeof arg === "string") return recv.includes(arg);
        if (recv === null) return false;
      }
      if (e.member === "matches" && e.args.length === 1) {
        const recv = evalExpr(e.receiver, env);
        const pattern = evalExpr(e.args[0]!, env);
        // An absent text matches nothing; whether that breaks the rule is its guard's.
        if (recv === null) return false;
        if (typeof recv !== "string" || typeof pattern !== "string") {
          throw new Undecidable("a pattern on no text");
        }
        const fits = onEveryRun(recv, matcher(pattern));
        if (fits === undefined) throw new Undecidable("a pattern on a text the run fills in");
        return fits;
      }
      if (e.member === "trim" && e.args.length === 0) {
        const recv = evalExpr(e.receiver, env);
        if (recv === null || typeof recv === "string") return recv?.trim() ?? null;
      }
      throw new Undecidable(`.${e.member}(…)`);
    }
    default:
      throw new Undecidable(`a ${e.kind} expression`);
  }
}

function matcher(pattern: string): (text: string) => boolean {
  try {
    const re = new RegExp(pattern);
    return (text) => re.test(text);
  } catch {
    throw new Undecidable(`the pattern ${pattern}`);
  }
}

function evalExists(e: Extract<ExprIR, { kind: "exists" }>, env: EvalEnv): boolean {
  if (e.ignoring?.length) throw new Undecidable("an exists past the read scope");
  const rows = env.rowsOf?.(e.aggregate, e.forWrite === true);
  if (!rows) throw new Undecidable(`the rows of ${e.aggregate}`);
  let unknown: Undecidable | undefined;
  for (const row of rows) {
    try {
      const bound = { ...env.bound, [e.binding]: row };
      if (!e.where || truthy(evalExpr(e.where, { ...env, bound }))) return true;
    } catch (err) {
      if (!(err instanceof Undecidable)) throw err;
      unknown = err;
    }
  }
  if (unknown) throw unknown;
  return false;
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

/** What `e` comes out as in `env`; `undefined` outside the evaluator. */
export function valueIn(e: ExprIR, env: EvalEnv): unknown {
  try {
    return evalExpr(e, env);
  } catch (err) {
    if (err instanceof Undecidable) return undefined;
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
  if (typeof a !== typeof b && a !== null && b !== null && (op === "==" || op === "!=")) {
    throw new Undecidable(`comparing ${typeof a} and ${typeof b}`);
  }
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

/** The field a text expression reads, through parentheses and `trim()`. */
function textField(e: ExprIR): string | undefined {
  let of = e;
  while (of.kind === "paren" || (of.kind === "method-call" && of.member === "trim")) {
    of = of.kind === "paren" ? of.inner : of.receiver;
  }
  return fieldName(of);
}

/** The patterns a predicate holds each text field to. */
export function patternsRead(e: ExprIR): Map<string, string[]> {
  const out = new Map<string, string[]>();
  walkExprDeep(e, (n) => {
    if (n.kind !== "method-call" || n.member !== "matches") return;
    const name = textField(n.receiver);
    const [arg] = n.args;
    if (!name || arg?.kind !== "literal" || arg.lit !== "string") return;
    out.set(name, [...(out.get(name) ?? []), arg.value]);
  });
  return out;
}

/** The numbers a predicate compares the length of a text field with, by field.
 *  A field is in it as soon as its length is read. */
export function lengthsRead(e: ExprIR): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const measured = (x: ExprIR): string | undefined => {
    if (x.kind === "paren") return measured(x.inner);
    if (x.kind !== "member" || x.member !== "length") return undefined;
    return textField(x.receiver);
  };
  walkExprDeep(e, (n) => {
    const own = measured(n);
    if (own && !out.has(own)) out.set(own, []);
    if (n.kind !== "binary") return;
    for (const [side, other] of [
      [n.left, n.right],
      [n.right, n.left],
    ] as const) {
      const name = measured(side);
      if (name && other.kind === "literal" && other.lit === "int") {
        out.set(name, [...(out.get(name) ?? []), Number(other.value)]);
      }
    }
  });
  return out;
}

/** The parameters a predicate reads. */
export function paramsRead(e: ExprIR): Set<string> {
  const out = new Set<string>();
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && n.refKind === "param") out.add(n.name);
  });
  return out;
}

/** `currentUser.f` → `f`, `this.f` / a field or parameter reference → `f`. */
function fieldName(e: ExprIR): string | undefined {
  if (e.kind === "member") return e.member;
  if (
    e.kind === "ref" &&
    (e.refKind === "this-prop" || e.refKind === "this-vo-prop" || e.refKind === "param")
  ) {
    return e.name;
  }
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
 * falls outside the evaluator.  The values are `scope`'s: a caller's claims, a
 * row's fields, or the parameters a caller sends.
 */
export function solve(
  wants: readonly Want[],
  vary: ReadonlyMap<string, readonly unknown[]>,
  base: Readonly<Record<string, unknown>>,
  scope: "user" | "row" | { readonly user: Readonly<Record<string, unknown>> },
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
    const env: EvalEnv =
      scope === "user"
        ? { user: cand }
        : scope === "row"
          ? { row: cand }
          : { user: scope.user, params: cand };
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
