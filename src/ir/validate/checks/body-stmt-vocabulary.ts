// ---------------------------------------------------------------------------
// Statement vocabulary of the bodies that do NOT ride the operation spine.
//
// An aggregate operation renders through `_stmt/target.ts` (or, on Phoenix,
// the vanilla operation emitter), whose vocabulary is the whole `StmtIR`
// union.  The event-sourced and workflow bodies have their own renderers, and
// what each position admits is declared here, once:
//
//  1. An APPLIER (`apply(e: E) { … }` on an event-sourced aggregate or an
//     `eventSourced` workflow) is a pure, replayable fold over the event, so
//     its vocabulary is target-neutral: state writes, local bindings, a
//     branch and a loop over a list it holds (`APPLIER_STMT_KINDS`; a workflow's
//     applier takes no loop, `loom.for-placement`).  `emit`, a call statement and a guard each
//     have their own code (`loom.applier-emits` / `loom.applier-impure-call` /
//     `loom.applier-guard`, with advice the author can act on); every other
//     kind — a `return` (an applier yields nothing), a bare expression
//     statement (a call made for its effect) — is `loom.applier-stmt-invalid`.
//     Not a target gap (no backend should render a `return` in a fold), hence
//     `-invalid`.
//
//  2. Across every aggregate and workflow body, an entity part is constructed
//     only inside the aggregate that owns it (`validatePartConstructionOwner`,
//     `loom.cross-aggregate-entity-part`).
//
// The per-BACKEND narrowings of these positions live with the Phoenix `if`
// shapes in `if-stmt-checks.ts` (an `if` in an applier, an event-sourced
// command body, or an early-`return` branch in a `function`) — the only ones
// left: every backend's reactor / event-triggered starter renders the whole
// `WorkflowStmtIR` vocabulary the workflow validators admit.
//
// `test/system/body-statement-census.test.ts` measures every
// (position × backend × statement kind) against these declarations: each cell
// renders or is refused, never crashes `generate`.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { perLoadReads } from "../../plan/first-value.js";
import { outsideCallClass } from "../../plan/ports.js";
import type { BoundedContextIR, ExprIR, StmtIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody, entryName } from "../../util/bodies.js";
import { type ExprOwner, walkReachedExprs } from "../../util/reached-exprs.js";
import {
  walkExprDeep,
  walkStmtChildren,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkTestStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The statement kinds an applier folds on every backend. */
export const APPLIER_STMT_KINDS: ReadonlySet<StmtIR["kind"]> = new Set([
  "assign",
  "add",
  "remove",
  "let",
  "if",
  "for-each",
]);

/** Why `s` can't sit in an applier body: the `loom.*` code it trips, or null
 *  when it folds. */
type ApplierRefusal = "emit" | "call" | "guard" | "vocabulary" | null;

function applierRefusal(s: StmtIR): ApplierRefusal {
  switch (s.kind) {
    case "emit":
      return "emit";
    case "call":
      return "call";
    case "precondition":
    case "requires":
      return "guard";
    // A statement `match` is refused in every applier (a pure fold) by
    // `loom.variant-match-placement`; it is not this file's to report twice.
    case "variant-match":
      return null;
    case "assign":
    case "add":
    case "remove":
    case "let":
    case "if":
    case "expression":
    case "return":
    case "append":
    case "for-each":
      return APPLIER_STMT_KINDS.has(s.kind) ? null : "vocabulary";
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

/** Human label for a refused kind in the vocabulary message. */
function kindLabel(s: StmtIR): string {
  return s.kind === "expression" ? "bare expression (a call made for its effect)" : `'${s.kind}'`;
}

/** `s` and every statement nested in its BRANCHES (`if` / `variant-match`
 *  bodies) — but not inside a block-bodied lambda: a `return` in
 *  `xs.map(x => { return x })` belongs to the lambda, not to the fold. */
function branchStmtsDeep(s: StmtIR, out: StmtIR[]): void {
  out.push(s);
  walkStmtChildren(
    s,
    () => {},
    (n) => branchStmtsDeep(n, out),
  );
}

/** The impure EXPRESSIONS an applier body holds, in source order: a
 *  repository read (`Owners.get(e.ref)` — a fold replays the stream, so a value
 *  read from current storage differs between the first apply and every
 *  replay), a factory create (`Owner.create(…)` — a new aggregate per replay),
 *  a resource, remote-api or port operation (I/O), and a read of the clock or
 *  of the caller, in the body or in what the body calls.  A statement kind is not
 *  enough: these sit in the VALUE of a `let`, an `if` condition or an
 *  assignment, all of which the vocabulary admits.  Deep, lambda blocks
 *  included. */
function applierImpureExprs(
  ctx: BoundedContextIR,
  owner: ExprOwner,
  statements: readonly StmtIR[],
): { calls: string[]; perLoad: string[] } {
  const repos = new Set(ctx.repositories.map((r) => r.name));
  const aggs = new Set(ctx.aggregates.map((a) => a.name));
  const calls: string[] = [];
  const perLoad: string[] = [];
  const impureCall = (e: ExprIR): string | undefined => {
    if (e.kind === "method-call" && e.receiver.kind === "ref" && e.receiver.refKind === "unknown") {
      const recv = e.receiver.name;
      if (repos.has(recv)) return `${recv}.${e.member}(…)`;
      return aggs.has(recv) && e.member === "create" ? `${recv}.create(…)` : undefined;
    }
    if (e.kind !== "call") return undefined;
    if (e.callKind === "repo-read") return `${e.repoRead.repo}.${e.name}(…)`;
    const outside = outsideCallClass(e);
    return outside?.via === "port" ? outside.label : outside && `${e.name}(…)`;
  };
  const judge = (e: ExprIR): void => {
    walkReachedExprs(
      e,
      owner,
      (x, through) => {
        const call = impureCall(x);
        if (call) calls.push(through ?? call);
      },
      ctx,
    );
    perLoad.push(...perLoadReads(e, owner, ctx));
  };
  const enter = (s: StmtIR): void => walkStmtChildren(s, judge, enter);
  statements.forEach(enter);
  return { calls: [...new Set(calls)], perLoad: [...new Set(perLoad)] };
}

/** Rule 4 of the event-sourcing discipline, for BOTH applier owners: an
 *  applier body is a pure fold.  Deep, so a refused kind inside a branch is
 *  caught exactly like one at the top of the body. */
export function validateApplierBodies(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // The fold discipline is an applier's alone: every other kind of body may
  // emit, call and guard.
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "applier" || b.form !== "stmts") return;
    // A non-event-sourced aggregate's appliers are refused whole
    // (`loom.applier-on-non-event-sourced`); their bodies are not checked.
    const wf = b.workflow;
    const agg = b.aggregate;
    if (wf ? !wf.eventSourced : agg?.persistedAs !== "eventLog") return;
    const owner = wf ? `workflow '${wf.name}'` : `aggregate '${agg?.name}'`;
    const source = `${ctx.name}/${wf?.name ?? agg?.name}`;
    const origin = wf ? wf.origin : agg?.origin;
    const statements = b.stmts;
    const { event } = b.decl;
    // The impurity codes look everywhere, lambda blocks included (an `emit`
    // is impure wherever it sits); the vocabulary looks at the fold's own
    // statements and their branches.
    const deep: StmtIR[] = [];
    for (const top of statements) walkStmtsDeep(top, (n) => deep.push(n));
    const own: StmtIR[] = [];
    for (const top of statements) branchStmtsDeep(top, own);
    const ownSet = new Set(own);
    const body = { functions: (wf ?? agg)?.functions ?? [], derived: agg?.derived };
    const impure = applierImpureExprs(ctx, body, statements);
    for (const what of impure.calls) {
      diags.push({
        severity: "error",
        code: "loom.applier-impure-call",
        message: diagMessage("loom.applier-impure-call#expression", {
          owner,
          event: event,
          what,
        }),
        source,
        origin,
      });
    }
    for (const what of impure.perLoad) {
      diags.push({
        severity: "error",
        code: "loom.applier-impure-call",
        message: diagMessage("loom.applier-impure-call#per-load", { owner, event, what }),
        source,
        origin,
      });
    }
    for (const stmt of deep) {
      const r = applierRefusal(stmt);
      const refusal = r === "vocabulary" && !ownSet.has(stmt) ? null : r;
      if (refusal === "emit") {
        diags.push({
          severity: "error",
          code: "loom.applier-emits",
          message: diagMessage("loom.applier-emits", { owner, event: event }),
          source,
          origin,
        });
      } else if (refusal === "call" && stmt.kind === "call") {
        diags.push({
          severity: "error",
          code: "loom.applier-impure-call",
          message: diagMessage("loom.applier-impure-call", {
            owner,
            event: event,
            stmtName: stmt.name,
          }),
          source,
          origin,
        });
      } else if (refusal === "guard") {
        diags.push({
          severity: "error",
          code: "loom.applier-guard",
          message: diagMessage("loom.applier-guard", {
            owner,
            event: event,
            kind: stmt.kind,
          }),
          source,
          origin,
        });
      } else if (refusal === "vocabulary") {
        diags.push({
          severity: "error",
          code: "loom.applier-stmt-invalid",
          message: diagMessage("loom.applier-stmt-invalid", {
            owner,
            event: event,
            kind: kindLabel(stmt),
            allowed: [...APPLIER_STMT_KINDS].join(" / ").replace("for-each", "for"),
          }),
          source,
          origin,
        });
      }
    }
  });
}

/** An entity part is constructed (`Line { … }`) only inside the aggregate that
 *  owns it.  Every backend builds a part through its owning aggregate's
 *  renderer — Java resolves the part off the rendering aggregate, the Phoenix
 *  fold projects it from the aggregate's own part list — and a part value has
 *  nowhere to go outside that aggregate anyway: a workflow's state cannot hold
 *  one and an operation cannot take one (`loom.entity-part-param-unsupported`).
 *  The same rule as an entity-part TYPE outside its aggregate, so it carries
 *  the same code. */
export function validatePartConstructionOwner(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  const ownerOf = new Map<string, string>();
  const partsOf = new Map<string, ReadonlySet<string>>();
  for (const agg of ctx.aggregates) {
    for (const p of agg.parts) ownerOf.set(p.name, agg.name);
    partsOf.set(agg.name, new Set(agg.parts.map((p) => p.name)));
  }
  const reported = new Set<string>();
  eachContextBody(ctx, {}, (b) => {
    // A seed row states the aggregate it builds, parts included.
    const owner = b.aggregate?.name ?? (b.kind === "seed" ? b.decl.aggregate : undefined);
    const own = (owner && partsOf.get(owner)) || new Set<string>();
    const where = holderOf(ctx, b);
    for (const root of bodyExprs(b)) {
      walkExprDeep(root, (e) => {
        if (e.kind !== "new" || own.has(e.partName)) return;
        const partOwner = ownerOf.get(e.partName);
        const key = `${where}|${e.partName}`;
        if (!partOwner || reported.has(key)) return;
        reported.add(key);
        diags.push({
          severity: "error",
          code: "loom.cross-aggregate-entity-part",
          message: diagMessage("loom.cross-aggregate-entity-part#construct", {
            where,
            name: e.partName,
            ownerName: partOwner,
          }),
          source: `${ctx.name}/${where}`,
        });
      });
    }
  });
}

/** Who holds a body, as the diagnostic names it. */
function holderOf(ctx: BoundedContextIR, b: Body): string {
  if (b.workflow) return `workflow '${b.workflow.name}'`;
  if (b.aggregate) return `aggregate '${b.aggregate.name}'`;
  if (b.kind === "command-handler") return `commandHandler '${entryName(b)}'`;
  if (b.kind === "query-handler") return `queryHandler '${entryName(b)}'`;
  return `'${b.source.slice(ctx.name.length + 1)}'`;
}

/** The root expressions of a body, whatever its form. */
function bodyExprs(b: Body): ExprIR[] {
  const out: ExprIR[] = [];
  const add = (e: ExprIR): void => {
    out.push(e);
  };
  switch (b.form) {
    case "expr":
      add(b.expr);
      break;
    case "stmts":
      for (const s of b.stmts) walkStmtExprsDeep(s, add);
      break;
    case "workflow":
      for (const s of b.stmts) walkWorkflowStmtExprsDeep(s, add);
      break;
    case "test":
      for (const s of b.stmts) walkTestStmtExprsDeep(s, add);
      break;
  }
  return out;
}
