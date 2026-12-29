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
// The row condition of a read follows the same rule, as SQL answers it, so a table, a
// document and a stream answer the same rows.  In a body a compare with the caller's
// tenant is written out too (`tenant-compare.ts`): `==` is false without a tenant.
//
// A predicate over claims every caller has is left as written.

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { catalogueRoleNames } from "../util/role-names.js";
import {
  absentableClaims,
  admitsOnlyOnTrue,
  allOf,
  anyOf,
  type ClaimLocals,
  type ClaimRead,
  type ClaimReading,
  present,
} from "../util/row-scope.js";
import { membershipRole } from "./membership-role.js";
import {
  callerTenantClaims,
  callerTenantRead,
  heldWhere,
  type TenantCompares,
  type TenantLocals,
  tenantComparesOf,
  tenantToAskFor,
} from "./tenant-compare.js";

/** Which claims a caller of `sys` can lack, or undefined when none. */
export function claimReadingOf(sys: SystemIR): ClaimReading | undefined {
  const optional = new Set(
    (sys.user?.fields ?? [])
      .filter((f) => f.optional || f.type.kind === "optional")
      .map((f) => f.name),
  );
  const roles = catalogueRoleNames(sys);
  if (roles.length > 0 || membershipRole(sys) !== undefined) optional.add(PRINCIPAL_ROLE);
  for (const claim of callerTenantClaims(sys)) optional.add(claim);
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
    const compares = tenantComparesOf(sys);
    const contexts = new Set<object>(sys.subdomains.flatMap((s) => s.contexts));
    const subdomains = new Rewrite(reading, true, compares, contexts).of(sys.subdomains);
    // A page compares for display alone, so only its gates are rewritten.
    const uis = new Rewrite(reading, false).of(sys.uis);
    if (subdomains !== sys.subdomains || uis !== sys.uis) view = { ...sys, subdomains, uis };
  }
  views.set(sys, view);
  return view;
}

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null;
const isExpr = (v: unknown): v is ExprIR => isObject(v) && typeof v.kind === "string";

/** What is in scope at a node: the locals computed from a claim, those that are the
 *  caller's tenant, and the values a condition around it shows to be present. */
interface Scope {
  readonly claims: ClaimLocals;
  readonly tenants: TenantLocals;
  readonly held: ReadonlySet<string>;
}
const TOP: Scope = { claims: new Map(), tenants: new Map(), held: new Set() };
const isTop = (s: Scope): boolean =>
  s.claims.size === 0 && s.tenants.size === 0 && s.held.size === 0;

/** Rebuilds only what holds a rewritten predicate: any other node keeps its
 *  identity, and a node two owners share stays shared. */
class Rewrite {
  private readonly done = new WeakMap<object, unknown>();
  /** The context the walk is in: a type that names none is of it. */
  private home = "";
  constructor(
    private readonly reading: ClaimReading,
    /** Whether the row conditions of reads are rewritten too. */
    private readonly reads: boolean,
    private readonly compares?: TenantCompares,
    private readonly contexts?: ReadonlySet<object>,
  ) {}

  of<T>(node: T, scope: Scope = TOP): T {
    if (!isObject(node)) return node;
    if (this.contexts?.has(node)) this.home = node.name as string;
    // A node inside a block with claim-holding locals reads them, so its
    // rewrite belongs to that block.
    const shared = isTop(scope);
    if (shared && this.done.has(node)) return this.done.get(node) as T;
    if (shared) this.done.set(node, node);
    const out = Array.isArray(node)
      ? this.items(node, scope)
      : Object.getPrototypeOf(node) === Object.prototype
        ? this.compared(this.fields(node, scope), scope)
        : node;
    if (shared) this.done.set(node, out);
    return out as T;
  }

  /** A list, a statement block included: a local is in scope after its own
   *  statement. */
  private items(list: unknown[], outer: Scope): unknown[] {
    let scope = outer;
    let changed = false;
    const out = list.map((item) => {
      const next = this.of(item, scope);
      changed ||= next !== item;
      scope = this.binding(item, scope);
      return next;
    });
    return changed ? out : list;
  }

  private binding(stmt: unknown, scope: Scope): Scope {
    if (!isObject(stmt) || (stmt.kind !== "let" && stmt.kind !== "expr-let")) return scope;
    const name = stmt.name as string;
    const value = stmt.expr as ExprIR;
    let { claims, tenants } = scope;
    const read = absentableClaims(value, this.reading, claims);
    if (read.length > 0 || claims.has(name)) claims = new Map([...claims, [name, read]]);
    const tenant = this.compares && callerTenantRead(value, this.compares, tenants);
    if (tenant) tenants = new Map([...tenants, [name, tenant]]);
    else if (tenants.has(name)) tenants = new Map([...tenants].filter(([n]) => n !== name));
    return { ...scope, claims, tenants };
  }

  private fields(node: Fields, scope: Scope): Fields {
    let out = node;
    const set = (key: string, value: unknown): void => {
      if (value === node[key]) return;
      if (out === node) out = { ...node };
      out[key] = value;
    };
    for (const [key, value] of Object.entries(node)) {
      if (key === "origin") continue;
      if (isExpr(value) && this.holdsPredicate(node, key)) set(key, this.predicate(value, scope));
      else if (isExpr(value) && this.reads && holdsQuery(node, key))
        set(key, this.predicate(value, scope));
      else if (key === "contextFilters" && Array.isArray(value)) {
        const filters = value.map((f: ExprIR) => this.predicate(f, scope));
        if (filters.some((f, i) => f !== value[i])) set(key, filters);
      } else if (key === "rowScopeSplit" && isObject(value)) {
        set(key, this.split(value, scope));
      } else set(key, this.of(value, this.beside(node, key, scope)));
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

  /** The scope of `node[key]`: the right side of `&&` and `||` runs only where the
   *  left side is true, or false. */
  private beside(node: Fields, key: string, scope: Scope): Scope {
    return key === "right" && isExpr(node) && node.kind === "binary"
      ? this.after(node, scope)
      : scope;
  }

  private after({ op, left }: Extract<ExprIR, { kind: "binary" }>, scope: Scope): Scope {
    if (!this.compares || (op !== "&&" && op !== "||")) return scope;
    const shown = heldWhere(left, op === "&&");
    return shown.length === 0 ? scope : { ...scope, held: new Set([...scope.held, ...shown]) };
  }

  private compared(node: Fields, scope: Scope): Fields | ExprIR {
    return isExpr(node) ? this.compare(node, scope) : node;
  }

  /** `node`, or the tenant compare it is with the question whether there is a tenant:
   *  `==` is false without one and `!=` is its opposite. */
  private compare(e: ExprIR, scope: Scope): ExprIR {
    if (!this.compares || (e.kind !== "binary" && e.kind !== "method-call")) return e;
    const asked = tenantToAskFor(e, this.compares, this.home, scope.tenants, scope.held);
    if (asked === undefined) return e;
    const differs = e.kind === "binary" && e.op === "!=";
    const inner = differs
      ? anyOf([{ ...present(asked), op: "==" } as ExprIR, e])
      : allOf([present(asked), e]);
    return { kind: "paren", inner };
  }

  private split(split: Fields, scope: Scope): Fields {
    const half = (v: unknown): unknown => (isExpr(v) ? this.predicate(v, scope) : v);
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

  private predicate(e: ExprIR, scope: Scope): ExprIR {
    return this.references(admitsOnlyOnTrue(e, this.reading, scope.claims), scope);
  }

  /** The compares of a registry reference with an argument, where the condition needs
   *  them true. */
  private references(e: ExprIR, scope: Scope): ExprIR {
    if (!this.compares) return e;
    if (e.kind === "paren") {
      const inner = this.references(e.inner, scope);
      return inner === e.inner ? e : { ...e, inner };
    }
    if (e.kind === "exists") {
      const where = this.references(e.where, TOP);
      return where === e.where ? e : { ...e, where };
    }
    if (e.kind !== "binary") return e;
    if (e.op === "==") return this.compare(e, scope);
    if (e.op !== "&&" && e.op !== "||") return e;
    const left = this.references(e.left, scope);
    const right = this.references(e.right, this.after(e, scope));
    return left === e.left && right === e.right ? e : { ...e, left, right };
  }
}

/** Whether `node[key]` is the row condition of a read: a find's or a projection's
 *  `filter`, a retrieval's `where`, a criterion's body. */
function holdsQuery(node: Fields, key: string): boolean {
  if (key === "filter" || key === "where") return true;
  return key === "body" && "targetType" in node && "params" in node;
}
