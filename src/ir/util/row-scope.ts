// Row-level authorization: the one composition of who may read or write which
// rows of an aggregate (`docs/auth.md`, `docs/tenancy.md`).
//
//   read  = Base ∧ ((Reach   ∧ Floor) ∨ Shares)      ∧ ¬Deny
//   write = Base ∧ ((Reach_w ∧ Floor) ∨ WriteShares) ∧ ¬DenyWrite
//
//   - Base   — the restrictions every reader applies whoever asks: capability
//              filters (`softDeletable`) and author `filter`s.
//   - Floor  — the tenant boundary: `tenantOwned`'s operating-tenant floor, or the
//              registry's own-row self-scope.
//   - Reach  — the caller's level: the union of the `allow <level> on X when …`
//              arms whose `when` holds.  `local` reaches the whole floor, `own`
//              the floor's rows the caller created, `crossTenant` every
//              tenant's registry row (the registry rung `allow on <Registry>
//              when …`: its arm stands without the floor), and
//              a level rule's `where` narrows its arm to the rows the predicate
//              admits.  With no level rule but rungs the reach is `local`; once
//              other level rules exist, a caller no `when` admits reaches
//              nothing.  A rung only widens, so it never removes the fallback.
//   - Shares — row rules (`allow on X as x where …`, the `shareable` unfold's
//              share rules).  A live share addressed to the caller shows the
//              row whatever the caller's reach; only `deny` hides it.
//   - Deny   — `deny [write] on X`.  Deny wins over everything; a denied read
//              denies writes too.
//
// An absent principal claim is UNKNOWN in every authorization predicate:
// grants, reaches and gates admit only on a TRUE answer, a deny removes unless
// the answer is FALSE, and only an explicit `== null` / `!= null` asks about
// absence.  `authzTruth` is that three-valued reading rewritten into the
// two-valued predicate a backend renders.  A level whose `when` is unknown
// grants nothing; the caller's other levels still grant.
//
// The system principal (a reactor, a timer) reaches everything; its tenant —
// when it has one — appears only in the Floor.  Every gate it meets reads its
// claims as absent, so a gate admits it only when it says so through
// `currentUser.isSystem` (`systemAdmits`; a backend renders a gate the system
// principal can reach as `gateForAnyPrincipal`).
//
// Backends render this fact through `src/ir/plan/row-scope.ts`; none composes
// an authorization predicate itself (`test/system/row-scope-census.test.ts`).
// The implementation lives here, under `ir/util/`, because enrichment stores
// its rendering and `ir/enrich` may not import `ir/plan`.

import { PRINCIPAL_CAUSED_BY, PRINCIPAL_IS_SYSTEM } from "../../util/principal.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PolicyLevel,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import {
  isDenyFilter,
  TENANCY_SELF_SCOPE_ORIGIN,
  TENANT_OWNED_CAPABILITY,
  withoutRegistryMemberRead,
} from "./tenant-stance.js";
import { walkExprDeep } from "./walk.js";

/** The creator column `own` compares — `attributed`'s `createdBy`. */
export const OWN_CREATOR_FIELD = "createdBy";

const BOOL: TypeIR = { kind: "primitive", name: "bool" };
const USER_SHAPE: TypeIR = { kind: "entity", name: "__User__", declKind: "principal" };
const TRUE: ExprIR = { kind: "literal", lit: "bool", value: "true" };
const FALSE: ExprIR = { kind: "literal", lit: "bool", value: "false" };
/** `currentUser.isSystem == true`: a principal term, so every query renderer
 *  decides it once per request. */
const SYSTEM_PRINCIPAL: ExprIR = {
  kind: "binary",
  op: "==",
  left: {
    kind: "member",
    receiver: { kind: "ref", name: "currentUser", refKind: "current-user", type: USER_SHAPE },
    member: PRINCIPAL_IS_SYSTEM,
    receiverType: USER_SHAPE,
    memberType: BOOL,
  },
  right: TRUE,
  leftType: BOOL,
  rightType: BOOL,
  resultType: BOOL,
};

export type RowAccess = "read" | "write";

/** The `policy {}` inputs a row scope composes — a bounded context's rules. */
export type RowScopePolicy = Pick<
  BoundedContextIR,
  "policyReadLevels" | "policyWriteLevels" | "policyRowRules" | "policyDenies"
>;

/** One arm of the caller's reach. */
export interface ReachArm {
  level: PolicyLevel;
  /** The caller condition, as a conjunction: the declared `when` (one term).
   *  Empty when the arm admits every caller. */
  when: readonly ExprIR[];
  /** The declared `where`: the row predicate (over `this`) the arm narrows
   *  its level to.  Absent when the arm reaches the whole level. */
  rows?: ExprIR;
  /** The arm no rule declared: `local` for every caller, present only when
   *  the aggregate declares no level rule for this access. */
  fallback: boolean;
}

/** Everything a read or write of one aggregate's rows must satisfy. */
export interface RowScope {
  target: string;
  access: RowAccess;
  /** Base, in `contextFilters` order (root-most ancestor first). */
  base: readonly ExprIR[];
  /** The tenant boundary.  An aggregate outside tenancy has none: its floor is
   *  every row (`true`) where a level rule names it, and undefined otherwise. */
  floor?: ExprIR;
  /** Where the floor came from: `tenantOwned`, or the registry self-scope. */
  floorOrigin?: string;
  /** The caller's reach: one arm per level rule, or the `local` fallback when
   *  there is none.  A caller no arm admits reaches nothing. */
  reachArms: readonly ReachArm[];
  /** `this.createdBy == currentUser.id` — the row narrowing `own` adds, or
   *  undefined when the aggregate has no creator column (phase ⑦ refuses an
   *  `own` rule there: `loom.policy-own-no-creator`). */
  ownCreator?: ExprIR;
  /** Shares (read) / WriteShares (write): rules that admit a row outside the
   *  caller's reach.  Every `allow [write] on X as x where …` row rule is one. */
  shares: readonly ExprIR[];
  /** A `deny` names this access (a `deny` read denies writes too). */
  deny: boolean;
}

/** The type of `currentUser.id` — the right side of the `own` comparison. */
export function principalIdType(sys: Pick<SystemIR, "user"> | undefined): TypeIR {
  return (
    sys?.user?.fields.find((f) => f.name === "id")?.type ?? { kind: "primitive", name: "string" }
  );
}

/** The index of `agg`'s tenancy restriction in `contextFilters`, if any. */
export function tenancySlot(agg: AggregateIR): number | undefined {
  return [TENANT_OWNED_CAPABILITY, TENANCY_SELF_SCOPE_ORIGIN]
    .map((o) => loweredAggregate(agg).contextFilterOrigins.indexOf(o))
    .find((i) => i >= 0);
}

/** True when `policy {}` rules can shape `agg`'s scope.  An aggregate in an
 *  inheritance hierarchy is hosted on its root, and phase ⑦ refuses the rule
 *  (`loom.policy-scope-inheritance-unsupported`), so its scope is the floor. */
function policyShapes(agg: AggregateIR): boolean {
  return !agg.isAbstract && !agg.extendsAggregate;
}

/** The row scope of `access` to `agg`'s rows under `policy`. */
export function rowScope(
  agg: AggregateIR,
  access: RowAccess,
  policy: RowScopePolicy,
  idType: TypeIR,
): RowScope {
  const slot = tenancySlot(agg);
  const shapes = policyShapes(agg);
  const untenanted =
    slot === undefined &&
    shapes &&
    [...policy.policyReadLevels, ...policy.policyWriteLevels].some((l) => l.aggregate === agg.name);
  const readFloor =
    slot !== undefined
      ? (agg.tenancyFloor ?? loweredAggregate(agg).contextFilters[slot])
      : untenanted
        ? TRUE
        : undefined;
  const floor =
    readFloor !== undefined && access === "write"
      ? withoutRegistryMemberRead(readFloor)
      : readFloor;
  const base = loweredAggregate(agg).contextFilters.filter(
    (f, i) => i !== slot && i !== agg.reachSlot && !isDenyFilter(f),
  );
  const shaped = floor !== undefined && shapes;
  const levels = shaped
    ? (access === "read" ? policy.policyReadLevels : policy.policyWriteLevels).filter(
        (l) => l.aggregate === agg.name,
      )
    : [];
  const rules = shaped
    ? policy.policyRowRules.filter((r) => r.aggregate === agg.name && r.access === access)
    : [];
  const shares = rules.map((r) => r.where);
  const denies = policy.policyDenies.filter((d) => d.aggregate === agg.name);
  const declared: ReachArm[] = levels.map((l) => ({
    level: l.level,
    when: l.when ? [paren(l.when)] : [],
    ...(l.where ? { rows: paren(l.where) } : {}),
    fallback: false,
  }));
  // A `crossTenant` rung widens the callers it admits and nothing else, so it
  // does not displace the `local` fallback the other callers keep.
  const displacing = declared.filter((a) => a.level !== "crossTenant");
  const reachArms =
    displacing.length > 0
      ? declared
      : [{ level: "local" as const, when: [], fallback: true }, ...declared];
  const creator = agg.fields.find((f) => f.name === OWN_CREATOR_FIELD);
  return {
    target: agg.name,
    access,
    base,
    ...(floor !== undefined ? { floor } : {}),
    ...(slot !== undefined
      ? { floorOrigin: loweredAggregate(agg).contextFilterOrigins[slot] }
      : {}),
    reachArms,
    ...(creator ? { ownCreator: ownCreatorTerm(agg.name, creator.type, idType) } : {}),
    shares,
    deny: denies.some((d) => d.access === access || d.access === "read"),
  };
}

/** True when the scope differs from the bare floor: a level other than an
 *  unconditional, unnarrowed `local`, a rung, or a share. */
export function isPolicyShaped(scope: RowScope): boolean {
  return (
    scope.shares.length > 0 ||
    scope.reachArms.some((a) => a.level === "crossTenant") ||
    !scope.reachArms.some(admitsWholeFloor)
  );
}

/** An arm that admits every caller to every row of the floor. */
function admitsWholeFloor(a: ReachArm): boolean {
  return a.level === "local" && a.when.length === 0 && a.rows === undefined;
}

export interface ComposeOptions {
  /** `system`: the reach is everything — the floor alone bounds the rows. */
  principal?: "caller" | "system";
}

/** `(Reach ∧ Floor) ∨ Shares` — the tenancy term
 *  of the law, the conjunct that sits beside Base and ¬Deny.  Undefined for an
 *  aggregate outside tenancy.  Reach is distributed over its arms, so each arm
 *  carries the floor: `(when₁ ∧ Floor) ∨ (¬when₁ ∧ Floor) ∨ share₁ ∨ …`. */
export function composeRowScope(scope: RowScope, opts: ComposeOptions = {}): ExprIR | undefined {
  const floor = scope.floor;
  if (floor === undefined) return undefined;
  const arms: readonly ReachArm[] =
    opts.principal === "system" ? [{ level: "local", when: [], fallback: true }] : scope.reachArms;
  const levelTerm = (a: ReachArm): ExprIR[] =>
    a.level === "crossTenant" ? [] : [allOf([floor, ...armNarrowing(a, scope.ownCreator)])];
  const reachFloor = anyOf(arms.map((a) => allOfOrTrue([...a.when, ...levelTerm(a)])));
  return anyOf([reachFloor, ...scope.shares]);
}

/** The tenancy term of the law split into two conjuncts, by distributivity:
 *
 *    (Reach ∧ Floor) ∨ Shares
 *      ≡ (Floor ∨ Rungs ∨ Shares) ∧ (Reach ∨ Shares)
 *
 *  where Rungs are the `crossTenant` arms' caller conditions: a rung's arm
 *  carries no floor, so it is its own term of Reach and admits outside Floor.
 *
 *  `floor` is the conjunct `ignoring tenantOwned` drops — the floor, with the
 *  rows the law admits outside it; `reach` is the conjunct no `ignoring`
 *  drops, undefined when the caller's reach admits every row (always so for
 *  the system principal, whose reach is everything).  A backend that applies
 *  the scope as one named filter per part keeps the reach under `ignoring`. */
export interface RowScopeParts {
  floor: ExprIR;
  reach?: ExprIR;
}

/** `scope`'s tenancy term as its floor and reach conjuncts, or undefined for
 *  an aggregate outside tenancy.  `floor ∧ reach` is `composeRowScope`. */
export function rowScopeParts(
  scope: RowScope,
  opts: ComposeOptions = {},
): RowScopeParts | undefined {
  const floor = scope.floor;
  if (floor === undefined) return undefined;
  const arms: readonly ReachArm[] =
    opts.principal === "system" ? [{ level: "local", when: [], fallback: true }] : scope.reachArms;
  const reach = reachTerm(arms, scope.ownCreator);
  const rungs = arms.filter((a) => a.level === "crossTenant").map((a) => allOfOrTrue(a.when));
  return {
    floor: anyOf([floor, ...rungs, ...scope.shares]),
    ...(reach !== undefined ? { reach: anyOf([reach, ...scope.shares]) } : {}),
  };
}

/** `scope` as a live backend applies it: its floor and its reach, each a
 *  conjunct, with the system principal in the reach (its reach is everything;
 *  its tenant lives only in the floor).  Undefined when no level rule narrows
 *  the reach: the composite then is the floor and the rows the law admits
 *  outside it, which `ignoring tenantOwned` drops whole. */
export function splitRowScope(scope: RowScope): { floor: ExprIR; reach: ExprIR } | undefined {
  const parts = rowScopeParts(scope);
  if (parts?.reach === undefined) return undefined;
  return { floor: parts.floor, reach: anyOf([SYSTEM_PRINCIPAL, parts.reach]) };
}

/** Both halves of a split scope as one predicate: a write's guard, which no
 *  `ignoring` touches. */
export function joinRowScope(split: { floor: ExprIR; reach: ExprIR }): ExprIR {
  return allOf([split.floor, split.reach]);
}

/** The caller's reach on its own (no floor), or undefined when some arm
 *  admits every row the floor holds. */
function reachTerm(arms: readonly ReachArm[], ownCreator: ExprIR | undefined): ExprIR | undefined {
  const terms: ExprIR[] = [];
  for (const a of arms) {
    const conj = [...a.when, ...armNarrowing(a, ownCreator)];
    if (conj.length === 0) return undefined;
    terms.push(allOf(conj));
  }
  return anyOf(terms);
}

/** The row terms an arm narrows the floor by: `own`'s creator test and the
 *  declared `where`. */
function armNarrowing(a: ReachArm, ownCreator: ExprIR | undefined): ExprIR[] {
  return [
    ...(a.level === "own" && ownCreator ? [ownCreator] : []),
    ...(a.rows !== undefined ? [a.rows] : []),
  ];
}

// ---------------------------------------------------------------------------
// Absent claims — `authzTruth`.
//
// Read three-valued, a predicate over the principal is TRUE, FALSE or UNKNOWN
// (it compares a claim the principal lacks).  `admit` asks "definitely true":
// a grant, reach, gate or mask admits only then.  `deny` asks "not definitely
// false": a deny removes the row unless its condition is false.  Each answer
// is an ordinary two-valued predicate: an atom that reads claims c₁…cₙ is
// guarded by `c₁ != null && … && cₙ != null`, and `!` swaps the two questions.
// An atom that compares a claim with `null` itself asks about absence and is
// never guarded.
// ---------------------------------------------------------------------------

export type AuthzPolarity = "admit" | "deny";

/** `e` rewritten so that an absent claim reads as unknown: under `admit` the
 *  result holds only where `e` is definitely true, under `deny` wherever `e`
 *  is not definitely false.  An expression that reads no claim is returned
 *  unchanged. */
export function authzTruth(e: ExprIR, polarity: AuthzPolarity): ExprIR {
  if (claimsOf(e).length === 0) return e;
  return polarity === "admit" ? truth(e, true) : notExpr(truth(e, false));
}

/** Which claims a system's callers can lack, and what tells that one is there. */
export interface ClaimReading {
  mayLack(claim: string): boolean;
  /** Holds exactly where the caller has the claim. */
  present(claim: ExprIR): ExprIR;
  /** Whether a caller whose claim equals `value`, which is not null, has the claim. */
  shownBy(claim: string, value: ExprIR): boolean;
}

/** How a condition's tenant compares read (`plan/tenant-compare.ts`): a reference to the
 *  registry that is absent is unknown too, wherever it came from. */
export interface ReferenceReading {
  /** Whether `e` holds a tenant compare that two absent sides could decide. */
  within(e: ExprIR): boolean;
  /** `atom`, a compare or another test that holds one, so that it is true only where
   *  every compare in it is known. */
  definite(atom: ExprIR, held: ReadonlySet<string>): ExprIR;
  /** The references that are there wherever `e` is true. */
  shown(e: ExprIR): readonly string[];
}

/** The claims each local bound in scope was computed from. */
export type ClaimLocals = ReadonlyMap<string, readonly ClaimRead[]>;

/** `authzTruth(e, "admit")` for a caller of a system whose claims read as
 *  `reading` says: `e` rewritten so that it holds only where it is definitely
 *  true.  A test no absent claim can make true (`desk == "north"`) stays as
 *  written, and `e` itself is returned when every test in it is one. */
export function admitsOnlyOnTrue(
  e: ExprIR,
  reading: ClaimReading,
  locals: ClaimLocals = new Map(),
  refs?: ReferenceReading,
): ExprIR {
  const guards = { count: 0 };
  const none: ReadonlySet<string> = new Set();
  const out = known(e, true, { reading, locals, held: none, refs, heldRefs: none, guards });
  return guards.count === 0 ? e : out;
}

/** The claims a caller can lack that `e` reads, itself or through a local. */
export function absentableClaims(
  e: ExprIR,
  reading: ClaimReading,
  locals: ClaimLocals,
): readonly ClaimRead[] {
  const out = new Map<string, ClaimRead>();
  walkExprDeep(e, (n) => {
    const read = isClaim(n) ? [n] : n.kind === "ref" ? (locals.get(n.name) ?? []) : [];
    for (const c of read) if (reading.mayLack(c.member)) out.set(c.member, c);
  });
  return [...out.values()];
}

/** True when a gate admits the system principal: every claim it reads is
 *  absent and `currentUser.isSystem` is true, so the gate holds only where it
 *  admits through `isSystem` (the system principal fails closed). */
export function systemAdmits(gate: ExprIR): boolean {
  return foldConst(systemReading(gate)) === true;
}

/** True when no data can make a gate admit the system principal. */
export function systemRefuses(gate: ExprIR): boolean {
  return foldConst(systemReading(gate)) === false;
}

/** What is known of a service principal when a model is compiled. */
export interface KnownPrincipal {
  readonly role: string;
  /** The permissions its role grants, as runtime strings. */
  readonly grants: readonly string[];
  /** The claims that hold a value nobody knows until a request runs: its id and the
   *  tenant it works in.  It carries no other claim. */
  readonly unknown: ReadonlySet<string>;
}

/** True when no data can make a gate admit the service principal `p`. */
export function serviceRefuses(gate: ExprIR, p: KnownPrincipal): boolean {
  return foldConst(serviceReading(gate, p)) === false;
}

/** `e` with every test of the principal that `p` decides replaced by its answer. */
function serviceReading(e: ExprIR, p: KnownPrincipal): ExprIR {
  const go = (x: ExprIR) => serviceReading(x, p);
  const truth = (b: boolean) => (b ? TRUE : FALSE);
  if (e.kind === "paren") return paren(go(e.inner));
  if (e.kind === "unary" && e.op === "!") return notExpr(go(e.operand));
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    return { ...e, left: go(e.left), right: go(e.right) };
  }
  if (e.kind === "member" && isIsSystem(e)) return FALSE;
  if (
    e.kind === "method-call" &&
    e.member === "contains" &&
    isClaim(e.receiver) &&
    !p.unknown.has(e.receiver.member)
  ) {
    const [arg] = e.args;
    if (e.receiver.member !== "permissions") return FALSE;
    return arg?.kind === "literal" ? truth(p.grants.includes(String(arg.value))) : e;
  }
  if (e.kind === "binary" && (e.op === "==" || e.op === "!=")) {
    const claim = [e.left, e.right].find((x) => isClaim(x) || isIsSystem(x));
    const other = claim === e.left ? e.right : e.left;
    if (claim?.kind !== "member" || other.kind !== "literal") return e;
    const answer = (same: boolean) => truth(same === (e.op === "=="));
    if (isIsSystem(claim)) return answer(other.value === "false");
    if (claim.member === "role") return answer(other.lit === "string" && other.value === p.role);
    // A claim it does not carry reads as empty or as null, which only a test for that
    // value can tell from a real one.
    const isEmpty = other.lit === "null" || other.value === "";
    if (p.unknown.has(claim.member) || other.lit !== "string" || isEmpty) return e;
    return answer(false);
  }
  return e;
}

/** A gate body the system principal reads: `isSystem` true, claims absent. */
function systemReading(gate: ExprIR): ExprIR {
  return substituteSystem(authzTruth(gate, "admit"), { isSystem: true, claimsAbsent: true });
}

/** Who evaluates a value, for {@link absentClaimOf}: the claims it carries (a claim
 *  outside them reads as empty), and whether it is the system principal. */
export interface ValueReader {
  readonly isSystem: boolean;
  readonly carries: ReadonlySet<string>;
}

/** The claim whose empty value `e` can answer for `reader`, who does not carry it, or
 *  undefined.  Only a claim passed on as the value counts: one that is tested
 *  (`currentUser.role == clerk`) answers a value of its own.  A list claim is honestly
 *  empty, and an absent optional claim is `null`, which a fallback replaces. */
export function absentClaimOf(e: ExprIR, reader: ValueReader): string | undefined {
  const go = (x: ExprIR | undefined) => x && absentClaimOf(x, reader);
  const holds = (cond: ExprIR): boolean | undefined =>
    foldConst(
      substituteSystem(reader.isSystem ? authzTruth(cond, "admit") : cond, {
        isSystem: reader.isSystem,
        claimsAbsent: reader.isSystem,
      }),
    );
  switch (e.kind) {
    case "member":
      return isClaim(e) && !reader.carries.has(e.member) && e.memberType.kind !== "array"
        ? e.member
        : undefined;
    case "paren":
      return go(e.inner);
    case "convert":
      return go(e.value);
    case "coalesce":
      return e.leftType.kind === "optional" ? go(e.fallback) : go(e.left);
    case "ternary": {
      const cond = holds(e.cond);
      return cond === undefined ? (go(e.then) ?? go(e.otherwise)) : go(cond ? e.then : e.otherwise);
    }
    case "match": {
      for (const arm of e.arms) {
        const cond = holds(arm.cond);
        if (cond === false) continue;
        const found = go(arm.value);
        if (found !== undefined || cond === true) return found;
      }
      return go(e.otherwise);
    }
    // These make a value of their own.
    case "literal":
    case "this":
    case "id":
    case "ref":
    case "action-ref":
    case "modelText":
    case "method-call":
    case "call":
    case "lambda":
    case "new":
    case "object":
    case "list":
    case "authz-filter":
    case "exists":
    case "unary":
    case "binary":
    case "duration":
    case "i18nFormat":
      return undefined;
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** `gate` rewritten so that both principals read it right, for a place the
 *  system principal can reach.  The system principal carries EMPTY claim
 *  values, not missing ones, so a test that is true of an empty claim
 *  (`!permissions.contains(p)`, `role != "x"`) would admit it: there the
 *  rewritten gate asks `isSystem` first.  A request principal reads `gate` as
 *  written.  Returns `gate` itself where the claim values cannot change the
 *  system principal's answer. */
export function gateForAnyPrincipal(gate: ExprIR): ExprIR {
  const claim = claimsOf(gate)[0];
  if (!claim) return gate;
  const sys = systemReading(gate);
  const answer = foldConst(sys);
  const asSystem = substituteSystem(gate, { isSystem: true, claimsAbsent: false });
  if (answer !== undefined && foldConst(asSystem) === answer) return gate;
  // The request branch reads `isSystem` as the false it is there: left as
  // written, a type checker narrows it and rejects the comparison.
  const request = substituteSystem(gate, { isSystem: false, claimsAbsent: false });
  const isSystem: ExprIR = { ...claim, member: PRINCIPAL_IS_SYSTEM, memberType: BOOL };
  if (answer === true) return join("||", [isSystem, request]);
  if (answer === false) return join("&&", [notExpr(isSystem), request]);
  // biome-ignore lint/suspicious/noThenProperty: `then` is the ternary node's field name.
  return { kind: "ternary", cond: isSystem, then: sys, otherwise: request };
}

interface Known {
  readonly reading: ClaimReading;
  readonly locals: ClaimLocals;
  /** Claims a conjunct beside this term already shows to be there. */
  readonly held: ReadonlySet<string>;
  readonly refs: ReferenceReading | undefined;
  /** The references a conjunct beside this term already shows to be there. */
  readonly heldRefs: ReadonlySet<string>;
  readonly guards: { count: number };
}

/** The list tests that hold more often the more elements pass. */
const QUANTIFIERS: ReadonlySet<string> = new Set(["any", "all"]);

/** `truth` for `admitsOnlyOnTrue`: definitely true (`want`) or definitely
 *  false (`!want`), through every form a condition can take. */
function known(e: ExprIR, want: boolean, k: Known): ExprIR {
  const { reading, locals } = k;
  const refs = k.refs?.within(e) ? k.refs : undefined;
  if (!refs && absentableClaims(e, reading, locals).length === 0) return want ? e : negate(e);
  // A permission query answers true or false of everybody, so its opposite is known too.
  if (e.kind === "paren" && e.can && !want) return notExpr(known(e.inner, true, k));
  if (e.kind === "paren") return known(e.inner, want, k);
  if (e.kind === "unary" && e.op === "!") return known(e.operand, !want, k);
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    if ((e.op === "&&") !== want) return anyOf([known(e.left, want, k), known(e.right, want, k)]);
    const beside = (other: ExprIR): Known => {
      const shown = want ? other : negate(other);
      return {
        ...k,
        held: new Set([...k.held, ...shownPresent(shown, reading)]),
        heldRefs: new Set([...k.heldRefs, ...(k.refs?.shown(shown) ?? [])]),
      };
    };
    return allOf([known(e.left, want, beside(e.right)), known(e.right, want, beside(e.left))]);
  }
  if (e.kind === "ternary") {
    const arm = (cond: boolean, value: ExprIR): ExprIR =>
      allOf([known(e.cond, cond, k), known(value, want, k)]);
    return anyOf([arm(true, e.then), arm(false, e.otherwise)]);
  }
  if (e.kind === "match" && e.subject === undefined && e.otherwise !== undefined) {
    // The first arm whose condition holds answers: the earlier ones are false.
    const before: ExprIR[] = [];
    const arms = e.arms.map((a) => {
      const term = allOf([...before, known(a.cond, true, k), known(a.value, want, k)]);
      before.push(known(a.cond, false, k));
      return term;
    });
    return anyOf([...arms, allOf([...before, known(e.otherwise, want, k)])]);
  }
  if (e.kind === "exists") {
    // A row exists when one is definitely a match, and none does when no row
    // could be one.
    const where = want ? known(e.where, true, k) : notExpr(known(e.where, false, k));
    const quantified: ExprIR = { ...e, where };
    return want ? quantified : notExpr(quantified);
  }
  const test = want ? e : negate(e);
  if (asksAboutAbsence(test)) return test;
  const missing = failsWhenAbsent(test, k)
    ? []
    : absentableClaims(e, reading, locals).filter((c) => !k.held.has(c.member));
  const asked = missing.map((c) => reading.present(c));
  if (missing.length > 0) k.guards.count++;
  if (!refs) return missing.length === 0 ? test : allOf([...asked, test]);
  const inner: Known = {
    ...k,
    held: new Set([...k.held, ...missing.map((c) => c.member)]),
    heldRefs: new Set([...k.heldRefs, ...asked.flatMap((a) => refs.shown(a))]),
  };
  const atom = quantified(e, want, inner) ?? refs.definite(test, inner.heldRefs);
  if (atom !== test) k.guards.count++;
  return asked.length === 0 ? atom : allOf([...asked, atom]);
}

/** `known` of `list.any(x => …)` and `list.all(x => …)`, asked of each element. */
function quantified(e: ExprIR, want: boolean, k: Known): ExprIR | undefined {
  if (e.kind !== "method-call" || !e.isCollectionOp || !QUANTIFIERS.has(e.member)) return undefined;
  const [each] = e.args;
  if (each?.kind !== "lambda" || each.body === undefined) return undefined;
  const { param, body } = each;
  // The element shadows a name of the same spelling.
  const outer = (key: string): boolean => key !== param && !key.startsWith(`${param}.`);
  const inside: Known = { ...k, heldRefs: new Set([...k.heldRefs].filter(outer)) };
  const of = want ? known(body, true, inside) : notExpr(known(body, false, inside));
  const list: ExprIR = { ...e, args: [{ ...each, body: of }] };
  return want ? list : notExpr(list);
}

/** `<claim> == <value that is never null>`: false for a caller without it, where the value
 *  is one that only a present claim equals. */
function failsWhenAbsent(e: ExprIR, k: Known): boolean {
  if (e.kind !== "binary" || e.op !== "==") return false;
  const isLackable = (x: ExprIR, value: ExprIR): boolean =>
    x.kind === "paren"
      ? isLackable(x.inner, value)
      : isClaim(x) && k.reading.mayLack(x.member) && k.reading.shownBy(x.member, value);
  const never = (x: ExprIR, t: TypeIR | undefined): boolean =>
    x.kind === "paren"
      ? never(x.inner, t)
      : x.kind === "literal"
        ? x.lit !== "null"
        : t !== undefined &&
          t.kind !== "optional" &&
          absentableClaims(x, k.reading, k.locals).length === 0;
  return (
    (isLackable(e.left, e.right) && never(e.right, e.rightType)) ||
    (isLackable(e.right, e.left) && never(e.left, e.leftType))
  );
}

/** The claims that are there wherever `e` is true, read off its conjuncts.  A null test shows
 *  only that the token carries the claim: a role outside the catalogue passes one, and still
 *  counts as absent. */
function shownPresent(e: ExprIR, reading: ClaimReading): string[] {
  if (e.kind === "paren") return shownPresent(e.inner, reading);
  if (e.kind !== "binary") return [];
  if (e.op === "&&") return [...shownPresent(e.left, reading), ...shownPresent(e.right, reading)];
  const sides = [e.left, e.right];
  const claim = sides.find(isClaim);
  const other = sides.find((s) => s !== claim);
  if (claim === undefined || other?.kind !== "literal") return [];
  const isNull = other.lit === "null";
  const shows = isNull
    ? e.op === "!=" && asksAboutAbsence(reading.present(claim))
    : e.op === "==" && reading.shownBy(claim.member, other);
  return shows ? [claim.member] : [];
}

/** Definitely-true (`want`) or definitely-false (`!want`) as a two-valued
 *  predicate. */
function truth(e: ExprIR, want: boolean): ExprIR {
  if (e.kind === "paren") return truth(e.inner, want);
  if (e.kind === "unary" && e.op === "!") return truth(e.operand, !want);
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    const conj = (e.op === "&&") === want;
    const parts = [truth(e.left, want), truth(e.right, want)];
    return conj ? allOf(parts) : anyOf(parts);
  }
  const atom = want ? e : negate(e);
  const claims = claimsOf(e);
  if (claims.length === 0 || asksAboutAbsence(e)) return atom;
  return allOf([...claims.map((c) => present(c)), atom]);
}

/** A claim read — `currentUser.<claim>`. */
export type ClaimRead = Extract<ExprIR, { kind: "member" }>;

/** Is `n` a claim read, built-ins excluded? */
function isClaim(n: ExprIR): n is ClaimRead {
  return (
    n.kind === "member" &&
    n.receiver.kind === "ref" &&
    n.receiver.refKind === "current-user" &&
    n.member !== PRINCIPAL_IS_SYSTEM &&
    n.member !== PRINCIPAL_CAUSED_BY
  );
}

/** The distinct claims `e` reads, in first-read order. */
function claimsOf(e: ExprIR): Extract<ExprIR, { kind: "member" }>[] {
  const out: Extract<ExprIR, { kind: "member" }>[] = [];
  const seen = new Set<string>();
  walkExprDeep(e, (n) => {
    if (!isClaim(n) || seen.has(n.member)) return;
    seen.add(n.member);
    out.push(n);
  });
  return out;
}

/** `x == null` / `x != null` — a comparison that asks whether a value is
 *  absent, and so is never unknown. */
function asksAboutAbsence(e: ExprIR): boolean {
  const isNull = (x: ExprIR) => x.kind === "literal" && x.lit === "null";
  return (
    e.kind === "binary" && (e.op === "==" || e.op === "!=") && (isNull(e.left) || isNull(e.right))
  );
}

export function present(claim: ExprIR): ExprIR {
  return {
    kind: "binary",
    op: "!=",
    left: claim,
    right: { kind: "literal", lit: "null", value: "null" },
    leftType: claim.kind === "member" ? claim.memberType : BOOL,
    resultType: BOOL,
  } as ExprIR;
}

/** A principal substituted into a gate: `isSystem` as given and, with
 *  `claimsAbsent`, every presence test of an `authzTruth` result false (the
 *  system principal carries no claim).  Anything else stays as written. */
function substituteSystem(e: ExprIR, as: { isSystem: boolean; claimsAbsent: boolean }): ExprIR {
  const go = (x: ExprIR) => substituteSystem(x, as);
  if (e.kind === "paren") return paren(go(e.inner));
  if (e.kind === "unary" && e.op === "!") return notExpr(go(e.operand));
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    return { ...e, left: go(e.left), right: go(e.right) };
  }
  if (e.kind === "member" && isIsSystem(e)) return as.isSystem ? TRUE : FALSE;
  if (e.kind === "binary" && (e.op === "==" || e.op === "!=")) {
    const sys = [e.left, e.right].find(isIsSystem);
    const other = sys === e.left ? e.right : e.left;
    if (sys && other.kind === "literal" && other.lit === "bool") {
      const same = (other.value === "true") === as.isSystem;
      return same === (e.op === "==") ? TRUE : FALSE;
    }
    if (as.claimsAbsent && asksAboutAbsence(e) && claimsOf(e).length > 0) {
      return e.op === "!=" ? FALSE : TRUE;
    }
  }
  return e;
}

function isIsSystem(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.member === PRINCIPAL_IS_SYSTEM &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user"
  );
}

/** Constant-fold the boolean skeleton: true / false where it is decided,
 *  undefined where it still depends on something. */
export function foldConst(e: ExprIR): boolean | undefined {
  if (e.kind === "paren") return foldConst(e.inner);
  if (e.kind === "literal" && e.lit === "bool") return e.value === "true";
  if (e.kind === "unary" && e.op === "!") {
    const v = foldConst(e.operand);
    return v === undefined ? undefined : !v;
  }
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
    const l = foldConst(e.left);
    const r = foldConst(e.right);
    const dominant = e.op === "||";
    if (l === dominant || r === dominant) return dominant;
    if (l === !dominant && r === !dominant) return !dominant;
    return undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Expression builders.
// ---------------------------------------------------------------------------

function ownCreatorTerm(aggName: string, creatorType: TypeIR, idType: TypeIR): ExprIR {
  return {
    kind: "binary",
    op: "==",
    left: {
      kind: "member",
      receiver: { kind: "this" },
      member: OWN_CREATOR_FIELD,
      receiverType: { kind: "entity", name: aggName, declKind: "aggregate" },
      memberType: creatorType,
    },
    right: {
      kind: "member",
      receiver: { kind: "ref", name: "currentUser", refKind: "current-user", type: USER_SHAPE },
      member: "id",
      receiverType: USER_SHAPE,
      memberType: idType,
    },
    leftType: creatorType,
    rightType: idType,
    resultType: BOOL,
  };
}

function paren(e: ExprIR): ExprIR {
  return e.kind === "paren" ? e : { kind: "paren", inner: e };
}

function join(op: "&&" | "||", terms: readonly ExprIR[]): ExprIR {
  return terms.map(paren).reduce((left, right) => ({
    kind: "binary",
    op,
    left,
    right,
    leftType: BOOL,
    rightType: BOOL,
    resultType: BOOL,
  }));
}

/** `allOf`, reading an empty conjunction as true (a rung phase ⑦ refuses for
 *  its missing `when`). */
function allOfOrTrue(terms: readonly ExprIR[]): ExprIR {
  return terms.length === 0 ? TRUE : allOf(terms);
}

export function allOf(terms: readonly ExprIR[]): ExprIR {
  return terms.length === 1 ? terms[0]! : join("&&", terms);
}

export function anyOf(terms: readonly ExprIR[]): ExprIR {
  return terms.length === 1 ? terms[0]! : join("||", terms);
}

function notExpr(e: ExprIR): ExprIR {
  if (e.kind === "literal" && e.lit === "bool") return e.value === "true" ? FALSE : TRUE;
  return { kind: "unary", op: "!", operand: paren(e) };
}

/** `¬e` pushed down to its leaves, so a negated caller condition stays a
 *  combination of principal terms: `==` ↔ `!=`, De Morgan over `&&` / `||`,
 *  `!!e` = `e`.  Any other shape (phase ⑦ refuses it in a `when`) keeps a
 *  plain `!`. */
function negate(e: ExprIR): ExprIR {
  if (e.kind === "paren") return negate(e.inner);
  if (e.kind === "unary" && e.op === "!") return e.operand;
  if (e.kind === "literal" && e.lit === "bool")
    return { ...e, value: e.value === "true" ? "false" : "true" };
  if (e.kind === "binary") {
    if (e.op === "==") return { ...e, op: "!=" };
    if (e.op === "!=") return { ...e, op: "==" };
    if (e.op === "&&") return anyOf([negate(e.left), negate(e.right)]);
    if (e.op === "||") return allOf([negate(e.left), negate(e.right)]);
  }
  return { kind: "unary", op: "!", operand: paren(e) };
}
