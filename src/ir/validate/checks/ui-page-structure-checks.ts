// -------------------------------------------------------------------------
// Page-routing / page-reference / scaffold-filter-param checks:
// `loom.instance-effect-needs-route-id`, `loom.unknown-page-element`,
// `loom.slot-outside-component`, `loom.sub-primitive-misplaced`,
// unresolved page refs, scaffold filter params, and async/variant-match
// effect argument checks.  Split out of ui-checks.ts by packet 2.6
// (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  camelId,
  listCallName,
  opCreate,
  opDestroy,
  opGetById,
  opOperation,
} from "../../../util/openapi-ids.js";
import {
  isWalkerPrimitive,
  WALKER_READ_PRIMITIVES,
  WALKER_SUB_PRIMITIVE_PARENTS,
} from "../../../util/walker-primitive-names.js";
import { emitsRestDestroy } from "../../enrich/wire-projection.js";
import { createRequestRecord } from "../../plan/create-request.js";
import type {
  ActionIR,
  AggregateIR,
  ComponentIR,
  ExprIR,
  FindIR,
  PageIR,
  PayloadIR,
  StmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { emitsRestCreate } from "../../util/canonical-lifecycle.js";
import { readableOperations, resolveAggregateRead } from "../../util/page-read.js";
import type { PagedFindRoutes } from "../../util/paged-find-routes.js";
import { typeLabel } from "../../util/type-label.js";
import { walkExprChildren, walkExprDeep, walkStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { namedArg, VIEW_EFFECT_BUILTINS, walkerRenderedExprs } from "./ui-checks-shared.js";

// -------------------------------------------------------------------------
// `loom.instance-effect-needs-route-id` (M-T6.17) — a page action whose body
// awaits an aggregate INSTANCE operation (`match await <api>.<Agg>.<op>(…)`)
// acts on the record identified by the page's route `:id`.  On a paramless page
// there is no record in scope, so the effect is user error on EVERY frontend:
// the Feliz generator gates it, and the JS frontends (React/Vue/Svelte/Angular)
// synthesize a `useParams` `id` and POST an empty-id (`id ?? ""`) request — a
// broken call.  This TARGET-AGNOSTIC check rejects it uniformly so a `.ddd`
// generates working code on every target, or fails validation on every target.
// (Workflows / non-aggregate subjects aren't record-scoped, so they're skipped.)
// -------------------------------------------------------------------------

/** True when a page `route:` binds a `:param` segment (`/orders/:id`). */

function pageRouteHasParam(route: string | undefined): boolean {
  return (route ?? "/").split("/").some((s) => s.startsWith(":"));
}

// -------------------------------------------------------------------------
// F4 — `loom.unknown-page-element`.
//
// A free call in a render-tree position (`Stack { Fooo { … } }`,
// `Text(Fooo(x))`) resolves at emit time against a fixed set: the walker
// primitive registry, the ui's declared components, a declared value object
// (a VO construction is a plain wire record), a ui `extern` function, and the
// view-effect builtins.  Anything else renders as one of two failures:
//
//   LAYOUT position → `{/* unknown layout component: Fooo */}`, a visible
//                     comment — bad, but findable.
//   TEXT SLOT       → NOTHING.  `Text(Fooo(x))` emits `<Text></Text>`; the
//                     content is silently deleted.
//
// The second is reachable by an ordinary typo and was flagged at NO tier: the
// brace form `Fooo { … }` has been rejected by the language validator
// (`loom.unknown-builder-type`) all along, but the CALL form of the same
// construct slipped through — one construct, two spellings, one gated.
//
// This check gates the call form at the IR tier, where the walker's acceptance
// set is reproducible from the enriched model.
// -------------------------------------------------------------------------

/** Lowering's placeholder name for a call whose callee is not a plain
 *  identifier (`applySuffixToRecv` in `src/ir/lower/lower-expr.ts`).  It is an
 *  internal marker, never source text — a diagnostic that quotes it back at
 *  the author is telling them to rename something they did not write. */
const UNNAMED_CALLEE = "<expr>";

/** View effects that run once when called.  A body is rendered any number of
 *  times, so there they have no moment to run. */
const RENDER_EFFECTS: ReadonlySet<string> = new Set(["navigate", "toast"]);

/** Names a free call in a render-tree position may legitimately carry. */

export interface CallableNames {
  components: ReadonlySet<string>;
  valueObjects: ReadonlySet<string>;
  functions: ReadonlySet<string>;
}

/** F4 — reject a render-tree call the walker cannot resolve.  One diagnostic
 *  per (host, name): a body repeating the same typo is one mistake. */

export function checkUnknownPageElements(
  host: PageIR | ComponentIR,
  where: string,
  names: CallableNames,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    // What runs on an event and not on render: a command's `then:`, a form's
    // `onResult:` arms, and a handler lambda (`loom.effect-in-lambda`'s, or a
    // callback an extern component runs).
    const onEvent = new Set<ExprIR>();
    walkExprDeep(root, (e) => {
      const handlers =
        e.kind === "lambda"
          ? [e]
          : e.kind === "call"
            ? ["then", "onResult"].flatMap((slot) => namedArg(e, slot) ?? [])
            : [];
      for (const h of handlers) walkExprDeep(h, (inner) => onEvent.add(inner));
    });
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free") return;
      const name = e.name;
      if (flagged.has(name)) return;
      // `signOut()` outside an action is `loom.action-sign-out`'s.
      if (RENDER_EFFECTS.has(name) && !onEvent.has(e)) {
        flagged.add(name);
        diags.push({
          severity: "error",
          code: "loom.ui-effect-in-body",
          message: diagMessage("loom.ui-effect-in-body", { name }),
          source: where,
          origin: host.origin,
        });
        return;
      }
      if (
        isWalkerPrimitive(name) ||
        names.components.has(name) ||
        names.valueObjects.has(name) ||
        names.functions.has(name) ||
        VIEW_EFFECT_BUILTINS.has(name) ||
        // A sibling action referenced as a value (`onClick: bump`) lowers to an
        // `action-ref`, not a call; a call to one only appears in an action
        // BODY, which `loom.unresolved-action-ref` owns.
        host.actions.some((a) => a.name === name)
      ) {
        return;
      }
      flagged.add(name);
      diags.push({
        severity: "error",
        code: "loom.unknown-page-element",
        // `<expr>` is lowering's placeholder for a call whose CALLEE is not a
        // plain name (`lower-expr.ts`) — a page `action` invoked with
        // arguments is the way an author reaches it.  Rendering the
        // placeholder into the message ("`<expr>(…)` names no walker
        // primitive … declare a `component <expr>(…)`") asks the author to
        // fix an identifier they never wrote, so that case gets its own text.
        message:
          name === UNNAMED_CALLEE
            ? diagMessage("loom.unknown-page-element#computed-callee")
            : diagMessage("loom.unknown-page-element", { where, name }),
        source: where,
        origin: host.origin,
      });
    });
  }
}

// -------------------------------------------------------------------------
// `loom.slot-outside-component` — `Slot { }` is the CHILDREN passthrough of a
// `component`: the walker sets `usesChildren`, the component shell declares the
// matching children parameter, and the call site's extra positionals fill it.
//
// A page has no caller and therefore no children parameter, so the same
// `Slot { }` in a PAGE body emits an UNBOUND children reference on every
// frontend — `{children}` (React: TS2304), `<slot />` (Vue: an empty slot that
// can never be filled), `{@render children?.()}` (Svelte: an undeclared prop),
// `<ng-content>`, `props.children` (Feliz: a missing record field — F# compile
// error) and `(child ?? const SizedBox.shrink())` (Flutter: an undeclared
// field).  Two of the six do not compile; the other four render nothing.
//
// It is a PLACEMENT mistake, not a per-target gap, so it belongs at the IR
// tier alongside `loom.unknown-page-element` — one gate, all six frontends.
// -------------------------------------------------------------------------

/** Reject `Slot { }` in a PAGE body — one diagnostic per page, however many
 *  slots it spells: a page repeating the mistake made it once. */

export function checkSlotOutsideComponent(
  page: PageIR,
  where: string,
  diags: LoomDiagnostic[],
): void {
  let flagged = false;
  for (const root of walkerRenderedExprs(page)) {
    walkExprDeep(root, (e) => {
      if (flagged || e.kind !== "call" || e.callKind !== "free" || e.name !== "Slot") return;
      flagged = true;
      diags.push({
        severity: "error",
        code: "loom.slot-outside-component",
        message: diagMessage("loom.slot-outside-component", { where }),
        source: where,
        origin: page.origin,
      });
    });
  }
}

// -------------------------------------------------------------------------
// `loom.sub-primitive-misplaced` — `Tab` and `Column` are the walker's two
// `group: "sub"` primitives: they have NO top-level renderer of their own.
// Their parent consumes them inline — `emitTabs` scans its positional args for
// `Tab(...)`, `emitTable` / `emitDataGrid` scan theirs for `Column(...)`.
//
// Spelled anywhere else (`Stack { Tab("x") }`, a bare `Column(…)` in a page
// body, a `Column` under a `Tabs`) the call reaches the walker's own dispatch,
// which finds a registered primitive with no `tsx` entry and emits a COMMENT:
// `{/* Tab: not supported by the walker yet */}` on the JSX family (React /
// Vue / Svelte / Angular / Feliz / Flutter), `<%!-- Tab: … --%>` on HEEx.  The
// element — and everything nested inside it — silently disappears from the
// rendered page.  Nothing compiles-errors, so no build gate sees it either.
//
// This is a PLACEMENT contract, not a per-target gap — exactly the shape of
// `loom.slot-outside-component` above, and gated the same way: once, at the IR
// tier, for all seven render targets.  The legal parents come from
// `WALKER_SUB_PRIMITIVE_PARENTS`, which `walker-stdlib-completeness.test.ts`
// pins against the registry's `a11y.owns`, so a new sub-primitive cannot land
// without declaring where it belongs.
// -------------------------------------------------------------------------

/** Reject a sub-primitive call that is not a direct positional child of one of
 *  its declared parents.  One diagnostic per (host, sub-primitive name): a body
 *  misplacing three `Column`s made one mistake. */

export function checkSubPrimitivePlacement(
  host: PageIR | ComponentIR,
  where: string,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  /** Recursive descent carrying the name of the IMMEDIATELY enclosing call, so
   *  the check keys on the parent/child edge the emitters actually read (a
   *  direct positional arg), not on "somewhere under a Tabs". */
  const visit = (e: ExprIR, parentCall: string | undefined): void => {
    if (e.kind === "call" && e.callKind === "free") {
      const parents = WALKER_SUB_PRIMITIVE_PARENTS.get(e.name);
      if (parents && !(parentCall !== undefined && parents.has(parentCall))) {
        if (!flagged.has(e.name)) {
          flagged.add(e.name);
          diags.push({
            severity: "error",
            code: "loom.sub-primitive-misplaced",
            message: diagMessage("loom.sub-primitive-misplaced", {
              where,
              name: e.name,
              parents: [...parents].map((p) => `'${p}'`).join(" or "),
            }),
            source: where,
            origin: host.origin,
          });
        }
      }
    }
    // Only a free CALL can be a legal parent (`Tabs(Tab(…), Tab(…))`); anything
    // else resets the parent to `undefined` so a sub-primitive smuggled through
    // a lambda, a member access or a `match` arm is still reported.
    const nextParent = e.kind === "call" ? e.name : undefined;
    walkExprChildren(e, {
      expr: (c) => visit(c, nextParent),
      stmt: (s) => walkStmtExprsDeep(s, (c) => visit(c, undefined)),
    });
  };
  for (const root of walkerRenderedExprs(host)) visit(root, undefined);
}

// -------------------------------------------------------------------------
// `loom.op-form-needs-route-id` — the BY-NAME operation form on a page whose
// route carries no `:id`.
//
// `OperationForm { of: <Agg>, op: <op> }` names the operation but no RECORD, so
// every frontend resolves the target from the page's route id
// (`emitFormOfOperationByName` pushes `idExpr: 'id ?? ""'`; the Angular /
// Feliz / Flutter twins do the same).  On a page whose route declares no `:id`
// that binding is `undefined`, and the form submits the operation against an
// EMPTY id — `use<Op><Agg>("")`, a request to `/<aggs>//<op>` that no backend
// route matches.
//
// Until wave 2 this shape ALSO failed to compile (`id` was never bound —
// F2-CFE-5's TS2304); binding it fixed the compile error and left the semantic
// one, which is this gate.  It is the exact twin of
// `loom.instance-effect-needs-route-id` one site over — whose message, until
// now, recommended `OperationForm` as the workaround for the very defect it
// shares.
//
// Scope is the BY-NAME shape only (`of:` + `op:` named args).  The instance
// spelling (`OperationForm { row.rename }`) carries its own record and is
// fine, and a `component` body has no route to check against.
// -------------------------------------------------------------------------

/** Reject a by-name `OperationForm` on a route with no `:id` to target. */

export function checkOpFormRouteId(page: PageIR, diags: LoomDiagnostic[]): void {
  if (pageRouteHasParam(page.route)) return;
  const flagged = new Set<string>();
  for (const root of walkerRenderedExprs(page)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free" || e.name !== "OperationForm") return;
      const names = e.argNames ?? [];
      const named = (n: string): ExprIR | undefined => {
        for (let i = 0; i < e.args.length; i++) if (names[i] === n) return e.args[i];
        return undefined;
      };
      const of = named("of");
      const op = named("op");
      // `OperationForm { <Api>.<operation> }` names the operation the same way.
      const operand = e.args.find((_, i) => !names[i]);
      const apiOp =
        operand?.kind === "call" && operand.callKind === "page-api-op" && operand.pageApiOp.bare
          ? operand.pageApiOp
          : undefined;
      if (!apiOp && (of === undefined || op === undefined)) return;
      const aggName = apiOp ? apiOp.aggregate : of?.kind === "ref" ? of.name : undefined;
      const opName = apiOp ? apiOp.verb : op?.kind === "ref" ? op.name : undefined;
      if (aggName === undefined || opName === undefined) return;
      const key = `${aggName}.${opName}`;
      if (flagged.has(key)) return;
      flagged.add(key);
      diags.push({
        severity: "error",
        code: "loom.op-form-needs-route-id",
        message: diagMessage("loom.op-form-needs-route-id", {
          name: page.name,
          route: page.route ?? "/",
          agg: aggName,
          op: opName,
        }),
        source: pageWhere(page),
        origin: page.origin,
      });
    });
  }
}

// -------------------------------------------------------------------------
// `loom.destroy-form-of-unresolved` — the `DestroyForm { of: … }` whose `of:`
// does not resolve to an aggregate with a canonical destroy (F11 / F62).
//
// `OperationForm` got its by-name gate one site up; `DestroyForm` never got
// the twin, and the three ways its `of:` can fail were all silent:
//
//   NOT A REF          `DestroyForm { row }` / `{ of: row.thing }` — the
//                      positional slot and any non-ref expression.
//   UNRESOLVED         `DestroyForm { of: p }` over a `QueryView` binding, or
//                      over a value object / enum / typo.
//   NO CANONICAL       `DestroyForm { of: Note }` where `Note` declares no
//                      `destroy { }` and is not `has crud`.
//
// Five of the six frontends degrade to a give-up COMMENT
// (`src/generator/_walker/primitives/forms.ts`, three branches) — the page
// silently loses its delete button.  FELIZ MISCOMPILES: `renderDestroyForm`
// (`feliz-target.ts`) interpolates the raw ref NAME into a `Delete<Name>`
// dispatch without ever consulting `ctx.aggregatesByName`, while the `Msg`
// case is collected by `formOfAggs` (`feliz/wire.ts`), which DOES filter by
// that map.  The two disagree, so an unresolved `of:` emits
// `dispatch (DeleteGadget id)` against a `Msg` union with no such case —
// `dotnet fable` FS0039, from a `.ddd` that reported `0 error(s)`.
//
// Modelled on `checkOpFormRouteId` above, and run for BOTH pages and
// components (a component body renders the same primitive through the same
// walker).  Aggregate resolution is model-wide (`allAggregates`), matching the
// walker's own name map rather than narrowing by deployable.
// -------------------------------------------------------------------------

/** How a non-ref `of:` argument is described back to the author.  A TABLE, not
 *  a `switch (of.kind)`: this is a small open-ended labelling map, not a
 *  dispatch that must cover every `ExprIR.kind`, and `ir-walk-census.test.ts`
 *  is right to refuse a hand-rolled non-exhaustive switch here. */
const DESTROY_FORM_OF_SHAPE: Partial<Record<ExprIR["kind"], string>> = {
  member: "`of:` a member access",
  call: "`of:` a call",
  lambda: "`of:` a lambda",
  literal: "`of:` a literal",
};

/** A short human description of an `of:` argument the check refuses because it
 *  is not a plain aggregate reference.  Doubles as the dedupe key. */
function destroyFormOfShape(of: ExprIR | undefined): string {
  if (of === undefined) return "no `of:` argument at all";
  return DESTROY_FORM_OF_SHAPE[of.kind] ?? `\`of:\` a ${of.kind} expression`;
}

/** Reject a `DestroyForm` whose `of:` is not an aggregate carrying a canonical
 *  destroy.  One diagnostic per (host, offending `of:`) — a body repeating the
 *  same form is one mistake. */
export function checkDestroyFormOf(
  host: PageIR | ComponentIR,
  where: string,
  aggByName: ReadonlyMap<string, AggregateIR>,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  const push = (key: string, d: LoomDiagnostic): void => {
    if (flagged.has(key)) return;
    flagged.add(key);
    diags.push(d);
  };
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free" || e.name !== "DestroyForm") return;
      const names = e.argNames ?? [];
      let of: ExprIR | undefined;
      for (let i = 0; i < e.args.length; i++) if (names[i] === "of") of = e.args[i];
      // `DestroyForm { SalesApi.destroyOrdr }` is `loom.api-call-unknown-operation`'s.
      if (of === undefined && e.args[0]?.kind === "member") return;
      if (of === undefined || of.kind !== "ref") {
        const shape = destroyFormOfShape(of);
        push(`shape:${shape}`, {
          severity: "error",
          code: "loom.destroy-form-of-unresolved",
          message: diagMessage("loom.destroy-form-of-unresolved#not-a-ref", { shape }),
          source: where,
          origin: host.origin,
        });
        return;
      }
      const agg = aggByName.get(of.name);
      if (agg === undefined) {
        push(`unresolved:${of.name}`, {
          severity: "error",
          code: "loom.destroy-form-of-unresolved",
          message: diagMessage("loom.destroy-form-of-unresolved#unresolved", { name: of.name }),
          source: where,
          origin: host.origin,
        });
        return;
      }
      if (!emitsRestDestroy(agg)) {
        push(`no-destroy:${agg.name}`, {
          severity: "error",
          code: "loom.destroy-form-of-unresolved",
          message: diagMessage("loom.destroy-form-of-unresolved#no-canonical-destroy", {
            name: agg.name,
          }),
          source: where,
          origin: host.origin,
        });
      }
    });
  }
}

// -------------------------------------------------------------------------
// `loom.create-form-no-create` — a `CreateForm { of: X }` over an aggregate
// that serves no create.  The form submits the aggregate's create request,
// and `X` has none: no create record, no create route, no create hook or
// context function.  Every target would render a form calling something that
// was never emitted, so the model is refused here instead.  One whose context
// writes its records by hand and leaves the create record out is refused too:
// the form shows that record's fields.  An `of:` that is
// not a resolved aggregate is the walker's own give-up, not this check's.
// -------------------------------------------------------------------------

/** Reject a `CreateForm` over an aggregate that serves no create.  One
 *  diagnostic per (host, aggregate). */
export function checkCreateFormOf(
  host: PageIR | ComponentIR,
  where: string,
  aggByName: ReadonlyMap<string, AggregateIR>,
  payloads: readonly PayloadIR[],
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free" || e.name !== "CreateForm") return;
      const of = namedArg(e, "of");
      if (of?.kind !== "ref") return;
      const agg = aggByName.get(of.name);
      if (agg === undefined || flagged.has(agg.name)) return;
      if (emitsRestCreate(agg) && createRequestRecord(payloads, agg)) return;
      flagged.add(agg.name);
      diags.push({
        severity: "error",
        code: "loom.create-form-no-create",
        message: emitsRestCreate(agg)
          ? diagMessage("loom.create-form-no-create#record", { name: agg.name })
          : diagMessage("loom.create-form-no-create", { name: agg.name }),
        source: where,
        origin: host.origin,
      });
    });
  }
}

// -------------------------------------------------------------------------
// `loom.unresolved-page-ref` — the last silent-drop door in a page body.
//
// A bare name in a rendered position resolves at emit time against the route
// params, the `state { }` fields, the `derived` bindings, an enclosing
// lambda's parameter, a `<Store>.<field>` read, or a `let`.  Anything else
// lowers to `refKind: "unknown"` and the walker emits a COMMENT —
// `{/* ref: nosuchthing */}` on the four JS frontends, `Html.none` on Feliz,
// `SizedBox.shrink()` on Flutter.  `Text { nosuchthing }` therefore compiles
// green on all six with its content gone: a typo deletes the content, exactly
// like the `Text(Fooo(x))` case `loom.unknown-page-element` closed for the
// CALL spelling.  The REF spelling had no gate at any tier — this is it.
//
// Scope is deliberately the walker's own: the direct positional arguments of a
// rendered call (and the operand/arm sub-expressions inside one), never a
// member or method-call RECEIVER — `Status.Open` and `Shop.Thing.all` root at
// an `unknown` ref by design (an enum name, an api handle), and those are
// resolved by the member walk, not by the ref.
// -------------------------------------------------------------------------

/** Collect the refs a rendered slot resolves DIRECTLY, stopping at any
 *  receiver-rooted shape (member / method-call / nested call). */

function directlyRenderedRefs(e: ExprIR, out: Extract<ExprIR, { kind: "ref" }>[]): void {
  switch (e.kind) {
    case "ref":
      out.push(e);
      return;
    case "paren":
      directlyRenderedRefs(e.inner, out);
      return;
    case "unary":
      directlyRenderedRefs(e.operand, out);
      return;
    case "binary":
      directlyRenderedRefs(e.left, out);
      directlyRenderedRefs(e.right, out);
      return;
    case "ternary":
      directlyRenderedRefs(e.cond, out);
      directlyRenderedRefs(e.then, out);
      directlyRenderedRefs(e.otherwise, out);
      return;
    case "coalesce":
      directlyRenderedRefs(e.left, out);
      directlyRenderedRefs(e.fallback, out);
      return;
    // Every remaining kind STOPS the descent, deliberately — see the note
    // above: a receiver-rooted shape (`member` / `method-call` / a nested
    // `call`) roots at an `unknown` ref BY DESIGN (an enum name, an api
    // handle) and is resolved by the member walk, not by this ref gate.  The
    // rest are leaves or carry no ref a slot renders directly.  Enumerated
    // rather than left to a `default:` so a new `ExprIR` kind is a decision
    // someone makes here, not a silent non-descent.
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "member":
    case "method-call":
    case "new":
    case "object":
    case "this":
      return;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
    }
  }
}

/** Named primitive slots whose argument is a VALUE the frontend reads and
 *  renders — as opposed to the structural slots (`of:` / `op:` / `workflow:` /
 *  `to:` / `data:` …) that name a DECLARATION the walker resolves against the
 *  model.  Only these carry the silent-drop / `undefined`-emitting failure the
 *  ref gate exists to close, so only these are scanned for unresolved refs. */

const VALUE_SLOT_ARGS: ReadonlySet<string> = new Set([
  "value",
  "label",
  "text",
  "title",
  "subtitle",
  "caption",
  "placeholder",
  "help",
  "hint",
  "alt",
  "message",
  "description",
  "emptyText",
]);

/** Reject an unresolved bare ref in a rendered slot.  One diagnostic per
 *  (host, name): a page spelling the same typo three times made one mistake. */

export function checkUnresolvedPageRefs(
  host: PageIR | ComponentIR,
  where: string,
  names: CallableNames,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free") return;
      // Only calls the walker RENDERS: a stdlib primitive or a declared
      // component.  Anything else is `loom.unknown-page-element`'s business.
      if (!isWalkerPrimitive(e.name) && !names.components.has(e.name)) return;
      const slots: Extract<ExprIR, { kind: "ref" }>[] = [];
      e.args.forEach((arg, i) => {
        const argName = e.argNames?.[i];
        // A POSITIONAL arg is a rendered slot outright.  A NAMED arg is a
        // rendered slot only when the name is a VALUE slot: `Text { value:
        // nosuchthing }` emits `<Text></Text>` with the content silently gone,
        // and `Money { value: alsomissing }` emits `<MoneyValue value={ /*
        // unresolved: alsomissing */ undefined } />` — a guaranteed TypeError
        // that also fails `tsc --noEmit` / `svelte-check` / `vue-tsc`.  Scanning
        // positionals ONLY let that identical defect through on the spelling
        // authors actually use for a value.
        //
        // The other named slots are STRUCTURAL: `of:` / `op:` / `workflow:` name
        // a DECLARATION (an aggregate, an operation, a workflow), which lowers
        // to `refKind: "unknown"` by design because the walker resolves it
        // against the model rather than the page's value scope — the same class
        // as the `Status.Open` enum receiver this walk already stops at.  Every
        // scaffolded page in the corpus spells them, so reading them as value
        // slots would reject shipped output.  Keyed on the slot NAME rather than
        // on "is this a declared name?" because the latter has to enumerate
        // every declaration namespace and silently reopens the hole for the one
        // it forgets.
        // A `Table`'s `key:` is a value too, read off each row: its lambda's body
        // is the slot.  The key's type check stands down on a name that did not
        // resolve, so this is where such a name is reported.
        if (e.name === "Table" && argName === "key") {
          if (arg.kind === "lambda" && arg.body) directlyRenderedRefs(arg.body, slots);
          return;
        }
        if (argName !== undefined && !VALUE_SLOT_ARGS.has(argName)) return;
        directlyRenderedRefs(arg, slots);
      });
      for (const ref of slots) {
        if (ref.refKind !== "unknown" || flagged.has(ref.name)) continue;
        flagged.add(ref.name);
        diags.push({
          severity: "error",
          code: "loom.unresolved-page-ref",
          message: diagMessage("loom.unresolved-page-ref", { where, name: ref.name }),
          source: where,
          origin: host.origin,
        });
      }
    });
  }
}

/** The aggregate + op a `variant-match` subject awaits, when it is an aggregate
 *  INSTANCE operation — `<apiParam>.<Agg>.<op>(…)` (Pattern B) or a bare
 *  `<Agg>.<op>(…)` (Pattern E); otherwise null.  Mirrors `detectAwaitedInstanceOp`
 *  in the Feliz classifier, target-neutral. */

function resolveInstanceOpSubject(
  subject: ExprIR,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
): { aggregate: string; op: string } | null {
  if (subject.kind !== "method-call") return null;
  const recv = subject.receiver;
  if (
    recv.kind === "member" &&
    recv.receiver.kind === "ref" &&
    apiParamNames.has(recv.receiver.name) &&
    aggNames.has(recv.member)
  ) {
    return { aggregate: recv.member, op: subject.member };
  }
  if (recv.kind === "ref" && aggNames.has(recv.name)) {
    return { aggregate: recv.name, op: subject.member };
  }
  return null;
}

/** Every statement of a page's or component's actions. */
const actionStmts = (actions: readonly ActionIR[]): StmtIR[] => actions.flatMap((a) => a.body);

/** Walk a `variant-match` subject at every depth in an action body. */

function forEachVariantMatch(
  stmts: readonly StmtIR[],
  visit: (s: Extract<StmtIR, { kind: "variant-match" }>) => void,
): void {
  for (const s of stmts) {
    if (s.kind === "variant-match") {
      visit(s);
      for (const arm of s.arms) forEachVariantMatch(arm.body, visit);
      forEachVariantMatch(s.elseBody ?? [], visit);
    }
  }
}

/** Reject an instance-op `match await` on a page with no `:id` route. */

export function checkInstanceEffectRouteId(
  page: PageIR,
  aggNames: ReadonlySet<string>,
  apiParamNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  if (pageRouteHasParam(page.route)) return;
  forEachVariantMatch(actionStmts(page.actions), (s) => {
    if (!resolveInstanceOpSubject(s.subject, apiParamNames, aggNames)) return;
    diags.push({
      severity: "error",
      code: "loom.instance-effect-needs-route-id",
      message: diagMessage("loom.instance-effect-needs-route-id", {
        name: page.name,
        route: page.route ?? "/",
      }),
      source: `page '${page.name}'`,
      origin: page.origin,
    });
  });
}

/** `loom.match-await-arg-mismatch` — the awaited op call's arguments must match
 *  the operation signature.  The request payload every frontend POSTs is built by
 *  index-aligning the call's args with the op's params, so a wrong count silently
 *  ships a broken request (React emits `{ note: undefined }`; Feliz fails the
 *  Fable compile).  Validate the arity here, target-agnostically: at most one arg
 *  per param, and every un-supplied trailing param must be `optional`. */

export function checkAsyncEffectArgs(
  where: string,
  actions: readonly ActionIR[],
  aggByName: ReadonlyMap<string, AggregateIR>,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  forEachVariantMatch(actionStmts(actions), (s) => {
    if (s.subject.kind !== "method-call") return;
    const resolved = resolveInstanceOpSubject(s.subject, apiParamNames, aggNames);
    const agg = resolved && aggByName.get(resolved.aggregate);
    const op = agg?.operations.find((o) => o.name === resolved!.op);
    if (!op) return; // not a resolvable aggregate op — nothing to arity-check
    const args = s.subject.args;
    const params = op.params;
    const sig = params.map((p) => `${p.name}: ${typeLabel(p.type)}`).join(", ");
    // Arity — the request payload index-aligns args → params.
    const tooMany = args.length > params.length;
    const missingRequired = params.slice(args.length).some((p) => p.type.kind !== "optional");
    if (tooMany || missingRequired) {
      diags.push({
        severity: "error",
        code: "loom.match-await-arg-mismatch",
        message: diagMessage("loom.match-await-arg-mismatch", {
          where,
          aggregate: resolved!.aggregate,
          op: resolved!.op,
          length: args.length,
          sig,
          paramsLength: params.length,
          length2: params.filter((p) => p.type.kind !== "optional").length,
        }),
        source: where,
      });
    }
    // Type — for the args we can PROVE a type of (literals), the family must
    // match the param's.  Refs / computed exprs are skipped (no false positive);
    // full expr-type inference over the args is the language-type-checker's job.
    for (let i = 0; i < Math.min(args.length, params.length); i++) {
      const arg = args[i]!;
      if (arg.kind !== "literal") continue;
      const argFam = literalFamily(arg.lit);
      const paramFam = typeFamily(params[i]!.type);
      if (!argFam || !paramFam || argFam === paramFam) continue;
      diags.push({
        severity: "error",
        code: "loom.match-await-arg-type",
        message: diagMessage("loom.match-await-arg-type", {
          where,
          aggregate: resolved!.aggregate,
          op: resolved!.op,
          argFam,
          value: arg.value,
          name: params[i]!.name,
          type: typeLabel(params[i]!.type),
          paramFam,
        }),
        source: where,
      });
    }
  });
}

/** Coarse type family of a literal, or undefined when it doesn't constrain
 *  (`null` / `now`).  Used for a low-false-positive arg/param type check. */

function literalFamily(lit: string): "numeric" | "string" | "bool" | undefined {
  switch (lit) {
    case "int":
    case "long":
    case "decimal":
    case "money":
      return "numeric";
    case "string":
      return "string";
    case "bool":
      return "bool";
    default:
      return undefined; // null / now — don't constrain
  }
}

/** Coarse type family of a param type (peeling `optional`), or undefined when a
 *  literal can't be meaningfully family-checked against it (VO / entity / array).
 *  Enum + id + datetime are string-ish on the wire, so a string literal fits. */

function typeFamily(t: TypeIR): "numeric" | "string" | "bool" | undefined {
  const base = t.kind === "optional" ? t.inner : t;
  if (base.kind === "id" || base.kind === "enum") return "string";
  if (base.kind === "primitive") {
    switch (base.name) {
      case "int":
      case "long":
      case "decimal":
      case "money":
        return "numeric";
      case "bool":
        return "bool";
      case "string":
      case "json":
      case "datetime":
        return "string";
      default:
        return undefined;
    }
  }
  return undefined;
}

export function pageWhere(p: PageIR): string {
  return `page '${p.name}'`;
}

// -------------------------------------------------------------------------
// `loom.ui-read-unresolved` — a page read that names no operation.
//
// `QueryView { of: <Agg>.<op>(…) }` (and `Chart`'s `of:`) resolves at emit time
// against a CLOSED set: the auto-`findAll` (`all`), `byId`, the derived
// `history` read, or a `find` declared on the aggregate's repository.  Anything
// else names nothing — and until this gate, nothing said so.  What happened
// instead depended on the target, which is the worst possible shape for a
// mistake this easy to make (a typo, a criterion whose `pagedHandler` was
// never applied, a find deleted from the repository):
//
//   * the JSX / Feliz / Flutter clients import a hook the api emitter never
//     wrote — `useFindAllBySellableProduct` against an `api/product.ts` that has
//     no such export.  A BUILD error: loud, late, but findable.
//   * Phoenix LiveView substituted `list_<agg>s()` — THE UNFILTERED TABLE — and
//     rendered every row with no error at all.  A storefront page asking for
//     in-stock published products showed drafts and discontinued ones.
//
// So the check is target-agnostic on purpose: one model, one verdict, refused
// before it can mean two different things.  The Phoenix emitter no longer has
// a fallback to reach for either (`liveview-emit.ts::renderUnresolvedRead`), so
// the two halves agree — this is the message, that is the backstop.
// -------------------------------------------------------------------------

/** The aggregate + operation an `of:` read names, mirroring the walker's
 *  detector patterns A/B (`<apiParam>.<Agg>.<op>`) and D/E (bare `<Agg>.<op>`),
 *  in both their member and method-call forms.  Null for every other shape — a
 *  projection read, a workflow-instance read, a bare ref.
 *
 *  This comment used to claim each of those "has its own gate".  A bare ref did
 *  NOT, and that sentence is how the hole stayed open: `QueryView { of:
 *  Nonsense }` returned null here, passed phase ⑦ reporting `0 error(s), 0
 *  warning(s)`, and reached the shared walker's last-resort `ref` arm — which
 *  wrote an `unresolved` marker plus `undefined` into the page and still exited
 *  0.  `checkOfReadBinds` below is that missing gate. */

export function resolveOfRead(
  of: ExprIR,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
): { aggregate: string; operation: string } | null {
  const recv = of.kind === "member" || of.kind === "method-call" ? of.receiver : undefined;
  const operation = of.kind === "member" ? of.member : of.kind === "method-call" ? of.member : "";
  if (!recv) return null;
  if (
    recv.kind === "member" &&
    recv.receiver.kind === "ref" &&
    apiParamNames.has(recv.receiver.name) &&
    aggNames.has(recv.member)
  ) {
    return { aggregate: recv.member, operation };
  }
  if (recv.kind === "ref" && aggNames.has(recv.name)) {
    return { aggregate: recv.name, operation };
  }
  return null;
}

/** Reject every `of:` read whose operation resolves to no declaration. */

export function checkOfReadResolves(
  host: PageIR | ComponentIR,
  where: string,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
  findsByAggregate: ReadonlyMap<string, ReadonlyMap<string, FindIR>>,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || !WALKER_READ_PRIMITIVES.has(e.name)) return;
      const of = namedArg(e, "of");
      if (!of) return;
      const read = resolveOfRead(of, apiParamNames, aggNames);
      if (!read) return;
      const finds = findsByAggregate.get(read.aggregate);
      if (resolveAggregateRead(read.operation, finds).kind !== "unresolved") return;
      // One verdict per aggregate+operation: the same read bound twice on a page
      // (a `Chart` and a `Table` over one query) is one mistake, not two.
      const key = `${read.aggregate}.${read.operation}`;
      if (seen.has(key)) return;
      seen.add(key);
      diags.push({
        severity: "error",
        code: "loom.ui-read-unresolved",
        message: diagMessage("loom.ui-read-unresolved", {
          aggregate: read.aggregate,
          operation: read.operation,
          known: `'${read.aggregate}' exposes: ${readableOperations(finds).join(", ")}.`,
        }),
        source: where,
        origin: host.origin,
      });
    });
  }
}

/** One framework a ui renders through, and the routes its backend serves for
 *  synthesized paged finds (`pagedFindRoutes`).  `routes: undefined` means the
 *  framework reads repositories in-process (Phoenix LiveView) and needs no
 *  route; an empty map means it cannot reach any synthesized find. */
export interface ReadHost {
  framework: string;
  deployable: string;
  routes: PagedFindRoutes | undefined;
}

/** Reject a page read of a SYNTHESIZED paged find (the one a paged-run
 *  queryHandler mints) on a frontend that can only reach it over HTTP, when the
 *  host's backend serves no route for it.  The find has no derived
 *  `/<plural>/<find>` route, so the client hook would call a path that 404s —
 *  the frontends therefore emit no hook for it, and this gate is what keeps
 *  that a diagnostic rather than a build error in the generated client. */
export function checkOfReadRouted(
  host: PageIR | ComponentIR,
  where: string,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
  findsByAggregate: ReadonlyMap<string, ReadonlyMap<string, FindIR>>,
  readHosts: readonly ReadHost[],
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || !WALKER_READ_PRIMITIVES.has(e.name)) return;
      const of = namedArg(e, "of");
      if (!of) return;
      const read = resolveOfRead(of, apiParamNames, aggNames);
      if (!read) return;
      const target = resolveAggregateRead(read.operation, findsByAggregate.get(read.aggregate));
      if (target.kind !== "find" || !target.find.synthesized) return;
      for (const h of readHosts) {
        if (!h.routes || h.routes.get(read.aggregate)?.has(read.operation)) continue;
        const key = `${read.aggregate}.${read.operation}@${h.framework}`;
        if (seen.has(key)) continue;
        seen.add(key);
        diags.push({
          severity: "error",
          code: "loom.ui-read-unresolved",
          message: diagMessage("loom.ui-read-unresolved#unrouted", {
            aggregate: read.aggregate,
            operation: read.operation,
            framework: h.framework,
            deployable: h.deployable,
          }),
          source: where,
          origin: host.origin,
        });
      }
    });
  }
}

// -------------------------------------------------------------------------
// `loom.ui-read-unresolved#unbound` — the FIRST question the `of:` slot has to
// answer, and the one nothing asked.
//
// `checkOfReadResolves` above answers the SECOND one: the read names an
// aggregate — does that aggregate expose this operation?  Nothing asked whether
// the read names anything at all.  So `QueryView { of: Nonsense }` validated
// clean, reached the shared walker's last-resort `ref` arm, and shipped
// `undefined` into the page on every frontend.
//
// The gate is written in the POSITIVE form — an `of:` read must MATCH one of
// the shapes the walker's detector binds — because the negative form is exactly
// what left the hole: every shape nobody thought to enumerate fell through to
// the emitter's fail-open default.  A closed accept-list inverts that: a shape
// nobody enumerated is refused with a source line instead of emitted as
// `undefined`, and adding a detector pattern means adding it here too or the
// new spelling is rejected loudly on the next test run.
//
// The ROOT-REF rule is what keeps it from firing on shipped output.  Only a
// `ref` whose `refKind` is `"unknown"` can reach the walker's fallback at all —
// lowering resolves locals / lambda params / `let`s / state / derived / actions
// / criteria / enum members first, and anything it bound carries a real
// `refKind` the walker's own scope lookups then honour.  So a read rooted at a
// resolved ref is accepted unconditionally: it is not this defect's shape.
// -------------------------------------------------------------------------

/** The root `ref` of a `<root>.<a>.<b>(…)` access chain, or undefined when the
 *  chain is rooted at something else (a literal, a call, a lambda). */
function rootRefOf(e: ExprIR): (ExprIR & { kind: "ref" }) | undefined {
  let cur: ExprIR = e;
  for (;;) {
    if (cur.kind === "ref") return cur;
    if (cur.kind === "member" || cur.kind === "method-call") cur = cur.receiver;
    else return undefined;
  }
}

/** The `.ddd` spelling of an `of:` access chain, for the diagnostic — `Shop`,
 *  `Shop.Nonsense`, `Customer.all`.  Arguments are elided (`byId(…)`): the
 *  BINDING is what is being reported, not the call. */
function ofSpelling(e: ExprIR): string {
  if (e.kind === "ref") return e.name;
  if (e.kind === "member") return `${ofSpelling(e.receiver)}.${e.member}`;
  if (e.kind === "method-call") return `${ofSpelling(e.receiver)}.${e.member}(…)`;
  return "<expression>";
}

/** Does `of` match a shape `tryDetectApiHook` binds?  Mirrors the detector's
 *  patterns A/B (`<handle>.<Agg>.<op>`), D/E (bare `<Agg>.<op>`), F/G
 *  (`<Workflow>.instances.…`), H (`<handle>.<Projection>`) and I (the bare
 *  `<Projection>`) — one arm per pattern. */
function ofReadBinds(
  of: ExprIR,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
  workflowNames: ReadonlySet<string>,
  projectionNames: ReadonlySet<string>,
): boolean {
  const recv = of.kind === "member" || of.kind === "method-call" ? of.receiver : undefined;
  // Patterns A / B: `<handle>.<Agg>.<op>`.
  if (recv?.kind === "member" && recv.receiver.kind === "ref") {
    if (apiParamNames.has(recv.receiver.name)) return true;
    // Patterns F / G: `<Workflow>.instances.all` / `.byId(id)`.
    if (recv.member === "instances" && workflowNames.has(recv.receiver.name)) return true;
  }
  // Patterns D / E: a bare `<Agg>.<op>`; Pattern H: `<handle>.<Projection>`.
  if (recv?.kind === "ref") {
    if (aggNames.has(recv.name)) return true;
    if (apiParamNames.has(recv.name) && of.kind === "member" && projectionNames.has(of.member)) {
      return true;
    }
  }
  // Pattern I: the bare `<Projection>`.
  if (of.kind === "ref" && projectionNames.has(of.name)) return true;
  return false;
}

/** `'A', 'B'` — or `(none)`, so an empty scope reads as a fact rather than as a
 *  sentence that got truncated. */
function listOrNone(names: ReadonlySet<string>): string {
  if (names.size === 0) return "(none)";
  return [...names]
    .sort()
    .map((n) => `'${n}'`)
    .join(", ");
}

/** The steer for a `<Wf>.instances` read on a workflow that keeps no instance. */
function unkeyedWorkflowNote(
  of: ExprIR,
  all: ReadonlySet<string>,
  keyed: ReadonlySet<string>,
): string {
  let cur: ExprIR = of;
  while (cur.kind === "member" || cur.kind === "method-call") {
    if (cur.kind === "member" && cur.member === "instances" && cur.receiver.kind === "ref") {
      const wf = cur.receiver.name;
      return all.has(wf) && !keyed.has(wf)
        ? `  Workflow '${wf}' has no single id-shaped state field to correlate on, so it keeps no instance to read.`
        : "";
    }
    cur = cur.receiver;
  }
  return "";
}

/** Reject every `of:` read that binds to nothing at all. */
export function checkOfReadBinds(
  host: PageIR | ComponentIR,
  where: string,
  apiParamNames: ReadonlySet<string>,
  aggNames: ReadonlySet<string>,
  workflowNames: ReadonlySet<string>,
  projectionNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
  allWorkflowNames: ReadonlySet<string> = workflowNames,
): void {
  const seen = new Set<string>();
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || !WALKER_READ_PRIMITIVES.has(e.name)) return;
      const of = namedArg(e, "of");
      if (!of) return;
      // A read rooted at a name LOWERING resolved is never this defect: the
      // walker binds it through its own scope lookups, which run ahead of the
      // fallback.  Only an `"unknown"` root can reach the fallback at all.
      const rootRef = rootRefOf(of);
      if (rootRef?.refKind !== "unknown") return;
      if (ofReadBinds(of, apiParamNames, aggNames, workflowNames, projectionNames)) return;
      // One verdict per SPELLING: the same unbound name read by a `Chart` and a
      // `QueryView` on one page is one mistake, not two.
      const spelling = ofSpelling(of);
      if (seen.has(spelling)) return;
      seen.add(spelling);
      diags.push({
        severity: "error",
        code: "loom.ui-read-unresolved",
        message: diagMessage("loom.ui-read-unresolved#unbound", {
          primitive: e.name,
          spelling,
          known:
            `In scope here: aggregates ${listOrNone(aggNames)}; ` +
            `query-time projections ${listOrNone(projectionNames)}; ` +
            `api handles ${listOrNone(apiParamNames)}; ` +
            `workflows ${listOrNone(workflowNames)}.` +
            unkeyedWorkflowNote(of, allWorkflowNames, workflowNames),
        }),
        source: where,
      });
    });
  }
}

/** The names a page's aggregate-shaped spelling can be rooted at. */
export interface AggregateShapedNames {
  readonly apiParamNames: ReadonlySet<string>;
  readonly aggNames: ReadonlySet<string>;
  readonly workflowNames: ReadonlySet<string>;
  readonly projectionNames: ReadonlySet<string>;
  /** The projections that answer rows, routed as `list<Name>` rather than `get<Name>`. */
  readonly listProjections: ReadonlySet<string>;
  /** Each workflow's start, as the operation a served api names it. */
  readonly workflowStarts: ReadonlyMap<string, string>;
  /** Each routed operation (`Order.addLine`), as the api names its call, and the
   *  reads (`all`, `byId`) of a built-in each context serves under its own name. */
  readonly operationCalls: ReadonlyMap<string, string>;
  readonly allWorkflowNames: ReadonlySet<string>;
}

const operationCall = (agg: string, op: string, names: AggregateShapedNames): string =>
  names.operationCalls.get(`${agg}.${op}`) ?? camelId(opOperation(agg, op));

/** The api operation an aggregate-shaped spelling stands for, written as the
 *  page would call it. */
function apiForm(root: string, member: string, names: AggregateShapedNames): string {
  if (names.projectionNames.has(member) && !names.aggNames.has(root)) {
    return `SalesApi.${names.listProjections.has(member) ? "list" : "get"}${member}()`;
  }
  if (names.workflowNames.has(root)) {
    return member === "byId"
      ? `SalesApi.get${root}Instance(id: id)`
      : `SalesApi.list${root}Instances()`;
  }
  if (member === "all") {
    return `SalesApi.${names.operationCalls.get(`${root}.all`) ?? listCallName(root)}()`;
  }
  if (member === "byId") {
    return `SalesApi.${names.operationCalls.get(`${root}.byId`) ?? camelId(opGetById(root))}(id: id)`;
  }
  if (member === "create") return `SalesApi.${camelId(opCreate(root))}(…)`;
  if (member === "history") return `SalesApi.get${root}History(id: id)`;
  return `SalesApi.${operationCall(root, member, names)}(id: id, …)`;
}

/** Whether `e` names an aggregate, a workflow's instances or a projection where
 *  a page calls an api: `Order.all`, `Sales.Order.byId(id)`,
 *  `Order.history(id)`, `Fulfillment.instances.all`, `SalesTotals`.  A name
 *  lowering bound (a state field, a lambda binding, an enum) is none of these. */
function aggregateShaped(
  e: ExprIR,
  names: AggregateShapedNames,
): { spelling: string; form: string } | null {
  const unbound = (r: ExprIR): r is Extract<ExprIR, { kind: "ref" }> =>
    r.kind === "ref" && r.refKind === "unknown";
  if (unbound(e) && names.projectionNames.has(e.name)) {
    return { spelling: e.name, form: apiForm(e.name, e.name, names) };
  }
  if (e.kind !== "member" && e.kind !== "method-call") return null;
  const recv = e.receiver;
  if (unbound(recv)) {
    if (names.aggNames.has(recv.name)) {
      return { spelling: ofSpelling(e), form: apiForm(recv.name, e.member, names) };
    }
    if (
      e.kind === "member" &&
      names.apiParamNames.has(recv.name) &&
      names.projectionNames.has(e.member)
    ) {
      return { spelling: ofSpelling(e), form: apiForm(recv.name, e.member, names) };
    }
  }
  if (recv.kind === "member" && unbound(recv.receiver)) {
    if (recv.member === "instances" && names.workflowNames.has(recv.receiver.name)) {
      return { spelling: ofSpelling(e), form: apiForm(recv.receiver.name, e.member, names) };
    }
    if (names.apiParamNames.has(recv.receiver.name) && names.aggNames.has(recv.member)) {
      return { spelling: ofSpelling(e), form: apiForm(recv.member, e.member, names) };
    }
  }
  return null;
}

/** A form that names its aggregate or workflow instead of an api operation:
 *  `CreateForm { of: Order }`, `DestroyForm { of: Order }`,
 *  `OperationForm { of: Order, op: ship }`,
 *  `WorkflowForm { runs: Fulfil }`. */
function formSpelling(
  e: Extract<ExprIR, { kind: "call" }>,
  names: AggregateShapedNames,
): { spelling: string; form: string } | null {
  if (e.callKind !== "free") return null;
  const operand = e.args.find((_, i) => !e.argNames?.[i]);
  const viaApi = operand?.kind === "call" && operand.callKind === "page-api-op";
  if (viaApi) return null;
  const refName = (arg: string): string | undefined => {
    const v = namedArg(e, arg);
    return v?.kind === "ref" ? v.name : undefined;
  };
  const agg = refName("of");
  if (e.name === "CreateForm" && agg && names.aggNames.has(agg)) {
    return {
      spelling: `CreateForm { of: ${agg} }`,
      form: `CreateForm { SalesApi.${camelId(opCreate(agg))} }`,
    };
  }
  if (e.name === "DestroyForm" && agg && names.aggNames.has(agg)) {
    return {
      spelling: `DestroyForm { of: ${agg} }`,
      form: `DestroyForm { SalesApi.${camelId(opDestroy(agg))} }`,
    };
  }
  if (e.name === "OperationForm") {
    const op = refName("op");
    if (agg && op) {
      return {
        spelling: `OperationForm { of: ${agg}, op: ${op} }`,
        form: `OperationForm { SalesApi.${operationCall(agg, op, names)} }`,
      };
    }
  }
  const runs = refName("runs");
  if (e.name === "WorkflowForm" && runs && names.allWorkflowNames.has(runs)) {
    return {
      spelling: `WorkflowForm { runs: ${runs} }`,
      form: `WorkflowForm { SalesApi.${names.workflowStarts.get(runs) ?? `start${runs}`} }`,
    };
  }
  return null;
}

/** Refuse an aggregate-shaped spelling anywhere on a ui the reference pair
 *  renders: a page there calls an api's operation or route
 *  (`SalesApi.listOrders(…)`, `SalesApi.getOrderById(id: id)`), in a read
 *  primitive's `of:`, an action, or any other expression. */
export function checkPageApiShaped(
  host: PageIR | ComponentIR,
  where: string,
  names: AggregateShapedNames,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<string>();
  const covered = new Set<ExprIR>();
  const visit = (e: ExprIR): void => {
    if (e.kind === "call" && WALKER_READ_PRIMITIVES.has(e.name)) {
      const of = namedArg(e, "of");
      const hit = of && aggregateShaped(of, names);
      if (of && hit) {
        covered.add(of);
        if (!seen.has(hit.spelling)) {
          seen.add(hit.spelling);
          diags.push({
            severity: "error",
            code: "loom.ui-read-api-shaped",
            message: diagMessage("loom.ui-read-api-shaped", {
              primitive: e.name,
              spelling: hit.spelling,
              form: hit.form,
            }),
            source: where,
          });
        }
      }
      return;
    }
    const form = e.kind === "call" ? formSpelling(e, names) : null;
    if (form && !seen.has(form.spelling)) {
      seen.add(form.spelling);
      diags.push({
        severity: "error",
        code: "loom.ui-call-api-shaped",
        message: diagMessage("loom.ui-call-api-shaped", {
          spelling: form.spelling,
          form: form.form,
        }),
        source: where,
      });
    }
    if (covered.has(e)) return;
    const hit = aggregateShaped(e, names);
    if (!hit || seen.has(hit.spelling)) return;
    seen.add(hit.spelling);
    diags.push({
      severity: "error",
      code: "loom.ui-call-api-shaped",
      message: diagMessage("loom.ui-call-api-shaped", { spelling: hit.spelling, form: hit.form }),
      source: where,
    });
  };
  const roots = walkerRenderedExprs(host);
  if ("requires" in host && host.requires) roots.push(host.requires);
  for (const root of roots) walkExprDeep(root, visit);
  for (const stmt of actionStmts(host.actions)) walkStmtExprsDeep(stmt, visit);
}
