// ---------------------------------------------------------------------------
// `loom.member-unresolved` — the IR-side backstop for a member read the
// language layer never checked.
//
// The lowerer types a member read by looking the name up on the receiver's
// declared shape (`memberType`, `src/ir/lower/lower-expr.ts`). When the name
// isn't there, it falls back to `string`: the IR's equivalent of the language
// layer's `unknown`. Every source-written invented member is supposed to be
// refused earlier, by the AST validator. That refusal only runs when the
// LANGUAGE type system can type the receiver, and wherever it can't (an
// env-poor `let`, a collection op's element, ...) the receiver types as
// `unknown`. Every downstream check stands down there (the M-T5.16 cascade),
// so the invented member lowers to a `string`, passes validation, and reaches
// the generated code verbatim:
//
//     let xs = [this.addr]
//     title := xs.first().nope        // ddd parse: 0 error(s)
//     →  this._title = (…)[0].nope;   // node; python / elixir don't even fail to compile
//
// The IR doesn't have that poverty: every `member` node carries the
// receiver's resolved `receiverType`. So the check runs again here, against
// the IR's own record of each named shape, over every expression the model
// holds (`forEachModelExpr`). The pipeline FAILS CLOSED on the case the
// language layer can't see, and doesn't depend on every `envForNode` binder
// being typed (#3125 / #3130 work on that side).
//
// Deliberately CONSERVATIVE: it only fires when the receiver names a shape the
// IR actually knows (aggregate / part / value object / event / payload /
// workflow state / projection row). A name declared by several shapes counts
// as its members' UNION, so the only thing refused is a member that NO
// candidate declares. Primitive receivers are out of scope here: that is
// `loom.unknown-primitive-member`'s ground (#2949).
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import {
  allContexts,
  type EnrichedLoomModel,
  type ExprIR,
  type TypeIR,
} from "../../types/loom-ir.js";
import { eachContextBody, entryName } from "../../util/bodies.js";
import { entityForResponse } from "../../util/handler-contracts.js";
import { forEachModelExpr } from "../../util/model-exprs.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The synthetic `currentUser` shape. Its members are `user {}` claims, which
 *  the AST validator checks (`loom.unknown-user-claim`) and phase ⑥ rebinds. */
const USER_SHAPE_NAME = "__User__";

/** The backstop's code.  A host that holds the AST errors too drops it when it
 *  has some (`withoutUnresolvedBackstop`, `src/api/index.ts`), as the CLI does by
 *  stopping at them. */
export const MEMBER_UNRESOLVED_CODE = "loom.member-unresolved";

type ShapeIndex = Map<string, Set<string>>;

function add(index: ShapeIndex, name: string, members: Iterable<string>): void {
  let set = index.get(name);
  if (!set) {
    set = new Set();
    index.set(name, set);
  }
  for (const m of members) set.add(m);
}

const names = (xs: readonly { name: string }[] | undefined): string[] =>
  (xs ?? []).map((x) => x.name);

/** Every named shape a member read can land on, keyed by name.
 *
 *  An aggregate's operations / creates / destroys / functions count as members
 *  too: a page names an operation as `order.confirm` (an `Action` /
 *  `OperationForm` target), and that lowers to a `member` node. A projection's
 *  row is its enriched `wireShape`, because a query-time projection declares no
 *  `stateFields`. */
function buildShapeIndex(loom: EnrichedLoomModel): ShapeIndex {
  const index: ShapeIndex = new Map();
  for (const vo of loom.rootValueObjects) {
    add(index, vo.name, [...names(vo.fields), ...names(vo.derived), ...names(vo.functions)]);
  }
  for (const ctx of allContexts(loom)) {
    for (const agg of ctx.aggregates) {
      add(index, agg.name, [
        "id",
        ...names(agg.fields),
        ...names(agg.contains),
        ...names(agg.derived),
        ...names(agg.functions),
        ...names(agg.operations),
        ...names(agg.creates),
        ...names(agg.destroys),
      ]);
      for (const part of agg.parts) {
        add(index, part.name, [
          "id",
          ...names(part.fields),
          ...names(part.contains),
          ...names(part.derived),
          ...names(part.functions),
        ]);
      }
    }
    for (const vo of ctx.valueObjects) {
      add(index, vo.name, [...names(vo.fields), ...names(vo.derived), ...names(vo.functions)]);
    }
    for (const ev of ctx.events) add(index, ev.name, names(ev.fields));
    for (const p of ctx.payloads) {
      add(index, p.name, names(p.fields));
      // The api sends a row's `id` beside its response record; the language layer
      // admits the read where a page makes it.
      if (p.kind === "response" && entityForResponse(p.name, ctx)) add(index, p.name, ["id"]);
    }
    for (const wf of ctx.workflows) add(index, wf.name, names(wf.stateFields));
    for (const proj of ctx.projections) {
      add(index, proj.name, [...names(proj.stateFields), ...names(proj.wireShape)]);
    }
  }
  return index;
}

/** The shape name a member read resolves against, or `undefined` when the
 *  receiver isn't a named shape this check knows (primitives, unions, ...). */
function shapeNameOf(t: TypeIR): string | undefined {
  switch (t.kind) {
    case "optional":
      return shapeNameOf(t.inner);
    case "entity":
    case "valueobject":
      return t.name;
    case "id":
      return t.targetName;
    default:
      return undefined;
  }
}

/** The callable names per shape — what a `recv.name(…)` may resolve to.  A
 *  field is deliberately absent: calling one is as invented as calling an
 *  unknown name. */
function buildMethodIndex(loom: EnrichedLoomModel): ShapeIndex {
  const index: ShapeIndex = new Map();
  for (const vo of loom.rootValueObjects) add(index, vo.name, names(vo.functions));
  for (const ctx of allContexts(loom)) {
    for (const agg of ctx.aggregates) {
      add(index, agg.name, [
        ...names(agg.functions),
        ...names(agg.operations),
        ...names(agg.creates),
        ...names(agg.destroys),
      ]);
      for (const part of agg.parts) add(index, part.name, names(part.functions));
    }
    for (const vo of ctx.valueObjects) add(index, vo.name, names(vo.functions));
    for (const ev of ctx.events) add(index, ev.name, []);
    for (const p of ctx.payloads) add(index, p.name, []);
  }
  return index;
}

/** Refuse a method call on a named shape that declares no such method.  Without
 *  it the invented name reaches the generated code as a call to a method that
 *  does not exist. */
function validateMethodResolution(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const index = buildMethodIndex(loom);
  const seen = new Set<string>();
  const report = (shape: string, member: string, source: string): void => {
    const methods = index.get(shape);
    if (!methods || methods.has(member)) return;
    const key = `${source}\u0000${shape}\u0000${member}`;
    if (seen.has(key)) return;
    seen.add(key);
    const known = [...methods].sort();
    diags.push({
      severity: "error",
      code: "loom.unknown-method",
      message: diagMessage("loom.unknown-method", {
        member,
        shape,
        known: known.join(", "),
        suggestion: nearestName(member, known),
      }),
      source,
    });
  };
  forEachModelExpr(loom, ({ expr, source }) => {
    if (expr.kind !== "method-call") return;
    if (expr.isCollectionOp || expr.isIntrinsicMatcher) return;
    const shape = shapeNameOf(expr.receiverType);
    if (!shape || shape === USER_SHAPE_NAME) return;
    report(shape, expr.member, source);
  });
  // A handler's `n.op(…)` statement is an `op-call` node, not a method-call
  // expression.  (A workflow's op-calls are `loom.workflow-unknown-operation`.)
  for (const ctx of allContexts(loom)) {
    eachContextBody(
      ctx,
      {
        "workflow-create": "a workflow's op-call is reported by `loom.workflow-unknown-operation`",
        "workflow-reactor": "a workflow's op-call is reported by `loom.workflow-unknown-operation`",
        expr: "a method call in an expression is reported by the walk above",
        stmts: "an `op-call` statement exists only in a workflow or handler body",
        test: "an `op-call` statement exists only in a workflow or handler body",
      },
      (b) => {
        if (b.form !== "workflow") return;
        for (const top of b.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "op-call") report(st.aggName, st.op, `${ctx.name}/${entryName(b)}`);
          });
        }
      },
    );
  }
}

export function validateMemberResolution(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  validateMethodResolution(loom, diags);
  const index = buildShapeIndex(loom);
  const seen = new Set<string>();
  // A `test e2e` body reads RESPONSE fields through the generated client;
  // `loom.e2e-unknown-response-field` owns those, naming the call behind the
  // binding — one diagnostic per mistake.  (Keyed the way `forEachModelExpr`
  // names an e2e test's expressions.)
  const e2eSources = new Set(
    loom.systems.flatMap((sys) => sys.e2eTests.map((t) => `${sys.name}/${t.name}`)),
  );
  forEachModelExpr(loom, ({ expr, source }) => {
    const e: ExprIR = expr;
    if (e.kind !== "member") return;
    // `expect(<x>).not.<matcher>()` — the negation marker, not a member of the
    // subject (the AST validator admits `.not` only there).
    if (e.member === "not") return;
    if (e2eSources.has(source)) return;
    const shape = shapeNameOf(e.receiverType);
    if (!shape || shape === USER_SHAPE_NAME) return;
    const members = index.get(shape);
    if (!members || members.has(e.member)) return;
    // One report per (site, shape, member): the same read can be visited
    // through two enumerations of one site (e.g. a derived on both sides).
    const key = `${source}\u0000${shape}\u0000${e.member}`;
    if (seen.has(key)) return;
    seen.add(key);
    diags.push({
      severity: "error",
      code: MEMBER_UNRESOLVED_CODE,
      message: diagMessage("loom.member-unresolved", {
        member: e.member,
        shape,
        known: [...members].sort().join(", "),
      }),
      source,
    });
  });
}
