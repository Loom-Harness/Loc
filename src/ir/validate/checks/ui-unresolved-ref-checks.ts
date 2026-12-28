// -------------------------------------------------------------------------
// `loom.unresolved-page-ref` — a bare name in a ui body that names nothing.
//
// A bare name resolves at emit time against the route params, the `state { }`
// fields, the `derived` bindings, an enclosing lambda's parameter, a store
// field, an enum value or a `let`.  Anything else lowers to `refKind:
// "unknown"`, and the walker emits a comment or `undefined` in its place: the
// page compiles with the content gone.
//
// Every expression a ui holds is read, whatever primitive, lambda, `match` arm
// or statement it stands in, so a new primitive or slot is covered without a
// row here.  The rule instead names the few positions where an unresolved name
// is right (a declaration's name) or is another check's to report.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { snake } from "../../../util/naming.js";
import { WALKER_PRIMITIVE_ARG_FORMS } from "../../../util/walker-primitive-arg-forms.js";
import { walkerPrimitiveArgValues } from "../../../util/walker-primitive-arg-values.js";
import { isWalkerPrimitive, WALKER_READ_PRIMITIVES } from "../../../util/walker-primitive-names.js";
import type { ComponentIR, ExprIR, PageIR, StmtIR, StoreIR } from "../../types/loom-ir.js";
import { allHostBodies } from "../../util/bodies.js";
import {
  walkExprDeep,
  walkExprStmtsDeep,
  walkStmtDeep,
  walkStmtExprsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { ACTION_HANDLER_SLOTS, namedArg } from "./ui-checks-shared.js";

/** The slots that name a DECLARATION (an aggregate, an operation, a workflow), not a value.  Each has its own check for a name that declares
 *  nothing. */
const DECLARATION_SLOTS: Readonly<Record<string, readonly string[]>> = {
  CreateForm: ["of"],
  OperationForm: ["of", "op"],
  DestroyForm: ["of"],
  WorkflowForm: ["runs"],
  IdLink: ["of"],
};

type Call = Extract<ExprIR, { kind: "call" }>;
type Ref = Extract<ExprIR, { kind: "ref" }>;

/** True when argument `slot` of `call` is not a value read, or its bare name is
 *  already another check's to report. */
function slotIsOwned(call: Call, slot: string): boolean {
  if (call.callKind !== "free") return false;
  if (!isWalkerPrimitive(call.name)) return false; // a component's own parameter
  return (
    DECLARATION_SLOTS[call.name]?.includes(slot) === true ||
    // `loom.unresolved-action-ref`
    ACTION_HANDLER_SLOTS.some((s) => s === slot) ||
    // `loom.page-primitive-arg-form`
    WALKER_PRIMITIVE_ARG_FORMS[call.name]?.[slot] !== undefined ||
    // `loom.page-primitive-unknown-arg-value`
    walkerPrimitiveArgValues(call.name, slot) !== undefined
  );
}

/** What a receiver chain starts from. */
function chainHead(e: ExprIR): ExprIR {
  let cur = e;
  while (cur.kind === "member" || cur.kind === "method-call" || cur.kind === "paren")
    cur = cur.kind === "paren" ? cur.inner : cur.receiver;
  return cur;
}

/** The nodes under `e` that are right as they are, or another check's to report. */
function claimedBy(e: ExprIR, heads: ReadonlySet<string>): ExprIR[] {
  if (e.kind === "method-call") {
    // `loom.method-call-unresolved-receiver`
    return [chainHead(e)];
  }
  if (e.kind === "member") {
    const head = chainHead(e);
    if (head.kind !== "ref") return [];
    // `<any name>.Order.all` reads `Order`: the walker looks at the declaration
    // and not at what stands before it.
    const qualifies = e.receiver === head && heads.has(e.member);
    return qualifies || heads.has(head.name) ? [head] : [];
  }
  if (e.kind !== "call") return [];
  const owned = e.args.filter((_, i) => {
    const slot = e.argNames?.[i];
    return slot !== undefined && slotIsOwned(e, slot);
  });
  // `loom.ui-read-unresolved` reports what a read starts from; its arguments
  // are values like any other.
  const read = WALKER_READ_PRIMITIVES.has(e.name) ? namedArg(e, "of") : undefined;
  return [...owned, ...(read ? [chainHead(read)] : []), ...pageTarget(e)];
}

/** The page a `navigate(…)` goes to, in either form lowering gives the call: a
 *  bare name there is a route, never a value. */
function pageTarget(call: { name: string; args: readonly ExprIR[] }): Ref[] {
  const target = call.name === "navigate" ? call.args[0] : undefined;
  return target?.kind === "ref" ? [target] : [];
}

/** The name the author misspelled.  An unresolved `can o.op(…)` is one ref that
 *  spells the query: it is `o` unless that is an api, whose missing probe is
 *  `loom.api-call-unrouted-probe`; a missing `op` is the language layer's. */
function unresolvedName(name: string, heads: ReadonlySet<string>): string | undefined {
  if (!name.startsWith("can ")) return name;
  const [receiver, op] = name.slice("can ".length).split(".");
  return op === undefined || receiver === undefined || heads.has(receiver) ? undefined : receiver;
}

/** Reject every bare name of a page, component, frame or store that resolves to
 *  nothing.  One diagnostic per (host, name): a page spelling the same typo
 *  three times made one mistake.  `heads` are the declarations that may start a
 *  member read (`Status.Open`, `Shop.Order.all`). */
export function checkUnresolvedRefs(
  host: PageIR | ComponentIR | StoreIR,
  where: string,
  heads: ReadonlySet<string>,
  /** Page name → its route, the targets of `navigate`. */
  pages: ReadonlyMap<string, string>,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>(scopeNames(host));
  const claimed = new Set<ExprIR>();
  // A parent is visited before its children, so a claim is made in time.
  const visit = (e: ExprIR): void => {
    // The shared walk takes `onClick: ship(row.id)` for a leaf.
    if (e.kind === "action-ref") for (const a of e.callArgs ?? []) walkExprDeep(a, visit);
    for (const c of claimedBy(e, heads)) claimed.add(c);
    if (e.kind !== "ref" || e.refKind !== "unknown") return;
    const name = unresolvedName(e.name, heads);
    if (name === undefined || claimed.has(e) || flagged.has(name)) return;
    flagged.add(name);
    diags.push({
      severity: "error",
      code: "loom.unresolved-page-ref",
      message: diagMessage("loom.unresolved-page-ref", { name }),
      source: where,
      origin: "origin" in host ? host.origin : undefined,
    });
  };
  const exprs: ExprIR[] = [];
  const stmts: StmtIR[] = [];
  allHostBodies(host, (b) => {
    // A gate that names nothing is `loom.ui-gate-expr-unsupported`; the menu is
    // the scaffold's own.
    if (b.kind === "page-gate" || b.kind === "menu-meta") return;
    if (b.form === "expr") exprs.push(b.expr);
    else if (b.form === "stmts") stmts.push(...b.stmts);
  });
  const checkTarget = (target: Ref): void => {
    const path = `/${snake(target.name)}`;
    if (target.refKind !== "unknown" || pages.has(target.name) || flagged.has(target.name)) return;
    // The walker takes a name it does not know for the path of that name, which
    // may be a page's.
    if ([...pages.values()].some((r) => r === path || /^\/:[^/]+$/.test(r))) return;
    flagged.add(target.name);
    diags.push({
      severity: "error",
      code: "loom.page-navigate-unknown",
      message: diagMessage("loom.page-navigate-unknown", {
        name: target.name,
        path,
        suggestion: nearestName(target.name, [...pages.keys()]),
      }),
      source: where,
      origin: "origin" in host ? host.origin : undefined,
    });
  };
  const claimTarget = (s: StmtIR): void => {
    if (s.kind !== "call") return;
    for (const c of pageTarget(s)) {
      claimed.add(c);
      checkTarget(c);
    }
  };
  for (const e of exprs) walkExprStmtsDeep(e, claimTarget);
  for (const s of stmts) walkStmtDeep(s, claimTarget);
  for (const e of exprs) walkExprDeep(e, visit);
  for (const s of stmts) walkStmtExprsDeep(s, visit);
}

/** The names the walker binds by name alone, whatever lowering made of the ref:
 *  a scaffolded page gets its `id` parameter after its body was lowered. */
function scopeNames(host: PageIR | ComponentIR | StoreIR): string[] {
  const params = "params" in host ? host.params.map((p) => p.name) : [];
  const route = "route" in host ? (host.route ?? "") : "";
  const segments = route.split("/").filter((s) => s.startsWith(":"));
  return [...params, ...segments.map((s) => s.slice(1))];
}
