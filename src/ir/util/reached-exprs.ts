import type {
  BoundedContextIR,
  DerivedIR,
  DomainServiceOperationIR,
  ExprIR,
  FunctionIR,
  TypeIR,
} from "../types/loom-ir.js";
import { foreignValueObjects } from "./reachable-types.js";
import { walkExprDeep, walkStmtExprsDeep } from "./walk.js";

/** What holds a body: the functions and derived fields it may use bare. */
export interface ExprOwner {
  readonly functions: readonly FunctionIR[];
  readonly derived?: readonly DerivedIR[];
}

/** Visit every expression `e` evaluates on `owner`: its own, and those inside the
 *  `function`s and `derived` fields of `owner` it uses, each followed once.  In a
 *  function's body a `param` ref is the function's own parameter; what the caller
 *  passes for it is in `e`.
 *
 *  With `ctx`, the walk also follows what `e` uses of other declarations: an operation
 *  of a domain service, and the functions and derived fields of a value object, a part
 *  or an aggregate.  `through` is what `e` itself names on the way to the expression. */
export function walkReachedExprs(
  e: ExprIR,
  owner: ExprOwner,
  visit: (e: ExprIR, through?: string) => void,
  ctx?: BoundedContextIR,
): void {
  const followed = new Set<unknown>();
  const typed = (t: TypeIR): ExprOwner | undefined => {
    if (!ctx) return undefined;
    if (t.kind === "optional") return typed(t.inner);
    if (t.kind === "valueobject")
      return [...ctx.valueObjects, ...foreignValueObjects(ctx)].find((v) => v.name === t.name);
    if (t.kind !== "entity") return undefined;
    return [...ctx.aggregates, ...ctx.aggregates.flatMap((a) => a.parts)].find(
      (a) => a.name === t.name,
    );
  };
  const look = (x: ExprIR, on: ExprOwner, through: string | undefined): void => {
    /** Follow `decl`, which `x` names as `label`, as a body of `at`. */
    const into = (
      decl: FunctionIR | DomainServiceOperationIR | undefined,
      at: ExprOwner,
      label: string,
    ): void => {
      if (!decl || followed.has(decl)) return;
      followed.add(decl);
      const visitIn = (n: ExprIR): void => look(n, at, through ?? label);
      const body = Array.isArray(decl.body) ? { stmts: decl.body } : decl.body;
      if ("expr" in body) walkExprDeep(body.expr, visitIn);
      else for (const s of body.stmts) walkStmtExprsDeep(s, visitIn);
    };
    const derived = (at: ExprOwner | undefined, name: string, label: string): void => {
      const d = at?.derived?.find((f) => f.name === name);
      if (!at || !d || followed.has(d)) return;
      followed.add(d);
      walkExprDeep(d.expr, (n) => look(n, at, through ?? label));
    };
    visit(x, through);
    if (x.kind === "ref" && x.refKind === "this-derived") derived(on, x.name, x.name);
    if (x.kind === "member") derived(typed(x.receiverType), x.member, `.${x.member}`);
    if (x.kind === "method-call") {
      const of = typed(x.receiverType);
      const fn = of?.functions.find((f) => f.name === x.member);
      if (of) into(fn, of, `.${x.member}(…)`);
    }
    if (x.kind !== "call") return;
    if (x.callKind === "function" || x.callKind === "workflow-fn") {
      const fn = on.functions.find((f) => f.name === x.name);
      into(fn, on, `${x.name}(…)`);
    }
    if (x.callKind === "domain-service") {
      const { service, op } = x.serviceRef;
      const services = ctx?.domainServices.filter((s) => s.name === service) ?? [];
      const decl = services.flatMap((s) => s.operations).find((o) => o.name === op);
      into(decl, { functions: [] }, `${service}.${op}(…)`);
    }
  };
  walkExprDeep(e, (x) => look(x, owner, undefined));
}
