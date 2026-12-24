// Domain-service emission (TS / Hono) — domain-services.md, v1 Shape A.
//
// Each `domainService Pricing { operation quote(...) {...} }` lowers to
// module-level pure functions gathered into one exported const object (a
// `namespace` is non-erasable syntax, which node's type-stripping and
// `erasableSyntaxOnly` reject):
//
//   function pricing_quote(cart: Cart, customer: Customer): Money { ... }
//   export const Pricing = { quote: pricing_quote } as const;
//
// Every function carries an explicit return type (`void` when the operation
// declares none), so a body that calls a sibling through `Pricing.x(...)` does
// not make the const's type circular.
//
// The operation bodies render through the shared TS statement/expression
// path (`renderTsStatements` / `renderTsExpr`) — parameters resolve as
// bare locals (refKind `param`), there is no `this`.  An `or`-union return
// reuses the EXACT exception-less union shape the aggregate operations emit
// (`renderOperationReturnType`): `{ type: "Ok"; ... } | { type:
// "CouponExpired"; ... }` — no new union machinery.
//
// A member call from anywhere (`Pricing.quote(cart, customer)`) is rendered
// by `TS_TARGET.domainServiceCall` (render-expr.ts) → `Pricing.quote(...)`.
//
// The names a signature or a body needs are written as references, and the
// import finalizer derives the header from them.

import type {
  BoundedContextIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  ExprIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { readReposForOperation } from "../../../ir/util/domain-service-read-repos.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { refType, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { DOMAIN_NAMES, tsServiceOpFn, tsServiceSiblingScope } from "../../_symbols/plan.js";
import { aggregateModule, barrel, NODE_MODULES } from "../layout.js";
import { renderTsType, type TsRenderContext } from "../render-expr.js";
import { MODULE_TYPES } from "../render-module-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { PORT_POOL_MODULE, repoPortName } from "../repository-port-builder.js";
import { renderOperationReturnType } from "./aggregate.js";

/** Emit the `domain/services.ts` file for a context's domain services, or
 *  `undefined` when the context declares none. */
export function renderDomainServices(ctx: BoundedContextIR): string | undefined {
  if (ctx.domainServices.length === 0) return undefined;

  return (
    lines(
      "// Domain services — stateless pure calculators (domain-services.md).",
      "// Auto-generated: do not edit.",
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("ids")),
      tsImportSlot(NODE_MODULES.errors),
      tsImportSlot(barrel("value-objects")),
      ...ctx.aggregates.map((a) => tsImportSlot(aggregateModule(a.name))),
      tsImportSlot(PORT_POOL_MODULE),
      "",
      ctx.domainServices.map((svc) => renderService(svc, ctx)).join("\n"),
    ) + "\n"
  );
}

/** The domain-service NAMESPACE names an expression set calls — the import
 *  surface a module needs from `domain/services` for those expressions.
 *
 *  For the emission sites whose IR is a bare `ExprIR` rather than a statement
 *  body: a hoisted `requires` authorization gate (`src/ir/util/op-gates.ts`), a
 *  `when` state gate, a find's read gate.  Those render INTO the routes module
 *  while the module's import block was derived only from the operation BODIES
 *  the gates had just been hoisted out of — ledger row `F2-CB-C7`:
 *  `if (!(Rules.fee(__loaded.quantity) === 0))` against a file that never
 *  imported `Rules`, a TS2304 in a project that generated and validated clean.
 *
 *  Rides `walkExprDeep` rather than a local child enumeration, so a gate whose
 *  service call hides inside a `match` arm or a list literal is still seen. */
export function domainServiceNamesInExprs(exprs: readonly (ExprIR | undefined)[]): string[] {
  const names = new Set<string>();
  for (const e of exprs) {
    if (!e) continue;
    walkExprDeep(e, (node) => {
      if (node.kind === "call" && node.callKind === "domain-service" && node.serviceRef) {
        names.add(node.serviceRef.service);
      }
    });
  }
  return [...names].sort();
}

function renderService(svc: DomainServiceIR, ctx: BoundedContextIR): string {
  const fnName = (op: DomainServiceOperationIR): string => tsServiceOpFn(svc.name, op.name);
  const scope: TsRenderContext = {
    thisName: "this",
    ...MODULE_TYPES,
    freeCall: tsServiceSiblingScope(svc),
  };
  return lines(
    ...svc.operations.map((op) => renderOperation(op, fnName(op), ctx, scope)),
    `export const ${svc.name} = {`,
    ...svc.operations.map((op) => `  ${lowerFirst(op.name)}: ${fnName(op)},`),
    "} as const;",
    "",
  );
}

/** A type a service names: an aggregate or a part comes from its aggregate's
 *  module, a value object or an enum from the context's barrel. */
function serviceType(t: TypeIR, ctx: BoundedContextIR): string {
  return renderTsType(t, (kind, name) => {
    if (kind !== "entity") return refType(tsNamed(barrel("value-objects"), name));
    const owner = ctx.aggregates.find((a) => a.parts.some((p) => p.name === name));
    return refType(tsNamed(aggregateModule(owner?.name ?? name), name));
  });
}

function renderOperation(
  op: DomainServiceOperationIR,
  fnName: string,
  ctx: BoundedContextIR,
  scope: TsRenderContext,
): string {
  // Read-repo parameters (domain-services.md rev. 4): a `reading`-tier
  // op takes one repository handle per repo it reads, AHEAD of the user params —
  // `accounts: AccountRepository` — exactly the handle the body's `repo-read`
  // arms render against (`await accounts.byHolder(holder)`) and the orchestrating
  // workflow supplies.  Each read-repo repository read makes the operation
  // `async` (the repo methods are awaited), and its return type is wrapped in a
  // Promise.
  const typeText = (t: TypeIR): string => serviceType(t, ctx);
  const ports = readReposForOperation(op);
  const portParams = ports.map(
    (p) =>
      `${lowerFirst(p.repo)}: ${refType(tsNamed(PORT_POOL_MODULE, repoPortName(p.aggregate)))}`,
  );
  const userParams = op.params.map(
    (p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${typeText(p.type)}`,
  );
  const params = [...portParams, ...userParams].join(", ");
  const isReading = ports.length > 0;
  const kw = isReading ? "async function" : "function";
  const inner = op.returnType ? renderOperationReturnType(op.returnType, ctx, typeText) : "void";
  const ret = isReading ? `Promise<${inner}>` : inner;
  return lines(
    `${kw} ${fnName}(${params}): ${ret} {`,
    renderTsStatements(op.body, false, undefined, scope),
    "}",
    "",
  );
}
