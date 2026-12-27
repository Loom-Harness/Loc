import type { ThrowKindName } from "../../util/intrinsic-matchers.js";
import type { RepoOp } from "../../util/repository-contract.js";
import type { DurationUnit } from "../../util/temporal.js";
import type { Bypassing, BypassReadIR, KeyLookupIR } from "./context.js";
import type { DataSourceKind, LoomInterface } from "./deployment.js";
import type { OriginRef } from "./origin.js";
import type { StmtIR } from "./stmt.js";
import type { PrimitiveName, Sourced, TypeIR } from "./types.js";

// ---------------------------------------------------------------------------
// Expressions — fully resolved, every name has a kind tag.
// ---------------------------------------------------------------------------

export type LiteralKind = "string" | "int" | "long" | "decimal" | "money" | "bool" | "null" | "now";

/**
 * Per-primitive style entries, lowered from `style: { padding: "…" }` on a
 * walker-primitive call.  An ordered list (not a record), so source order
 * survives to the emitters; keys are CSS property names as written, values any
 * `ExprIR`.
 */
export type StyleIR = { entries: Array<{ key: string; value: ExprIR }> };

export type RefKind =
  | "param"
  | "let"
  | "lambda"
  | "this-prop" // entity field (private _name with public getter)
  | "this-vo-prop" // value-object public readonly field
  | "this-derived"
  | "helper-fn"
  | "workflow-fn" // a bare reference to a workflow's own `function` helper (rendered as the scoped name)
  | "enum-value"
  | "current-user" // magic identifier — system's `user` block shape
  | "resource" // ambient resource handle — `files`, `jobs`, …
  | "store-field" // a `<Store>.<field>` read from a page/component/store body (Stage 5)
  | "match-binding" // the narrowed variant binding of a variant-`match` arm (variant-match.md)
  | "row" // the quantified row of an `exists <Agg> as <row> where …` (typed `entity{<Agg>}`)
  | "persisted" // `persisted` in a save-time precondition: the row as stored (typed `entity{<Agg>}`)
  | "command" // `command` in an `observe` body: the invocation the write runs in (`src/util/observe-ambient.ts`)
  | "served" // `served` in a read observer's body: the row an answer serves (`src/util/observe-ambient.ts`)
  | "principal-copy" // `currentUser.copy` in an `observe` body: the copy of the caller, json or null
  | "unknown";

export type CallKind =
  | "function" // calls a `function` declared in scope
  | "workflow-fn" // calls a workflow's own `function` helper — emitted as a per-workflow-scoped module helper
  | "value-object-ctor" // calls a value-object constructor
  | "private-operation" // calls a private operation
  | "resource-op" // a verb call on an ambient resource handle
  | "remote-api-op" // a TYPED call on an in-system api-bound resource (M-T4.8)
  | "page-api-op" // a TYPED call on an api declaration from a page/component body (`SalesApi.shipOrder(…)`)
  | "repo-read" // a read-only repository query in a `reading` domain-service body (domain-services.md rev. 4)
  | "domain-service" // a member call on a `domainService` (domain-services.md)
  | "port-op" // an operation on a `port`, the port as receiver (`PaymentGateway.charge(…)`)
  | "action" // a bare call to a SIBLING page/component `action` (Proposal A Stage 1)
  | "store-action" // a `<Store>.<action>(…)` call from a page/component/store body (Stage 5)
  | "free"; // unresolved free call

export type BinOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "<"
  | "<="
  | ">"
  | ">="
  | "=="
  | "!="
  | "&&"
  | "||";

/**
 * The discriminated policy decision carried by an `authz-filter` `ExprIR`
 * node.  Each backend's filter translator switches over `kind` with
 * TypeScript exhaustiveness, so adding a variant is a `tsc` error at every
 * render site rather than a silent authorization bypass.
 *
 *  - `deny` — the always-false carve-out (`deny [write] on <Agg>`,
 *    deny-wins).  Principal-FREE: it routes to each
 *    backend's STATIC filter path (no ambient-principal parameter), which is
 *    what keeps a denied aggregate's read/write seam free of the unused-param
 *    trap.  Every backend renders it to its native always-false fragment
 *    (Drizzle `and(isNull, isNotNull)` / EF `false` / JPQL `1 = 0` /
 *    `cb.disjunction()` / SQLAlchemy contradiction / Ecto `fragment("false")`).
 */
export type AuthzFilterKind = { kind: "deny" };

export type ExprIR =
  // `origin`: where an unknown-permission sentinel was written (reported per use).
  (
    | { kind: "literal"; lit: LiteralKind; value: string; origin?: OriginRef }
    | { kind: "this" }
    | { kind: "id" }
    | ({
        kind: "ref";
        name: string;
        type?: TypeIR;
      } & RefTarget)
    | {
        kind: "member";
        receiver: ExprIR;
        member: string;
        receiverType: TypeIR;
        memberType: TypeIR;
      }
    | ({
        kind: "method-call";
        receiver: ExprIR;
        member: string;
        args: ExprIR[];
        receiverType: TypeIR;
        isCollectionOp: boolean;
        /** Set when `member` is a recognised test-assertion matcher (`toBe`/`toHaveText`/…):
         *  each backend lowers it to its native test library, and switches on this flag
         *  rather than re-recognising names. */
        isIntrinsicMatcher?: boolean;
        /** `toThrow(precondition)` / `toThrow(invariant)` — the failure RUNG the
         *  matcher pins, from the grammar's `ThrowKind` slot (both words are hard
         *  keywords, so it is no `args[0]`).  `expectStmtIR` moves it onto the
         *  `expect-throws` node; no other consumer sees it on a method-call. */
        throwKind?: ThrowKindName;
      } & CallShape &
        /** A context integration test's widened by-id read
         *  (`let o = Order.find(id) ignoring …`): `member` names the read's own
         *  method (`bypassReadMethodName`), which enrichment synthesises on the
         *  aggregate's repository from this source and stance. */
        Pick<KeyedRead, "bypassRead">)
    | ({
        kind: "call";
        name: string;
        args: ExprIR[];
        /** Per-primitive `style:` escape hatch.  Populated by lowering
         *  when the source supplied a `style: { … }` named arg on a
         *  walker-primitive call (`Container { style: { background: "red" }, ... }`).
         *  The named arg is hoisted out of `args`/`argNames` into this
         *  field.  React emits `style={{...}}`; Phoenix emits `style="..."`.
         *  `entries` is a list, so their order survives. */
        style?: StyleIR;
        /** Set on the construction `Money.zero(c)` lowers to, for the frozen-target
         *  refusal (`moneyFoldUses`); it renders as any construction. */
        moneyZero?: true;
        /** Set on the construction `x with { … }` lowers to, for the same refusal. */
        withCopy?: true;
        /** Set on `snapshot(row)` / `changes(a, b)` (`src/util/snapshot-names.ts`):
         *  the aggregate whose snapshot record the call builds or compares.  The
         *  record's members and the call's rendering come from the plan
         *  (`src/ir/plan/snapshot.ts`); the call itself keeps `callKind: "free"`. */
        stdlibSnapshot?: { fn: "snapshot" | "changes"; aggregate: string };
      } & CallShape &
        CallTarget)
    | {
        /** A bare reference to a named page/component `action` in
         *  handler-arg position (`onSubmit: next`, `rowAction: add`) — the
         *  named-action analogue of an inline handler lambda (Proposal A
         *  Stage 1).  Fully resolved at lowering time: `actionName` is the
         *  declared action; `paramType` is its single declared payload param
         *  type (undefined ⇒ nullary action).  Backends and the validator
         *  read these directly — they never re-resolve the name.  The walker
         *  binds the hoisted handler (whose name derives from `actionName`)
         *  instead of emitting an inline arrow. */
        kind: "action-ref";
        actionName: string;
        paramType?: TypeIR;
        /** The arguments of `onClick: ship(row.id)`: the action runs with these when the control
         *  fires, evaluated where the control stands (a row binding is in scope there). */
        callArgs?: ExprIR[];
        /** Set when the handler reference is a bare STORE action (`onClick:
         *  Cart.clear`) rather than a sibling page/component action — the store
         *  analogue of a page `action-ref`.  Backends bind it through the store
         *  seam (record the use, reference the shell-bound store-action local)
         *  instead of the page-action handler.  Absent for a page action. */
        /** The store action awaits (`awaitingStoreActions`), so a client binds
         *  its own hook.  Set in the frontend contract. */
        awaits?: true;
        /** The store of a store action. */
        storeName?: string;
      }
    | {
        kind: "lambda";
        param: string;
        /** Single-expression form: `x => expr`.  Mutually exclusive with
         *  `block`.  Existing v22 lambdas always populate this. */
        body?: ExprIR;
        /** Block-body form: `x => { stmt; stmt; … }`.
         *  Reuses the existing `StmtIR` rule so `let`, `:=`, calls,
         *  emits, etc. are admissible.  React emitter lowers
         *  state mutations against `state {}` fields to `setX(...)`. */
        block?: StmtIR[];
      }
    | {
        kind: "new";
        partName: string;
        fields: { name: string; value: ExprIR }[];
        /** True when the constructed part is NESTED — contained by a sibling part,
         *  not the aggregate root (`Order → Shipment → Label`, a `new Label`).
         *  Its parent (the enclosing part) has no id at construction time, so
         *  backends OMIT the construction-time `parentId`: the FK is stamped from
         *  tree position on save and set from the DB row on hydrate.  Absent /
         *  false for a root-level part (`new Shipment`), which keeps passing the
         *  ambient `this` id — byte-identical. */
        nested?: boolean;
      }
    | {
        kind: "object";
        fields: { name: string; value: ExprIR }[];
        /** The optional fields a constructed `command` leaves out: they stay absent (a partial
         *  update keeps their stored value), not `null`.  A typed record declares them. */
        absent?: { name: string; type: TypeIR }[];
        withCopy?: true;
      }
    | {
        /** Bracketed list literal — `[expr, expr, ...]`.  Produced by
         *  `ListLit` AST nodes; consumers that admit a list shape
         *  (e.g. `Grid { cols: [3, 2, 1] }`) inspect `elements` directly.
         *  No element-type unification happens at lowering — heterogeneous
         *  element types are admissible at the IR level; per-use-site
         *  validators decide whether to flag them. */
        kind: "list";
        elements: ExprIR[];
        /** The element type of an EMPTY literal (`[]`) when its position fixes
         *  one — a ternary branch whose other branch is a typed list.  A
         *  nominally typed target cannot infer it from `[]` alone (java's
         *  `List.of()` is `List<Object>` in a `var`'s conditional). */
        elementType?: TypeIR;
      }
    /**
     * Authorization / tenancy filter sentinel (M-T9.9).  A synthesized,
     * never-parsed predicate that carries a DISCRIMINATED policy decision
     * (`filter.kind`) instead of riding the IR as an ordinary `method-call`
     * marker (the pre-M-T9.9 `__loomDeny__` / `__loomDeepScope__` encoding).
     *
     * The decision is made ONCE in enrichment (deep/global/deny — see
     * `src/ir/enrich/enrichments.ts`) and every backend's query-filter
     * translator only RENDERS the pre-built node to its native fragment
     * (Drizzle contradiction, EF `false`, JPQL `1 = 0`, Ecto `fragment("false")`,
     * …).  Making it a first-class `ExprIR.kind` — rather than a `method-call`
     * every backend already handles — is the safety payoff: a backend that
     * omits a filter arm cannot fall through to the generic expression
     * dispatcher and emit a silent authorization bypass.  Instead the shared
     * dispatcher THROWS on it (like `action-ref`), the queryable-subset gate
     * and child-walker force an explicit arm, and each backend switches on
     * `filter.kind` with TypeScript exhaustiveness so a future `AuthzFilterKind`
     * becomes a `tsc` error at every render site.
     *
     * Never reaches a domain-logic expression position — it lives ONLY in an
     * aggregate's `contextFilters` / `writeScopeFilter`, special-cased by the
     * filter translators BEFORE the generic dispatch.  Build/inspect it through
     * `src/ir/util/tenant-stance.ts` (`buildDenyFilter` / `isDenyFilter`).
     */
    | {
        kind: "authz-filter";
        /** The discriminated policy decision this sentinel encodes. */
        filter: AuthzFilterKind;
        /** Name of the aggregate the filter guards.  Backends key the row's
         *  table/alias off their render context, not this — it is carried for
         *  provenance / debugging. */
        aggregate: string;
      }
    /**
     * Existential quantifier over another aggregate's rows —
     * `exists CategoryShare as s where s.category == this.id`.  Typed `bool`.
     *
     * `aggregate` names an aggregate of the SAME bounded context (it shares the
     * enclosing row's database; `loom.exists-cross-context` refuses another
     * context's).  Inside `where`, `binding` resolves to a `ref` with
     * `refKind: "row"` typed `entity{<aggregate>}`, so `s.category` is an
     * ordinary `member`; `this` / bare fields still name the ENCLOSING row, and
     * params / `currentUser` stay in scope.
     *
     * A query predicate only: every backend renders it as a correlated
     * `EXISTS (SELECT 1 FROM <aggregate's table> WHERE <where> AND <the
     * aggregate's own read scope>)`.  The quantified aggregate's read scope —
     * tenant floor, capability filters, deny — always applies inside the
     * subquery, so an `exists` never sees a row its caller could not read.
     *
     * `for write` (`forWrite`) quantifies over the rows the caller may WRITE:
     * the aggregate's write scope (`writeScopeFilter`) is ANDed on top of its
     * read scope, exactly as an instance mutation's command load applies both.
     *
     * In an in-app position (a `requires` gate, an operation `when`) there is no
     * enclosing query, so enrichment derives `read`: a synthesized single-row
     * find on the quantified aggregate's repository whose filter is `where` with
     * the row as `this` and every row-free subterm lifted into a parameter.  The
     * find applies the read scope like any read, so both positions see the same
     * rows; the gate calls it with `args` and tests for a row.
     */
    | {
        kind: "exists";
        aggregate: string;
        binding: string;
        where: ExprIR;
        forWrite?: true;
        read?: ExistsReadIR;
        /** Capabilities whose filters the quantified read drops, as a read's
         *  `ignoring` does.  Written only by derivation: the registry's member
         *  read looks for the caller's membership in every tenant, past the
         *  membership's tenant floor. */
        ignoring?: readonly string[];
      }
    | {
        kind: "paren";
        inner: ExprIR;
        /** The conjunction of gates a permission query `can o.op()` lowers to:
         *  the one place the query's target survives lowering.  `row` is the local
         *  holding the row, absent for a lambda's parameter: the operation loads
         *  that row through the write scope, which no gate states. */
        can?: { readonly aggName: string; readonly op: string; readonly row?: string };
        /** Written `exposed(…)`: the author accepts that a masked value inside
         *  leaves by this exit.  Read by the label flow only
         *  (`src/ir/enrich/mask-flow.ts`); every target renders the grouping. */
        exposed?: true;
      }
    | { kind: "unary"; op: "-" | "!"; operand: ExprIR }
    /**
     * `left ?? fallback` — `left` when it is present, else `fallback`.  `left`
     * is evaluated exactly once and `fallback` only when `left` is absent; a
     * chain `a ?? b ?? c` nests in the fallback.  `leftType` is the (optional)
     * type of `left`, as written.
     */
    | { kind: "coalesce"; left: ExprIR; fallback: ExprIR; leftType: TypeIR }
    | {
        kind: "binary";
        op: BinOp;
        left: ExprIR;
        right: ExprIR;
        /** Type of the left operand, populated during lowering when
         *  available.  Backends use this to dispatch operator rendering —
         *  e.g. Phoenix emits `Decimal.add(l, r)` for money operands,
         *  TS emits `l.plus(r)` against a decimal.js Decimal — without
         *  re-running expression-type inference.  Synthetic binary nodes
         *  (built by walker-primitive-expander, etc.) may leave this
         *  undefined; those paths only need operand-blind operator
         *  rendering. */
        leftType?: TypeIR;
        /** Type of the RIGHT operand — same population policy as `leftType`.
         *  Needed alongside `leftType` to distinguish an integer division that
         *  widened to `decimal` (`int / int` — both operands integral, cast both)
         *  from an already-fractional mixed division (`int / decimal` — the
         *  decimal operand must NOT be re-wrapped). */
        rightType?: TypeIR;
        /** Type of the binary expression as a whole — comparison/logical
         *  ops are `bool`; arithmetic ops follow the type-system's
         *  closed-money and numeric-widening rules.  Same population
         *  policy as `leftType`. */
        resultType?: TypeIR;
      }
    | { kind: "ternary"; cond: ExprIR; then: ExprIR; otherwise: ExprIR }
    /**
     * Explicit primitive conversion — `<target>(<value>)`.  Source-
     * level form: `string(age)`, `money(decimalField)`,
     * `decimal(moneyValue)`.  Distinct from the `money("…")` LITERAL
     * form, which shares the `PrimitiveConversion` AST node but lowers
     * to `lit("money", …)` (see `src/language/money-literal.ts`); this
     * is for converting a TYPED VALUE between primitives.
     *
     * `from` carries the source operand's inferred primitive type so
     * backends can dispatch the right emit form per (from, target)
     * pair (TS `String(x)` vs `x.toString()`, .NET `(decimal)x` vs
     * `x` no-op, Phoenix `to_string(x)` vs `Decimal.to_string(x)`).
     * Populated by lowering — may be `undefined` if the source's type
     * couldn't be inferred (broken upstream; validator will already be
     * reporting it).
     */
    | {
        kind: "convert";
        target: PrimitiveName;
        from: PrimitiveName | undefined;
        value: ExprIR;
      }
    /**
     * Duration constructor (A5 temporal, https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/stdlib.md) —
     * `days(n)` / `hours(n)` / `minutes(n)`.  Parsed as an ordinary free
     * call; lowered to this node ONLY when the name did not resolve to any
     * user declaration (a user `function days(...)` shadows the builtin and
     * lowers to a plain `call`).  `amount` is int-typed (validated by
     * `loom.duration-arity` / `loom.duration-arg-type`); the node's type is
     * `{ kind: "primitive", name: "duration" }`.  Every unit is ABSOLUTE
     * (fixed millisecond width), which is what lets every backend render the
     * absolute-milliseconds path uniformly; calendar-relative offsets
     * (`months`, `years`) are deliberately not part of `duration`.
     */
    | {
        kind: "duration";
        unit: DurationUnit;
        amount: ExprIR;
      }
    /**
     * i18n ICU format suffix on an interpolation hole (M-T1.11, i18n.md) — a
     * TRANSPARENT wrapper around a template hole's expression that carries the
     * raw ICU format text (`", number, ::currency/USD"`, leading comma + spaces
     * preserved).  Created by `lowerTemplateString` ONLY when the source hole
     * spelled a `, format` suffix (`` `Total: {order.total, number,
     * ::currency/USD}` ``); a format-less hole gets NO wrapper.
     *
     * INERT on the raw path: every backend + Feliz/Flutter/HEEx renders it as
     * exactly `inner` (the string-converted concat operand) — the format is
     * DROPPED, so a formatted template emits byte-identical to a format-less one.
     * The format only comes alive on the four JS/TS frontends' i18n runtime,
     * where `icuFromConcat` (src/generator/_walker/i18n-extract.ts) splices the
     * suffix into the emitted ICU message and `intl-messageformat`
     * locale-formats the value at runtime.  `inner` is the concat operand (the
     * `convert`/`.display` string-coercion), which the extractor peels back to
     * the raw value for the runtime `values` object.
     */
    | {
        kind: "i18nFormat";
        inner: ExprIR;
        /** Raw ICU suffix incl. the leading comma, e.g. `", number, ::currency/USD"`. */
        format: string;
      }
    /**
     * The translated text a user sees for a model element — the lowered
     * `label(Task)` / `plural(Task)` / `label(Task.title)` / `label(Status.Draft)`
     * intrinsic (i18n identity keys).  `key` is the context-qualified identity key
     * (`Projects.Task.name.other`) and `defaultText` its English default
     * (`"Tasks"`), both built by `src/util/model-text-key.ts`.
     *
     * UI-only: the validator (`loom.model-text-outside-ui`) keeps it out of every
     * domain-logic position, so the backend `ExprTarget`s never see one.  A
     * frontend renders it as a call into its translation runtime
     * (`t(key, defaultText)`), or as the bare default when the UI has no runtime.
     */
    | {
        kind: "modelText";
        key: string;
        defaultText: string;
      }
    /**
     * Predicate-arms expression — first arm whose
     * `cond` evaluates to `true` returns its `value`; if no arm
     * matches, `otherwise` (when present) is the fallthrough.  Lives
     * in the expression engine so it can appear anywhere an expression
     * is allowed (page bodies, `derived` properties,
     * filter lambdas, function bodies).  Validator may warn
     * on non-exhaustive matches that lack `otherwise`.
     */
    | ({
        kind: "match";
        /**
         * Boolean-form arms (`match { cond => value }`).  Present for the
         * predicate-arms form; empty for the variant form.
         */
        arms: { cond: ExprIR; value: ExprIR }[];
        otherwise?: ExprIR;
        /**
         * Variant-match scrutinee (variant-match.md) — the `or`-union value
         * being discriminated.  `undefined` for the boolean form.  Lowered
         * to a `ref` ExprIR (the v1 constraint restricts it to a simple
         * ref / let-bound name, so it is side-effect-free and may be read
         * once by every arm).  `subjectType` is its resolved union TypeIR,
         * carried so backends never re-resolve the variant set.
         */
        subject?: ExprIR;
        /**
         * Variant-form arms.  Each names a union variant by its resolved
         * `varType` TypeIR (the wire tag is `variantTag(varType)` — derived,
         * not stored), optionally binds the narrowed variant value to
         * `binding`, and returns `value`.  Inside `value`, a reference to
         * `binding` lowers to a `ref` with `refKind: "match-binding"` typed
         * at `varType` (the if-let / lambda-param narrowing analog), so
         * member reads on it resolve with full receiver/member types.
         * Empty for the boolean form.
         */
        variantArms: ({
          varType: TypeIR;
          value: ExprIR;
        } & VariantArmBinding)[];
      } & VariantSubject)
  ) &
    Sourced;

/** The resolved scrutinee of a variant `match` — shared by the `match`
 *  ExprIR and the two `variant-match` statements (domain and workflow). */
export interface VariantSubject {
  /** Resolved type of the subject — an `or`-union (the variant set), or
   *  `T?`.  Absent on the boolean `match` form, which has no subject. */
  subjectType?: TypeIR;
  /**
   * Runtime carrier shape of the variant subject.  `"absence"` when the
   * subject is `T?` or the result of a repository **union find** — those are
   * validator-constrained to the absence shape (`Agg or <error>` /
   * `Agg option`, payloads.md §Union finds) and their runtime value is
   * the bare aggregate-or-absent (`Project | null` / `Project?` /
   * `record | nil`), never the tagged wire carrier.  Backends must
   * render the match as a presence check (success arm on present,
   * error/`none` arm on absent), not a discriminator probe.  Stamped at
   * lowering (the only layer that knows the subject's find origin);
   * absent means the subject is a genuinely tagged union value
   * (operation returns, payload values).
   */
  subjectShape?: "absence";
}

/** One variant arm's binding — shared by every variant-match arm. */
export interface VariantArmBinding {
  /** The name the narrowed variant value is bound to; absent when the arm
   *  binds nothing (`V => …`). */
  binding?: string;
  /** True when this variant is an `error` payload.  Most backends tag
   *  every variant uniformly by `type` and ignore this, but the Elixir
   *  vanilla backend represents a union result as an asymmetric tagged
   *  tuple — `{:ok, value}` for the success variant vs `{:error, tag,
   *  fields}` for an error — so its `case` clause shape depends on it.
   *  Derived at lowering from the enclosing context's payload kinds
   *  (the generators have no context to re-derive it).  Absent on an arm
   *  lowering could not classify (a non-union subject). */
  isError?: boolean;
  /** The `Ok => …` arm: success of an operation that answers nothing.  It names
   *  no type (`varType` is `none`) and binds no value. */
  ok?: true;
}

/** The fields the two call arms (`method-call`, `call`) share. */
export interface CallShape {
  /** Optional parallel array: `argNames[i]` is the source-side `name:`
   *  prefix for `args[i]`, or `undefined` for a positional argument.
   *  Present iff at least one arg was written with a name; absent for a
   *  fully-positional call (the vast majority). */
  argNames?: (string | undefined)[];
  /** `await`-marked (async-actions-and-effects.md Stage 2) — set when the
   *  call was written as a `match await <call>()` subject.  The validator
   *  accepts such a call as the handled form of a mutating command
   *  (`loom.missing-effect-marker`); the walkers find the awaited operation
   *  from the `variant-match` subject itself. */
  awaited?: boolean;
  /** The call's result type: the callee's declared `: T` (a `function`'s /
   *  operation's / domain-service operation's, a value-object constructor's
   *  VO), or what the typing pass resolved for a method call.  An IR
   *  consumer cannot re-derive it (the callee's declaration is not on the
   *  node), and a reduction over a call-bodied lambda
   *  (`xs.sum(x => Pricing.points(x))`) must know it is decimal to pick the
   *  decimal fold.  Absent when the callee declares none or the pass left it
   *  unknown — never a placeholder. */
  resultType?: TypeIR;
}

/** The source of a single-row repository read that does not run a shared
 *  retrieval: a natural-key lookup or a widened (`ignoring …`) read.  Each
 *  names the repository method enrichment synthesises; absent on every other
 *  read. */
export interface KeyedRead {
  /** A natural-key read's tuple + `ignoring` stance (`Repo.getBy(…)` /
   *  `Repo.findBy(…)`); the read runs the method `keyLookupMethodName`
   *  names. */
  key?: KeyLookupIR;
  /** A widened single-row read (`Repo.find(<Criterion>) ignoring …` /
   *  `Repo.find(id) ignoring …`): the source and stance of the read's own
   *  method (`synthesizeBypassReadFinds`).  Such a read runs no shared
   *  retrieval. */
  bypassRead?: BypassReadIR;
}

/** The source of a repository read — the shared synthetic retrieval a
 *  criterion read runs, or a {@link KeyedRead}.  Shared by the workflow
 *  `repo-let` statement and the domain-service `repo-read` call. */
export interface RepoReadSource extends KeyedRead {
  /** The retrieval a criterion / retrieval read runs against: the
   *  synthesized `findAllBy<Criterion>` (`synthesizeFindAllRetrievals`) for
   *  a criterion read, the referenced retrieval for a `run`.  Absent for a
   *  read called by name (a declared find, a by-id load, the whole
   *  collection) and for a {@link KeyedRead}. */
  retrievalName?: string;
  /** The criterion a criterion read filters by — drives enrichment's
   *  synthesis of the `retrievalName` retrieval.  Absent for a retrieval
   *  run and a read called by name. */
  synthCriterion?: { name: string };
}

// Convenience constructors used by the lowering layer.

/** What a `call` expression resolves to, keyed on `callKind`: each kind
 *  carries exactly the resolved payload its backends render from, and a
 *  payload exists only on its own kind. */
/** What a `ref` names, keyed on `refKind`: a kind that needs resolved facts
 *  to render carries them as required fields, and no other kind has them. */
export type RefTarget =
  | {
      refKind: Exclude<RefKind, "enum-value" | "resource" | "store-field" | "workflow-fn">;
    }
  | {
      refKind: "enum-value";
      /** The enum declaring the value. */
      enumName: string;
      /** Set when MORE THAN ONE enum in scope declares this value name (`enum OrderStatus { Draft,
       *  ... }` + `enum InvoiceStatus { Draft, ... }`). Holds every candidate enum name in
       *  resolution order; `enumName` carries the provisional first-wins pick so nothing downstream
       *  sees an unqualified value.
       *
       *  Lowering resolves the ambiguity CONTEXTUALLY -- `lowerExprInContext`
       *  (field / param default, `:=` RHS, `emit` field) and the binary-chain
       *  cross-typing in `lower-expr.ts` retarget the ref to the enum the SITE
       *  expects and clear this field.  A ref that still carries candidates
       *  when it reaches phase (7) had no contextual type at all, and
       *  `loom.ambiguous-enum-value` reports it rather than letting the
       *  first-declared enum win silently (F-022).  Backends never see it: the
       *  IR is resolved, or the build failed. */
      enumCandidates?: readonly string[];
    }
  | {
      refKind: "resource";
      /** The resource's declared name and infra kind, so a `.verb(...)` call on it can lower to a
       *  `resource-op` without re-resolving. */
      resourceName: string;
      resourceKind: DataSourceKind;
      /** Set when the resource binds an in-system `api` — a `.op(...)` call on it resolves
       *  against that api's derived operation set, not the closed per-kind verb registry. */
      resourceApiName?: string;
    }
  | {
      refKind: "store-field";
      /** The declaring store's name, so a `<Store>.<field>` read renders against the right store
       *  module without re-resolving the receiver (Stage 5). `name` is the field; `type` its
       *  declared type. */
      storeName: string;
    }
  | {
      refKind: "workflow-fn";
      /** The enclosing workflow's name, so a bare reference renders the scoped helper name
       *  `<wf><fn>` (workflows share a file, so helpers are namespaced by workflow). */
      wfScope: string;
    };

export type CallTarget =
  | { callKind: "function" | "value-object-ctor" | "action" | "free" }
  | {
      callKind: "workflow-fn";
      /** The enclosing workflow's name. A workflow `function` is emitted as a per-workflow-scoped
       *  module helper (a workflow body is not a class), so backends render the call as the scoped,
       *  per-backend-cased name `<wf><fn>(args)`. */
      wfScope: string;
    }
  | {
      callKind: "private-operation";
      /** The resolved privacy of the target sibling operation. An operation self-call lowers to
       *  `private-operation` regardless of the operation's actual `private` modifier, so backends
       *  that name public vs private operations differently (Python: `def reserve` vs `def
       *  _reserve`) must know which one the def-site emitted. A `function` call carries none:
       *  functions are always private. */
      targetPrivate: boolean;
    }
  | {
      callKind: "resource-op";
      /** The resolved resource binding, verb, the capability it requires, and the access interface
       *  (default from `EnrichedSystemIR.resourceInterfaces`, with per-verb override). The bound
       *  `ResourceAdapter.emitOperation` renders the call. */
      resourceOp: {
        resourceName: string;
        resourceKind: DataSourceKind;
        verb: string;
        capability: string;
        interface?: LoomInterface;
        /** Set when the resource is an `api` bound to an IN-SYSTEM api (M-T4.8).
         *  Such a resource has no raw-verb vocabulary — its calls lower to
         *  `remote-api-op` — so a resource-op carrying this is always refused
         *  (`loom.resource-verb-invalid#api-bound`); no renderer reads it. */
        boundApi?: string;
      };
    }
  | {
      callKind: "remote-api-op";
      /** A typed call on a resource that binds an in-system `api`. Fully resolved at lowering: the
       *  caller's emitter needs no knowledge of how the CALLEE mounts its routers, because `path`
       *  is already absolute and the parameter locations are decided. `errorStatuses` is what lets
       *  a client type its failure union instead of collapsing every non-2xx into a throw. */
      remoteApiOp: {
        /** The binding resource — names the `<RESOURCE>_URL` env seam. */
        resourceName: string;
        apiName: string;
        /** `ApiOperationIR.id` — the cross-backend operation identity. */
        operationId: string;
        method: string;
        /** Absolute wire path, `API_BASE_PATH` included (`/api/orders/{id}`). */
        path: string;
        /** The callee's declared parameters, in call-argument order.  `type` is
         *  carried, not just the name/location, because a backend whose id
         *  representation is not a string (.NET's `readonly record struct`)
         *  has to coerce an id argument at the CALL SITE, and it must decide
         *  that from the same source the client's parameter type is derived
         *  from — otherwise the two can disagree silently. */
        params: readonly {
          name: string;
          location: "path" | "query" | "body";
          type: TypeIR;
        }[];
        errorStatuses: readonly number[];
        /** A `create`: the call answers the `{ id }` envelope (RS-13). */
        answersId?: true;
      };
    }
  | {
      callKind: "page-api-op";
      /** A call a page or component body makes on an api declaration, by the operation's id.  The
       *  operation is resolved against the api's derived operation set at lowering, so a backend or
       *  frontend emitter renders it without re-resolving the receiver.  `params` are in the
       *  operation's declared order; the call's `args` bind to them by `argNames`. */
      pageApiOp: {
        apiName: string;
        /** `ApiOperationIR.id`. */
        operationId: string;
        method: string;
        /** Absolute wire path, `API_BASE_PATH` included. */
        path: string;
        params: readonly {
          name: string;
          location: "path" | "query" | "body";
          type: TypeIR;
          /** The slot's name on the wire: the field's own, or the one an
           *  explicit route's binding gives it (`text: query "q"`). */
          wire: string;
        }[];
        errorStatuses: readonly number[];
        /** A link to a link-only route in a ui with a tenant switcher: the URL
         *  carries the tab's tenant (`src/ir/plan/link-tenant.ts`).  Set in the
         *  frontend contract. */
        tenantLink?: true;
        /** On the subject of a `match await`: the request the route parses and
         *  what it answers (`awaitedWrite`, `src/ir/plan/awaited-result.ts`).
         *  Set in the frontend contract. */
        sent?: PageApiSent;
        /** The operation's kind (`ApiOperationIR.kind`): a read (`getById`, `find`) or a write. */
        kind: "create" | "getById" | "destroy" | "operation" | "gateProbe" | "find" | "route";
        /** The aggregate the operation belongs to; empty for an explicit `route`. */
        aggregate: string;
        /** Its name on the aggregate: `create`, `byId`, `delete`, its own, or the find's (`all`: the list). */
        verb: string;
        /** The workflow a `route` operand starts (`WorkflowForm { SalesApi.startShip }`). */
        startsWorkflow?: string;
        /** What an explicit `route` answers: its handler's return type.  Absent on every other kind. */
        responseType?: TypeIR;
        /** NAMED, not called (`OperationForm { SalesApi.shipOrder }`): the form supplies the args. */
        bare?: true;
        /** A `find` answering one page: the call also takes `pagingControls` (`ir/plan/page-calls.ts`). */
        paged?: true;
      };
    }
  | {
      callKind: "domain-service";
      /** The resolved `domainService` name (domain-services.md) and the operation invoked.
       *  Structured (not overloaded onto flat `name`) so backends render the call without
       *  re-resolving the receiver. */
      serviceRef: { service: string; op: string };
    }
  | {
      callKind: "port-op";
      /** The resolved port, its context, the operation invoked and whether it is a `read` or an
       *  `effect` (target-language.md §10).  Backends render the call against the bound adapter
       *  without re-resolving the receiver. */
      portRef: PortRefIR;
    }
  | {
      callKind: "repo-read";
      /** A read-only repository query (domain-services.md rev. 4, the `reading` tier) in a
       *  domain-service operation body (`Accounts.byHolder(h)` / `Repo.find/findAll/run`). Fully
       *  resolved at lowering time: `repo` is the repository name, `aggregate` its target
       *  aggregate, `method` the find / retrieval method to render against the generated
       *  repository, and `op` what the read does. Backends render a real call into the generated
       *  repository without re-recognising the AST. Its `ignoring` stance is set on a widened list
       *  read (`all(<Ref>) ignoring …`): `retrievalName` then names the read's own retrieval
       *  (`widenedRetrievalName`), which enrichment derives with this stance on it. */
      repoRead: {
        repo: string;
        aggregate: string;
        method: string;
        /** What the read does (`util/repository-contract.ts`): `load` /
         *  `load-optional` by id, `select-one` / `select-many` over a criterion
         *  or retrieval (or the whole collection), or an `unknown-read`
         *  (a name no verb spells — refused).
         *  Backends dispatch on it, never on `method`. */
        op: Exclude<RepoOp, "remove">;
      } & RepoReadSource &
        Bypassing;
    }
  | {
      callKind: "store-action";
      /** The resolved store + action a `<Store>.<action>(…)` call dispatches to. Structured (not
       *  overloaded onto flat `name`) so backends bind the store action without re-resolving the
       *  receiver. `name` mirrors `storeAction.action`. */
      storeAction: {
        store: string;
        action: string;
        /** The action awaits (`awaitingStoreActions`), so a client binds its own
         *  hook.  Set in the frontend contract. */
        awaits?: true;
      };
    };

export const lit = (kind: LiteralKind, value: string): ExprIR => ({
  kind: "literal",
  lit: kind,
  value,
});

/** The repository read behind an in-app `exists` (see `ExprIR` `exists`). */
export interface ExistsReadIR {
  /** The quantified aggregate's repository. */
  repository: string;
  /** The synthesized find on it (`synthesized`, `takeFirst`, `T?`). */
  find: string;
  /** One argument per find parameter, in the gate's own scope. */
  args: ExprIR[];
}

/** A resolved call target on a `port`: the declaring context, the port, the operation, and
 *  whether the operation is a `read` (no outside effect) or an `effect`. */
export interface PortRefIR {
  context: string;
  port: string;
  op: string;
  kind: "read" | "effect";
}

/** An awaited write's request and answer, as a client sends and reads them. */
export interface PageApiSent {
  /** The context whose names the request and the answer use. */
  context: string;
  params: readonly {
    name: string;
    location: "path" | "query" | "body";
    type: TypeIR;
    wire: string;
  }[];
  /** What the route answers; absent when it answers nothing. */
  answer?: TypeIR;
  /** The answer crosses as `{ id }`. */
  idObject?: true;
  /** The write is guarded by the row version the client read (`If-Match`). */
  ifMatch?: true;
}
