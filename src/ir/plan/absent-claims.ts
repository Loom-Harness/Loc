// Absent claims (docs/target-language.md section 8, "Absent claim").
//
// A caller may lack a claim: an optional field of `user { … }` the token does
// not carry, or a role that is not in the `roles { }` catalogue.  What a
// predicate asks of a claim that is not there is unknown, and a grant admits
// only on true, so `currentUser.desk != "north"` admits nobody without a desk.
// Only `== null` and `!= null` ask whether a claim is there.
//
// `claimAwareView` is the system with that rule written into every
// authorization predicate: each gate, rule, row filter and mask becomes the
// two-valued predicate that holds exactly where the original is definitely
// true (`admitsOnlyOnTrue`).  A live deployable is emitted from this view, so
// no renderer decides the question.  Policy functions and criteria are inlined
// before it, and a local that holds a claim is followed, so the question
// travels with the value.
//
// The slots are found by the name of the property that holds them, over the
// whole IR, so a new declaration that reuses one is covered;
// `test/ir/absent-claims.test.ts` holds the list against the model's bodies.
//
// A predicate over claims every caller has is left as written.

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { catalogueRoleNames } from "../util/role-names.js";
import {
  absentableClaims,
  admitsOnlyOnTrue,
  anyOf,
  type ClaimLocals,
  type ClaimRead,
  type ClaimReading,
  present,
} from "../util/row-scope.js";
import { membershipRole } from "./membership-role.js";

/** Which claims a caller of `sys` can lack, or undefined when none. */
export function claimReadingOf(sys: SystemIR): ClaimReading | undefined {
  const optional = new Set(
    (sys.user?.fields ?? [])
      .filter((f) => f.optional || f.type.kind === "optional")
      .map((f) => f.name),
  );
  const roles = catalogueRoleNames(sys);
  if (roles.length > 0 || membershipRole(sys) !== undefined) optional.add(PRINCIPAL_ROLE);
  if (optional.size === 0) return undefined;
  return {
    mayLack: (claim) => optional.has(claim),
    // A role outside the catalogue counts as absent.
    present: (claim) =>
      roles.length > 0 && claim.kind === "member" && claim.member === PRINCIPAL_ROLE
        ? anyOf(roles.map((r) => isRole(claim, r)))
        : present(claim),
  };
}

function isRole(claim: ClaimRead, role: string): ExprIR {
  const string = { kind: "primitive", name: "string" } as const;
  return {
    kind: "binary",
    op: "==",
    left: claim,
    right: { kind: "literal", lit: "string", value: role },
    leftType: string,
    rightType: string,
    resultType: { kind: "primitive", name: "bool" },
  };
}

/** Properties whose value is an authorization predicate, wherever they occur. */
const PREDICATE_KEYS: ReadonlySet<string> = new Set([
  "requires",
  "gate",
  "when",
  "maskUnless",
  "instanceReadGate",
  "tenancyFloor",
  "writeScopeFilter",
]);

const views = new WeakMap<object, unknown>();

/** `sys` with the absent-claim rule written into its authorization predicates;
 *  `sys` itself when no caller can lack a claim one of them reads. */
export function claimAwareView<S extends SystemIR>(sys: S): S {
  const seen = views.get(sys);
  if (seen !== undefined) return seen as S;
  const reading = claimReadingOf(sys);
  let view = sys;
  if (reading) {
    const rewrite = new Rewrite(reading);
    const subdomains = rewrite.of(sys.subdomains);
    const uis = rewrite.of(sys.uis);
    if (subdomains !== sys.subdomains || uis !== sys.uis) view = { ...sys, subdomains, uis };
  }
  views.set(sys, view);
  return view;
}

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null;
const isExpr = (v: unknown): v is ExprIR => isObject(v) && typeof v.kind === "string";

/** Rebuilds only what holds a rewritten predicate: any other node keeps its
 *  identity, and a node two owners share stays shared. */
class Rewrite {
  private readonly done = new WeakMap<object, unknown>();
  constructor(private readonly reading: ClaimReading) {}

  of<T>(node: T, locals: ClaimLocals = new Map()): T {
    if (!isObject(node)) return node;
    // A node inside a block with claim-holding locals reads them, so its
    // rewrite belongs to that block.
    const shared = locals.size === 0;
    if (shared && this.done.has(node)) return this.done.get(node) as T;
    if (shared) this.done.set(node, node);
    const out = Array.isArray(node)
      ? this.items(node, locals)
      : Object.getPrototypeOf(node) === Object.prototype
        ? this.fields(node, locals)
        : node;
    if (shared) this.done.set(node, out);
    return out as T;
  }

  /** A list, a statement block included: a local is in scope after its own
   *  statement. */
  private items(list: unknown[], outer: ClaimLocals): unknown[] {
    let locals = outer;
    let changed = false;
    const out = list.map((item) => {
      const next = this.of(item, locals);
      changed ||= next !== item;
      locals = this.binding(item, locals);
      return next;
    });
    return changed ? out : list;
  }

  private binding(stmt: unknown, locals: ClaimLocals): ClaimLocals {
    if (!isObject(stmt) || (stmt.kind !== "let" && stmt.kind !== "expr-let")) return locals;
    const claims = absentableClaims(stmt.expr as ExprIR, this.reading, locals);
    const name = stmt.name as string;
    if (claims.length === 0 && !locals.has(name)) return locals;
    return new Map([...locals, [name, claims]]);
  }

  private fields(node: Fields, locals: ClaimLocals): Fields {
    let out = node;
    const set = (key: string, value: unknown): void => {
      if (value === node[key]) return;
      if (out === node) out = { ...node };
      out[key] = value;
    };
    for (const [key, value] of Object.entries(node)) {
      if (key === "origin") continue;
      if (isExpr(value) && this.holdsPredicate(node, key)) set(key, this.predicate(value, locals));
      else if (key === "contextFilters" && Array.isArray(value)) {
        const filters = value.map((f: ExprIR) => this.predicate(f, locals));
        if (filters.some((f, i) => f !== value[i])) set(key, filters);
      } else if (key === "rowScopeSplit" && isObject(value)) {
        set(key, this.split(value, locals));
      } else set(key, this.of(value, locals));
    }
    return out;
  }

  private holdsPredicate(node: Fields, key: string): boolean {
    if (PREDICATE_KEYS.has(key)) return true;
    // `requires …` as a statement.
    if (key === "expr") return node.kind === "requires";
    // The row condition of a policy rule, and the rows a subquery may see: the
    // read scope of the aggregate it quantifies is part of its `where`.
    if (key === "where")
      return (
        node.kind === "exists" || ("aggregate" in node && ("level" in node || "access" in node))
      );
    return false;
  }

  private split(split: Fields, locals: ClaimLocals): Fields {
    const half = (v: unknown): unknown => (isExpr(v) ? this.predicate(v, locals) : v);
    const read = split.read as Fields | undefined;
    const next = {
      ...split,
      ...(read ? { read: { ...read, floor: half(read.floor), reach: half(read.reach) } } : {}),
      ...(split.write ? { write: half(split.write) } : {}),
    } as Fields;
    const same =
      next.write === split.write &&
      (read === undefined ||
        ((next.read as Fields).floor === read.floor && (next.read as Fields).reach === read.reach));
    return same ? split : next;
  }

  private predicate(e: ExprIR, locals: ClaimLocals): ExprIR {
    return admitsOnlyOnTrue(e, this.reading, locals);
  }
}
