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
// document and a stream answer the same rows.  In a body a compare of two references to
// the registry is written out too (`tenant-compare.ts`): `==` is false without a tenant.
//
// A predicate over claims every caller has is left as written.

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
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
  type ReferenceReading,
} from "../util/row-scope.js";
import { walkExprDeep } from "../util/walk.js";
import { membershipRole } from "./membership-role.js";
import {
  callerTenantClaims,
  comparesCarriers,
  heldKey,
  heldWhere,
  isRepeatable,
  type TenantCompares,
  tenantCompareOf,
  tenantComparesOf,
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

/** What is in scope at a node: the locals computed from a claim, and the values a
 *  condition around it shows to be present. */
interface Scope {
  readonly claims: ClaimLocals;
  readonly held: ReadonlySet<string>;
}
const TOP: Scope = { claims: new Map(), held: new Set() };
const isTop = (s: Scope): boolean => s.claims.size === 0 && s.held.size === 0;

/** A tenant compare the rule cannot be written into (`unfollowedCompares`). */
export interface UnfollowedCompare {
  /** `repeated`: a side that calls something cannot stand twice.  `inside`: a condition
   *  holds the compare inside a value it computes, where true and false are not what
   *  decides it.  `carried`: whole value objects that hold a tenant are compared.
   *  `argument`: a claim that can be absent is the value a read compares its rows with. */
  readonly why: "repeated" | "inside" | "carried" | "argument";
  readonly context: string;
  /** The names of the declarations around it inside the context, the outermost first. */
  readonly path: readonly string[];
  readonly origin: OriginRef | undefined;
  readonly compare: ExprIR;
}

/** The tenant compares of `sys` that must be written another way. */
export function unfollowedCompares(sys: SystemIR): readonly UnfollowedCompare[] {
  const compares = tenantComparesOf(sys);
  const reading = claimReadingOf(sys);
  if (!reading) return [];
  const contexts = new Set<object>(sys.subdomains.flatMap((s) => s.contexts));
  const rewrite = new Rewrite(reading, true, compares, contexts);
  rewrite.of(sys.subdomains);
  return rewrite.unfollowed;
}

/** Rebuilds only what holds a rewritten predicate: any other node keeps its
 *  identity, and a node two owners share stays shared. */
class Rewrite {
  private readonly done = new WeakMap<object, unknown>();
  /** The context the walk is in: a type that names none is of it. */
  private home = "";
  readonly unfollowed: UnfollowedCompare[] = [];
  private path: readonly string[] = [];
  private origin: OriginRef | undefined;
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
    const path = this.path;
    const origin = this.origin;
    if (this.contexts?.has(node)) this.path = [];
    else if (typeof node.name === "string" && (!("kind" in node) || "params" in node))
      this.path = [...path, node.name];
    if (node.origin) this.origin = node.origin as OriginRef;
    const out = Array.isArray(node)
      ? this.items(node, scope)
      : Object.getPrototypeOf(node) === Object.prototype
        ? this.compared(this.fields(node, scope), scope)
        : node;
    this.path = path;
    this.origin = origin;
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
    const read = absentableClaims(value, this.reading, scope.claims);
    const claims =
      read.length > 0 || scope.claims.has(name)
        ? new Map([...scope.claims, [name, read]])
        : scope.claims;
    return { claims, held: without(scope.held, name) };
  }

  private fields(node: Fields, scope: Scope): Fields {
    for (const arg of readArguments(node))
      if (this.reads && this.mayBeAbsentClaim(arg, scope)) this.refuse("argument", arg);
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
    if (node.kind === "lambda") return { ...scope, held: without(scope.held, String(node.param)) };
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

  /** `e`, or the tenant compare it is with the question whether there is a tenant:
   *  `==` is false without one and `!=` is its opposite. */
  private compare(e: ExprIR, { held }: Scope): ExprIR {
    if (!this.compares) return e;
    if (comparesCarriers(e, this.compares, this.home)) this.refuse("carried", e);
    const compare = tenantCompareOf(e, this.compares, this.home);
    if (!compare || compare.anchored || compare.absentable.some((x) => isHeld(x, held))) return e;
    const asked = compare.absentable.find(isRepeatable);
    if (asked === undefined) {
      this.refuse("repeated", e);
      return e;
    }
    const inner = compare.differs
      ? anyOf([{ ...present(asked), op: "==" } as ExprIR, e])
      : allOf([present(asked), e]);
    return { kind: "paren", inner };
  }

  /** A claim the caller can lack, still optional where it is handed over.  A tenant is
   *  not one: the compare it reaches asks for it. */
  private mayBeAbsentClaim(e: ExprIR, scope: Scope): boolean {
    if (e.kind === "paren") return this.mayBeAbsentClaim(e.inner, scope);
    if (e.kind === "ternary")
      return this.mayBeAbsentClaim(e.then, scope) || this.mayBeAbsentClaim(e.otherwise, scope);
    const type = e.kind === "member" ? e.memberType : e.kind === "ref" ? e.type : undefined;
    if (type?.kind !== "optional") return false;
    if (type.inner.kind === "id" && type.inner.targetName === this.compares?.registry) return false;
    return absentableClaims(e, this.reading, scope.claims).length > 0;
  }

  private refuse(why: UnfollowedCompare["why"], compare: ExprIR): void {
    const context = this.home;
    this.unfollowed.push({ why, context, path: this.path, origin: this.origin, compare });
  }

  /** How the tenant compares of a condition written here read. */
  private references(scope: Scope): ReferenceReading | undefined {
    const { compares, home } = this;
    if (!compares) return undefined;
    /** The sides of `e` that `e` alone does not show to be there. */
    const open = (e: ExprIR, held: ReadonlySet<string>): readonly ExprIR[] => {
      const compare = tenantCompareOf(e, compares, home);
      if (!compare) return [];
      const absent = compare.absentable.filter((x) => !isHeld(x, held));
      if (compare.differs) return absent;
      if (compare.anchored || absent.length < compare.absentable.length) return [];
      return [absent.find(isRepeatable) ?? absent[0]!];
    };
    return {
      within: (e) => someExpr(e, (n) => open(n, scope.held).length > 0),
      shown: (e) => heldWhere(e, true),
      definite: (atom, shown) => {
        const held = new Set([...scope.held, ...shown]);
        const compare = withoutNot(atom);
        if (tenantCompareOf(compare, compares, home)) {
          const asked = open(compare, held);
          if (!asked.every(isRepeatable)) this.refuse("repeated", atom);
          return allOf([...asked.map(present), atom]);
        }
        const inside = findExpr(atom, (n) => open(n, held).length > 0);
        if (inside) this.refuse("inside", inside);
        return atom;
      },
    };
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
    const { compares, home } = this;
    const carried = compares && findExpr(e, (n) => comparesCarriers(n, compares, home));
    if (carried) this.refuse("carried", carried);
    return admitsOnlyOnTrue(e, this.reading, scope.claims, this.references(scope));
  }
}

/** The values `node` hands to a read of rows. */
function readArguments(node: Fields): readonly ExprIR[] {
  if (Array.isArray(node.retrievalArgs)) return node.retrievalArgs;
  return node.kind === "call" && node.callKind === "repo-read" ? (node.args as ExprIR[]) : [];
}

const withoutNot = (e: ExprIR): ExprIR =>
  e.kind === "paren"
    ? withoutNot(e.inner)
    : e.kind === "unary" && e.op === "!"
      ? withoutNot(e.operand)
      : e;

const isHeld = (e: ExprIR, held: ReadonlySet<string>): boolean => {
  const key = heldKey(e);
  return key !== undefined && held.has(key);
};

/** `held` where `name` is bound anew. */
function without(held: ReadonlySet<string>, name: string): ReadonlySet<string> {
  const kept = [...held].filter((key) => key !== name && !key.startsWith(`${name}.`));
  return kept.length === held.size ? held : new Set(kept);
}

function findExpr(e: ExprIR, is: (n: ExprIR) => boolean): ExprIR | undefined {
  let found: ExprIR | undefined;
  walkExprDeep(e, (n) => {
    if (found === undefined && is(n)) found = n;
  });
  return found;
}

const someExpr = (e: ExprIR, is: (n: ExprIR) => boolean): boolean => findExpr(e, is) !== undefined;

/** Whether `node[key]` is the row condition of a read: a find's or a projection's
 *  `filter`, a retrieval's `where`, a criterion's body. */
function holdsQuery(node: Fields, key: string): boolean {
  if (key === "filter" || key === "where") return true;
  return key === "body" && "targetType" in node && "params" in node;
}
