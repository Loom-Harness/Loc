// ---------------------------------------------------------------------------
// `loom.elixir-match-stmt-unsupported` — the statement `match` sub-shapes
// Phoenix cannot render.
//
// A `match` whose arms run statements is legal in an aggregate operation /
// `create` / `destroy`, a domain-service operation, a workflow `create` / `on`
// and a `commandHandler` / `queryHandler` body.  The vanilla Phoenix emitters
// render it in each:
//
//   * an operation body threads its rebound `record` through a value-producing
//     `case` (`vanilla/match-stmt-emit.ts`): every clause ends in `record`, and
//     the whole expression rebinds it;
//   * a domain-service body is a tail value, so a tail `match` whose every arm
//     `return`s IS the function's value;
//   * a workflow / handler body is a `with`-chain, so the `match` is one
//     `{:ok, _} <- (case … end)` clause whose arms end in `{:ok, _}` (or the
//     first `{:error, _}` they hit).
//
// A union subject's runtime value is the tagged tuple an `or`-returning call
// answers — `{:ok, value}` for the success variant, `{:error, "Tag", fields}`
// for an `error` one — so each arm is a tuple pattern; a `T?` subject is a
// presence `if`.
//
// FIVE sub-shapes stay refused, each with its own `#slug`:
//
//   * `#return-in-arm` — a `return` in an arm of an operation body, or a
//     non-tail one in a domain-service body: an Elixir body has no early exit.
//   * `#guard-in-arm` — a `precondition` / `requires` in an arm of an
//     operation or domain-service body: the op path hoists guards into a
//     leading `with :ok <- ensure(…)` chain (403 / 422); a nested one would
//     fall through to the inline `raise` and answer 500.
//   * `#arm-statement` — a statement kind outside the closed arm vocabulary
//     (an `emit`, a provenanced write): the supporting machinery is decided
//     by one-level scans of the body.
//   * `#event-sourced` — any statement `match` in an event-sourced command
//     body, which is sorted into `with`-clauses / `let`s / an `events = […]`
//     list rather than rendered as a statement sequence.  (An `eventSourced`
//     workflow's handlers render on the reactor `with`-chain like any other.)
//   * `#multi-success` — a union subject with more than one non-error
//     variant.  The success value travels bare in `{:ok, value}`, so two
//     success variants are indistinguishable at runtime.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import { withoutScaffoldedHandlers } from "../../plan/frozen-scaffold.js";
import { typeKey, variantTag } from "../../stdlib/unions.js";
import type {
  BoundedContextIR,
  EnrichedLoomModel,
  StmtIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody, entryName } from "../../util/bodies.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { walkStmtDeep, walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { ownerHosts } from "./shared.js";

/** True when any statement reachable from `s` (itself included, and inside a
 *  block-body lambda it carries) matches `pred`.  Rides `walkStmtDeep` rather
 *  than hand-enumerating children — the `ir-walk-census` rule. */
function anyStmtDeep(s: StmtIR, pred: (n: StmtIR) => boolean): boolean {
  let found = false;
  walkStmtDeep(s, (n) => {
    if (pred(n)) found = true;
  });
  return found;
}

/** How the vanilla Phoenix emitters render the body a statement `match` sits
 *  in — which is what decides whether a given arm shape is expressible there.
 *
 *  - `"operation"` — an aggregate operation body (`operation-returns-emit.ts`,
 *    reused by `context-emit.ts` + `document-emit.ts`).  The body threads a
 *    REBOUND `record` and the caller APPENDS a persist / success tail after it,
 *    so an arm may assign (rebinding through the value-producing `case`) but
 *    cannot `return` early.
 *  - `"value"` — a pure `function` body (`function-emit.ts`) or a
 *    `domainService` operation body (`domain-service-emit.ts`).  Nothing is
 *    appended: the body's value IS its tail expression, so a TAIL `match`
 *    whose every arm ends in `return` renders exactly (the `case` becomes the
 *    function's value).
 *  - `"event-sourced"` — an ES command body (`eventsourced-emit.ts`), which is
 *    not rendered as a statement sequence at all. */
export type ElixirIfBodyKind = "operation" | "value" | "event-sourced";

/** True when a statement `match` runs a block on every value its subject can
 *  hold: it has an `else`, or its arms name every variant (both sides of a
 *  `T?`).  A match that does not cover its subject runs nothing on the
 *  uncovered values — in a tail-value body that path answers `nil`. */
function matchCoversSubject(s: Extract<StmtIR, { kind: "variant-match" }>): boolean {
  if (s.elseBody) return true;
  const named = new Set(s.arms.map((a) => typeKey(a.varType)));
  const t = s.subjectType;
  if (t?.kind === "optional")
    return named.has(typeKey(t.inner)) && named.has(typeKey({ kind: "none" }));
  if (t?.kind === "union") return t.variants.every((v) => named.has(typeKey(v)));
  return false;
}

/** Every `return` reachable in `stmts` is in TAIL position of its own block —
 *  the shape a `"value"` body can render, because the block's last expression
 *  IS its value.  A non-tail `return` (or a tail `if` missing its `else`, or a
 *  tail `match` that does not cover its subject, whose uncovered path would
 *  answer `nil` instead of a branch's value) is not. */
export function returnsAreTailOnly(stmts: readonly StmtIR[]): boolean {
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i]!;
    const isLast = i === stmts.length - 1;
    if (s.kind === "return") {
      if (!isLast) return false;
      continue;
    }
    if (s.kind === "if") {
      if (!isLast) {
        if (anyStmtDeep(s, (n) => n.kind === "return")) return false;
        continue;
      }
      if (!s.elseBody || s.elseBody.length === 0) {
        return !anyStmtDeep(s, (n) => n.kind === "return");
      }
      if (!returnsAreTailOnly(s.thenBody)) return false;
      if (!returnsAreTailOnly(s.elseBody)) return false;
      continue;
    }
    if (s.kind === "variant-match") {
      if (!isLast || !matchCoversSubject(s)) {
        if (anyStmtDeep(s, (n) => n.kind === "return")) return false;
        continue;
      }
      if (!s.arms.every((a) => returnsAreTailOnly(a.body))) return false;
      if (s.elseBody && !returnsAreTailOnly(s.elseBody)) return false;
      continue;
    }
    if (anyStmtDeep(s, (n) => n.kind === "return")) return false;
  }
  return true;
}

export type ElixirMatchRefusal =
  | "return-in-arm"
  | "guard-in-arm"
  | "arm-statement"
  | "event-sourced"
  | "multi-success";

/** The statement kinds an arm may contain, per body kind — a CLOSED
 *  vocabulary: a new `StmtIR` kind is refused in an arm until someone decides
 *  what it means there. */
const ARM_VOCABULARY: Readonly<Record<ElixirIfBodyKind, ReadonlySet<StmtIR["kind"]>>> = {
  operation: new Set([
    "assign",
    "add",
    "remove",
    "let",
    "expression",
    "call",
    "if",
    "variant-match",
  ]),
  value: new Set(["let", "expression", "return", "if", "call", "variant-match"]),
  "event-sourced": new Set([]),
};

/** True when `tag` names an `error` payload of `ctx` — the variants that ride
 *  `{:error, "Tag", fields}` rather than `{:ok, value}`. */
function errorTagOf(ctx: Pick<BoundedContextIR, "payloads">): (tag: string) => boolean {
  const errors = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  return (tag) => errors.has(tag);
}

/** True when a union subject has two or more non-error variants — the shape
 *  whose success values cannot be told apart at runtime.  A `T?` (absence)
 *  subject is a presence check and never trips it. */
function matchHasSeveralSuccessVariants(
  subjectType: TypeIR | undefined,
  subjectShape: "absence" | undefined,
  ctx: Pick<BoundedContextIR, "payloads">,
): boolean {
  if (subjectShape === "absence" || subjectType?.kind !== "union") return false;
  const isError = errorTagOf(ctx);
  return subjectType.variants.filter((v) => !isError(variantTag(v))).length > 1;
}

/** The `#slug` of the `loom.elixir-match-stmt-unsupported` sub-shape the
 *  statement `match`es in an operation / domain-service body trip, or
 *  `undefined` when the vanilla renderers render every one of them.
 *
 *  Exported so the Elixir emitters' defensive arms classify with the SAME
 *  predicate the gate uses. */
export function elixirMatchRefusal(
  stmts: readonly StmtIR[],
  kind: ElixirIfBodyKind,
  ctx: Pick<BoundedContextIR, "payloads">,
): ElixirMatchRefusal | undefined {
  let sawMatch = false;
  let multiSuccess = false;
  let guardInArm = false;
  let outOfVocabulary = false;
  let returnInArm = false;
  const allowed = ARM_VOCABULARY[kind];
  for (const top of stmts) {
    walkStmtDeep(top, (n) => {
      if (n.kind !== "variant-match") return;
      sawMatch = true;
      if (matchHasSeveralSuccessVariants(n.subjectType, n.subjectShape, ctx)) multiSuccess = true;
      const arms = [...n.arms.flatMap((a) => a.body), ...(n.elseBody ?? [])];
      for (const b of arms) {
        if (anyStmtDeep(b, (m) => m.kind === "precondition" || m.kind === "requires")) {
          guardInArm = true;
        }
        if (anyStmtDeep(b, (m) => m.kind === "return")) returnInArm = true;
        if (
          anyStmtDeep(b, (m) => {
            // A guard and a `return` each have their own arm, with advice the
            // author can act on.
            if (m.kind === "precondition" || m.kind === "requires") return false;
            if (m.kind === "return") return false;
            if (!allowed.has(m.kind)) return true;
            // A PROVENANCED write renders, but `opHasProvSite` scans top-level
            // statements only.
            return (
              (m.kind === "assign" || m.kind === "add" || m.kind === "remove") &&
              m.prov !== undefined
            );
          })
        ) {
          outOfVocabulary = true;
        }
      }
    });
  }
  if (!sawMatch) return undefined;
  if (kind === "event-sourced") return "event-sourced";
  if (multiSuccess) return "multi-success";
  if (guardInArm) return "guard-in-arm";
  if (outOfVocabulary) return "arm-statement";
  if (!returnInArm) return undefined;
  // A `return` in an arm is an early exit; only a tail-value body whose every
  // `return` is already in tail position renders it.
  if (kind === "value" && returnsAreTailOnly(stmts)) return undefined;
  return "return-in-arm";
}

/** The `#slug` for the statement `match`es of a workflow / handler body.  Its
 *  arms render through the same `with`-chain machinery as an `if let` branch
 *  (guards, op calls and nested control flow included; a `return` there is
 *  refused on every backend), so only the subject shape can be refused. */
function elixirWorkflowMatchRefusal(
  stmts: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "payloads">,
): ElixirMatchRefusal | undefined {
  let sawMatch = false;
  let multiSuccess = false;
  for (const top of stmts) {
    walkWorkflowStmtsDeep(top, (n) => {
      if (n.kind !== "variant-match") return;
      sawMatch = true;
      if (matchHasSeveralSuccessVariants(n.subjectType, n.subjectShape, ctx)) multiSuccess = true;
    });
  }
  if (!sawMatch) return undefined;
  return multiSuccess ? "multi-success" : undefined;
}

export function validateElixirMatchStatements(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    // context name → the elixir deployable that emits it (first one wins; the
    // message names a concrete deployable so the author can find it).
    const elixirHost = ownerHosts(
      sys.deployables,
      "stmt:match-arm-shape@body",
      "loom.elixir-match-stmt-unsupported",
    );
    if (elixirHost.size === 0) continue;
    for (const mod of sys.subdomains) {
      for (const ctx of mod.contexts) {
        const depName = elixirHost.get(ctx.name);
        if (!depName) continue;
        // One `diags.push` per `#slug`, each `diagMessage` a literal key with an
        // object-literal params bag — the shape `diagnostic-catalog.test.ts`
        // and `diagnostic-message-hygiene.test.ts` read.
        const push = (where: string, slug: ElixirMatchRefusal): void => {
          const source = `${ctx.name}/${where}`;
          if (slug === "return-in-arm") {
            diags.push({
              severity: "error",
              code: "loom.elixir-match-stmt-unsupported",
              message: diagMessage("loom.elixir-match-stmt-unsupported#return-in-arm", {
                where,
                name: depName,
              }),
              source,
            });
          } else if (slug === "guard-in-arm") {
            diags.push({
              severity: "error",
              code: "loom.elixir-match-stmt-unsupported",
              message: diagMessage("loom.elixir-match-stmt-unsupported#guard-in-arm", {
                where,
                name: depName,
              }),
              source,
            });
          } else if (slug === "event-sourced") {
            diags.push({
              severity: "error",
              code: "loom.elixir-match-stmt-unsupported",
              message: diagMessage("loom.elixir-match-stmt-unsupported#event-sourced", {
                where,
                name: depName,
              }),
              source,
            });
          } else if (slug === "multi-success") {
            diags.push({
              severity: "error",
              code: "loom.elixir-match-stmt-unsupported",
              message: diagMessage("loom.elixir-match-stmt-unsupported#multi-success", {
                where,
                name: depName,
              }),
              source,
            });
          } else {
            diags.push({
              severity: "error",
              code: "loom.elixir-match-stmt-unsupported",
              message: diagMessage("loom.elixir-match-stmt-unsupported#arm-statement", {
                where,
                name: depName,
              }),
              source,
            });
          }
        };
        // The host is frozen: it emits no handler `handlers` wrote.
        const host = sys.deployables.find((d) => d.name === depName);
        const view =
          host && factsFor(host.platform)?.frozen ? withoutScaffoldedHandlers(ctx, sys.apis) : ctx;
        for (const { where, slug } of matchArmShapeRefusals(view)) push(where, slug);
      }
    }
  }
}

/** Every statement `match` in a body of `ctx` whose arm shape the Phoenix
 *  renderers cannot carry, with its `#slug` — the uses of
 *  `stmt:match-arm-shape@body`. */
export function matchArmShapeRefusals(
  ctx: BoundedContextIR,
): { where: string; slug: ElixirMatchRefusal }[] {
  const out: { where: string; slug: ElixirMatchRefusal }[] = [];
  const flag = (where: string, stmts: readonly StmtIR[], kind: ElixirIfBodyKind): void => {
    const slug = elixirMatchRefusal(stmts, kind, ctx);
    if (slug) out.push({ where, slug });
  };
  const flagWorkflow = (where: string, stmts: readonly WorkflowStmtIR[]): void => {
    const slug = elixirWorkflowMatchRefusal(stmts, ctx);
    if (slug) out.push({ where, slug });
  };
  // A workflow reports once, over all its creates and reactors together.
  const workflows = new Map<string, WorkflowStmtIR[]>();
  eachContextBody(
    ctx,
    {
      expr: "an expression holds no statement `match`",
      test: "a test statement has no `match` form",
      applier: "a statement `match` in a fold is `loom.variant-match-placement`",
      "projection-fold": "a statement `match` in a fold is `loom.variant-match-placement`",
      function: "a statement `match` in a `function` is `loom.variant-match-placement`",
      observer: "`observe` is refused on Phoenix (`loom.target-frozen-unsupported`)",
      action: "a ui action is not a context body",
    },
    (b) => {
      if (b.form === "workflow") {
        if (b.workflow) {
          const all = workflows.get(b.workflow.name) ?? [];
          all.push(...b.stmts);
          workflows.set(b.workflow.name, all);
        } else {
          const owner = b.kind === "query-handler" ? "queryHandler" : "commandHandler";
          flagWorkflow(`${owner} '${entryName(b)}'`, b.stmts);
        }
        return;
      }
      if (b.form !== "stmts") return;
      const source = b.source.slice(ctx.name.length + 1).replace("/", ".");
      if (!b.aggregate) {
        flag(`domainService operation '${source}'`, b.stmts, "value");
        return;
      }
      // An event-sourced command body is not a statement sequence at all.
      const kind = aggregateIsEventSourced(b.aggregate) ? "event-sourced" : "operation";
      flag(`${b.kind} '${b.aggregate.name}.${entryName(b)}'`, b.stmts, kind);
    },
  );
  for (const [name, stmts] of workflows) flagWorkflow(`workflow '${name}'`, stmts);
  return out;
}
