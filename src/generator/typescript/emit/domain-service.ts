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
// Imports are computed precisely from the rendered output (mirroring the
// per-aggregate import narrowing in aggregate.ts): only the value objects /
// enums / aggregate classes the signatures and bodies actually reference are
// imported, so the file passes `tsc --noEmit` with no unused locals.

import { serviceOpReadRepos } from "../../../ir/plan/index.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import type {
  BoundedContextIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  EnumIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { walkStmtsDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { spellMarkers } from "../../_imports/symbol.js";
import { tsImportSlot } from "../../_imports/ts.js";
import {
  DOMAIN_NAMES,
  tsRepoHandle,
  tsServiceOpFn,
  tsServiceSiblingScope,
} from "../../_symbols/plan.js";
import { readOnlyRow } from "../gates-builder.js";
import { aggregateModule, barrel, NODE_MODULES } from "../layout.js";
import { renderTsType, rowsOf, type TsRenderContext } from "../render-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { repoPortImportSlot, repoPortRef } from "../repository-port-builder.js";
import { refsTsSymbol } from "../ts-symbols.js";
import { renderOperationReturnType } from "./aggregate.js";

/** Emit the `domain/services.ts` file for a context's domain services, or
 *  `undefined` when the context declares none. */
export function renderDomainServices(ctx: BoundedContextIR): string | undefined {
  if (ctx.domainServices.length === 0) return undefined;

  // Render every service body first, then derive the import surface from the
  // emitted text + the declared signature types.
  const rendered = ctx.domainServices.map((svc) => renderService(svc, ctx));
  const body = rendered.join("\n");
  // Strip string-literal contents so a symbol that only appears inside a
  // quoted message doesn't count as a reference (same guard as aggregate.ts).
  const scanBody = blankTsLiterals(body);

  const voNames = new Set(valueObjectPool(ctx).map((v: ValueObjectIR) => v.name));
  const enumNames = new Set(enumPool(ctx).map((e: EnumIR) => e.name));
  const aggNames = new Set(ctx.aggregates.map((a) => a.name));

  // Types named in any signature (params + returns) — these always need an
  // import even when the body never re-mentions them.
  const sigTypeNames = new Set<string>();
  for (const svc of ctx.domainServices ?? []) {
    for (const op of svc.operations) {
      for (const p of op.params) collectTypeNames(p.type, sigTypeNames);
      if (op.returnType) collectTypeNames(op.returnType, sigTypeNames);
    }
  }
  const referenced = (n: string): boolean =>
    sigTypeNames.has(n) || new RegExp(`\\b${n}\\b`).test(scanBody);

  const usedVoOrEnum = [...voNames, ...enumNames].filter(referenced).sort();
  // A signature types a row read-only (`serviceType`), so only a body names a class.
  const usedAggs = [...aggNames]
    .filter((n) => new RegExp(`\\b${n}\\b`).test(spellMarkers(scanBody)))
    .sort();
  const usesMoney = refsTsSymbol(scanBody, "Decimal") || /money/.test([...sigTypeNames].join(" "));
  // Domain-error classes the rendered bodies throw.  A `precondition` in a
  // domain-service operation renders `throw new DomainError(...)` exactly as an
  // aggregate operation does, but this file derives its imports from the body
  // and `./errors` was not among the candidates — so the emitted module
  // referenced an undeclared name: `tsc` TS2304, and at runtime the guard threw
  // `ReferenceError: DomainError is not defined` instead of the domain error
  // (a 500 where the contract says 422).
  const usedErrors = ["DisallowedError", "DomainError"].filter((n) =>
    new RegExp(`\\b${n}\\b`).test(spellMarkers(scanBody)),
  );

  return (
    lines(
      "// Domain services — stateless pure calculators.",
      "// Auto-generated: do not edit.",
      usesMoney ? 'import Decimal from "decimal.js";' : null,
      tsImportSlot(barrel("ids")),
      usedErrors.length > 0
        ? `import { ${usedErrors.join(", ")} } from "${NODE_MODULES.errors}";`
        : null,
      usedVoOrEnum.length > 0
        ? `import { ${usedVoOrEnum.join(", ")} } from "${barrel("value-objects")}";`
        : null,
      ...usedAggs.map((n) => `import type { ${n} } from "${aggregateModule(n)}";`),
      // Read-repo repository handles are typed against the domain-side PORT
      // (audit S7 — hexagonal), NOT the concrete infra repository: the domain
      // layer must not import from `db/`.  The orchestrating workflow injects
      // the concrete `<Agg>Repository` (which `implements` the port) at the
      // call site.
      repoPortImportSlot(),
      "",
      body,
    ) + "\n"
  );
}

function renderService(svc: DomainServiceIR, ctx: BoundedContextIR): string {
  const fnName = (op: DomainServiceOperationIR): string =>
    tsServiceOpFn(ctx.domainServices, svc.name, op.name);
  const scope: TsRenderContext = {
    thisName: "this",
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
  const ports = serviceOpReadRepos(ctx, svc.name, op.name);
  const repoHandle = portHandles(op);
  const handles = (service: string, name: string): string[] =>
    serviceOpReadRepos(ctx, service, name).map((p) => repoHandle(p.repo));
  const portParams = ports.map((p) => `${repoHandle(p.repo)}: ${repoPortRef(p.aggregate)}`);
  const userParams = op.params.map(
    (p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${serviceType(p.type, ctx)}`,
  );
  const params = [...portParams, ...userParams].join(", ");
  const isReading = ports.length > 0;
  const kw = isReading ? "async function" : "function";
  const inner = op.returnType ? serviceReturnType(op.returnType, ctx) : "void";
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

/** A type in a service's signature.  A service changes no row, so an aggregate is
 *  the read-only one: a body hands over the row it loaded or changed as it is. */
function serviceType(t: TypeIR, ctx: BoundedContextIR): string {
  return renderTsType(t, (_kind, name) => {
    const agg = ctx.aggregates.find((a) => a.name === name);
    return agg ? readOnlyRow(agg, ctx) : name;
  });
}

const serviceReturnType = (t: TypeIR, ctx: BoundedContextIR): string =>
  t.kind === "union" ? renderOperationReturnType(t, ctx) : serviceType(t, ctx);

/** Collect every named type (enum / valueobject / entity / id targetName)
 *  reachable through a TypeIR — drives signature-import narrowing. */
function collectTypeNames(t: TypeIR, into: Set<string>): void {
  switch (t.kind) {
    case "enum":
    case "valueobject":
    case "entity":
      into.add(t.name);
      break;
    case "array":
      collectTypeNames(t.element, into);
      break;
    case "optional":
      collectTypeNames(t.inner, into);
      break;
    case "union":
      for (const v of t.variants) collectTypeNames(v, into);
      break;
    case "genericInstance":
      collectTypeNames(t.arg, into);
      break;
  }
}
