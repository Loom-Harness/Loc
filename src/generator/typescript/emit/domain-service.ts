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

import { serviceOpReadRepos } from "../../../ir/plan/index.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import type {
  BoundedContextIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { walkStmtsDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { refType, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import {
  DOMAIN_NAMES,
  tsRepoHandle,
  tsServiceOpFn,
  tsServiceSiblingScope,
} from "../../_symbols/plan.js";
import { readOnlyRow } from "../gates-builder.js";
import { aggregateModule, barrel, NODE_MODULES } from "../layout.js";
import { renderTsType, rowsOf, type TsRenderContext } from "../render-expr.js";
import { MODULE_TYPES } from "../render-module-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import { renderOperationReturnType } from "./aggregate.js";

/** Emit the `domain/services.ts` file for a context's domain services, or
 *  `undefined` when the context declares none. */
export function renderDomainServices(ctx: BoundedContextIR): string | undefined {
  if (ctx.domainServices.length === 0) return undefined;

  return (
    lines(
      "// Domain services — stateless pure calculators.",
      "// Auto-generated: do not edit.",
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("ids")),
      tsImportSlot(NODE_MODULES.errors),
      tsImportSlot(barrel("value-objects")),
      ...ctx.aggregates.map((a) => tsImportSlot(aggregateModule(a.name))),
      repoPortImportSlot(),
      "",
      ctx.domainServices.map((svc) => renderService(svc, ctx)).join("\n"),
    ) + "\n"
  );
}

function renderService(svc: DomainServiceIR, ctx: BoundedContextIR): string {
  const fnName = (op: DomainServiceOperationIR): string =>
    tsServiceOpFn(ctx.domainServices, svc.name, op.name);
  const scope: TsRenderContext = {
    thisName: "this",
    ...MODULE_TYPES,
    freeCall: tsServiceSiblingScope(ctx.domainServices, svc),
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
    readOnlyRows: rowsOf(ctx),
  };
  return lines(
    ...svc.operations.map((op) => renderOperation(svc, op, fnName(op), ctx, scope)),
    `export const ${svc.name} = {`,
    ...svc.operations.map((op) => `  ${lowerFirst(op.name)}: ${fnName(op)},`),
    "} as const;",
    "",
  );
}

/** A type in a service's signature.  A service changes no row, so an aggregate is
 *  the read-only one: a body hands over the row it loaded or changed as it is.
 *  A part comes from its aggregate's module, a value object or an enum from the
 *  context's barrel. */
function serviceType(t: TypeIR, ctx: BoundedContextIR): string {
  return renderTsType(t, (kind, name) => {
    if (kind !== "entity") return refType(tsNamed(barrel("value-objects"), name));
    const agg = ctx.aggregates.find((a) => a.name === name);
    if (agg) return readOnlyRow(agg, ctx);
    const owner = ctx.aggregates.find((a) => a.parts.some((p) => p.name === name));
    return refType(tsNamed(aggregateModule(owner?.name ?? name), name));
  });
}

/** The parameter an operation takes each repository in: the repository's own
 *  handle, unless the operation binds that name itself (`let rows = Row.all(…)`),
 *  which would redeclare it. */
function portHandles(op: DomainServiceOperationIR): (repoName: string) => string {
  const taken = new Set(op.params.map((p) => DOMAIN_NAMES.ts.binding(p.name)));
  for (const st of op.body)
    walkStmtsDeep(st, (s) => {
      if (s.kind === "let") taken.add(DOMAIN_NAMES.ts.binding(s.name));
    });
  return (repoName) => {
    let handle = tsRepoHandle(repoName);
    while (taken.has(handle)) handle = `${handle}Repo`;
    return handle;
  };
}

function renderOperation(
  svc: DomainServiceIR,
  op: DomainServiceOperationIR,
  fnName: string,
  ctx: BoundedContextIR,
  scope: TsRenderContext,
): string {
  // Read-repo parameters (domain-services.md rev. 4): a `reading`-tier
  // op takes one repository handle per repo it reads, itself or through a
  // service operation it calls, AHEAD of the user params —
  // `accounts: AccountRepository` — exactly the handle the body's `repo-read`
  // arms render against (`await accounts.byHolder(holder)`) and the orchestrating
  // workflow supplies.  Each read-repo repository read makes the operation
  // `async` (the repo methods are awaited), and its return type is wrapped in a
  // Promise.
  const typeText = (t: TypeIR): string => serviceType(t, ctx);
  const ports = serviceOpReadRepos(ctx, svc.name, op.name);
  const repoHandle = portHandles(op);
  const handles = (service: string, name: string): string[] =>
    serviceOpReadRepos(ctx, service, name).map((p) => repoHandle(p.repo));
  const portParams = ports.map((p) => `${repoHandle(p.repo)}: ${repoPortRef(p.aggregate)}`);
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
    renderTsStatements(op.body, false, undefined, {
      ...scope,
      repoHandle,
      freeCallPorts: (name) => handles(svc.name, name),
      readRepoArgs: handles,
    }),
    "}",
    "",
  );
}
