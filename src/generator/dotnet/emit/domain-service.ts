// Domain-service emission (.NET / C#) — domain-services.md, v1 Shape A.
//
// Each `domainService Pricing { operation quote(...) {...} }` lowers to a
// constructor-less `public static class`:
//
//   public static class Pricing
//   {
//       public static decimal Quote(Cart cart, Customer customer) { ... }
//   }
//
// The ABSENCE of a constructor / repository injection IS the domain-layer
// guarantee made physical — a domain service can compute, never reach for
// infrastructure.  Operation bodies render through the shared C# statement /
// expression path (`renderCsStatements` / `renderCsExpr`): parameters resolve
// as bare locals (refKind `param`), there is no `this`.
//
// An `or`-union return reuses the EXACT exception-less union shape the
// aggregate operations emit: the Domain union record (`<Union>` +
// `<Union>_<Tag>(...)` variants, from `domainServiceUnionFiles`) plus a tagged
// `return` that constructs the right variant via the `returnUnion` render
// context — no new union machinery.  A member call from anywhere
// (`Pricing.Quote(cart, customer)`) is rendered by `CS_TARGET.domainServiceCall`
// (render-expr.ts).

import { domainServiceReadRepos } from "../../../ir/plan/index.js";
import { unionInstanceName } from "../../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  EnrichedBoundedContextIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import {
  type ReadRepo,
  readReposForOperation,
} from "../../../ir/util/domain-service-read-repos.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, plural, upperFirst } from "../../../util/naming.js";
import { type UnionMember, unionMembers } from "../../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { CS, sortedCsUsings } from "../cs-symbols.js";
import { csQueryMethodStem } from "../find-method-name.js";
import { ROLE_ROOT } from "../layout.js";
import type { CsRenderContext } from "../render-expr.js";
import { renderCsType } from "../render-expr.js";
import { collectCsStmtUsings, renderCsStatements } from "../render-stmt.js";

/** The injected-repository field name for a read-repo (`Accounts` → `_accounts`).
 *  Mirrors the workflow handler's repo-field convention so the call sites read
 *  the same — `_<lowerFirst(repo)>`. */
function portFieldName(repo: string): string {
  return `_${lowerFirst(repo)}`;
}

/** The distinct read-repos a domain SERVICE consumes across all its operations,
 *  in first-read order, de-duplicated by repository.  A service is `reading`
 *  (a DI'd `sealed class`) exactly when this is non-empty; a `pure` service has
 *  no ports and stays a `public static class` (byte-identical). */
function serviceReadRepos(svc: DomainServiceIR): ReadRepo[] {
  return domainServiceReadRepos(svc);
}

/** Render context for a domain-service operation body.  A `reading` op carries a
 *  `repoReadHandle` so a `repo-read` Call renders against the service's injected
 *  `_<repo>` field; a pure op leaves it unset (no `repo-read` can appear). */
function serviceRenderContext(
  reading: boolean,
  returnUnion: CsRenderContext["returnUnion"],
  ctx: BoundedContextIR,
): CsRenderContext {
  const base: CsRenderContext = returnUnion
    ? { thisName: "this", returnUnion }
    : { thisName: "this" };
  if (!reading) return base;
  return {
    ...base,
    repoReadHandle: portFieldName,
    queryMethod: (retrieval) => csQueryMethodStem(ctx, retrieval),
    retrievalParamNames: (name) =>
      (ctx.retrievals ?? []).find((r) => r.name === name)?.params.map((p) => p.name) ?? [],
  };
}

/** Emit `Domain/Services/<Name>.cs` per domain service in the context, plus
 *  the pure Domain union record files for any `or`-union operation returns. */
export function emitDomainServices(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
): void {
  for (const svc of ctx.domainServices ?? []) {
    out.set(
      `${ROLE_ROOT.Domain}/Services/${upperFirst(svc.name)}.cs`,
      renderDomainService(svc, ctx, ns),
    );
    // Pure Domain union types for exception-less operation returns — Domain-layer
    // artifacts (the service method produces them), placed alongside the entity
    // unions under the aggregate folders.  See dotnet/cqrs/dtos.ts:domainUnionFiles
    // for the aggregate-operation twin (same record shape).
    for (const f of domainServiceUnionFiles(svc, ctx, ns)) out.set(f.name, f.content);
  }
}

function renderDomainService(
  svc: DomainServiceIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string {
  // Namespaces every operation body reaches into beyond the SDK implicit-usings
  // set, plus the Domain layers the signatures + variant records can name.
  const usings = new Set<string>([
    `${ns}.${ROLE_ROOT.Domain}.Common`,
    `${ns}.${ROLE_ROOT.Domain}.Enums`,
    `${ns}.${ROLE_ROOT.Domain}.ValueObjects`,
    `${ns}.${ROLE_ROOT.Domain}.Ids`,
    "System.Linq",
  ]);
  for (const op of svc.operations) collectCsStmtUsings(op.body, usings, ns);
  // Each aggregate class a signature / `or`-union variant names lives under its
  // own `Domain.<Plural>` namespace (e.g. `Cart` → `Api.Domain.Carts`), so the
  // service file imports those folders too — mirrors the criterion emitter's
  // `Domain.<plural(candidate)>` using.  Walks params + return types AND the
  // union variants (a record variant exposes an aggregate's wire fields).
  for (const op of svc.operations) {
    for (const p of op.params) addAggregateNamespaces(p.type, ctx, ns, usings);
    if (op.returnType) addAggregateNamespaces(op.returnType, ctx, ns, usings);
  }

  // Read-repos (domain-services.md rev. 4): a `reading`-tier service
  // reads repositories, so on .NET / EF it CANNOT stay a static class (the read
  // needs the scoped repository, hence the scoped DbContext).  It becomes a DI'd
  // `sealed class` with one constructor-injected `I<Aggregate>Repository` per
  // distinct read-repo.  A `pure` service has no ports → stays `public static
  // class` (byte-identical).  The injected interfaces live under the aggregate's
  // `Domain.<Plural>` namespace.
  const ports = serviceReadRepos(svc);
  const reading = ports.length > 0;
  for (const p of ports) usings.add(`${ns}.${ROLE_ROOT.Domain}.${plural(p.aggregate)}`);

  const header = reading
    ? lines(
        "// Auto-generated — reading-tier domain service (domain-services.md rev. 4).",
        "// Orchestrator-only read facade: one injected I<Aggregate>Repository per",
        "// read-port; reads route through the scoped repository (AsNoTracking).",
      )
    : lines(
        "// Auto-generated — domain service (domain-services.md). Stateless pure",
        "// calculators: no constructor, no repository injection.",
      );

  if (!reading) {
    return lines(
      header,
      ...sortedCsUsings(usings),
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.Services;`,
      "",
      `public static class ${upperFirst(svc.name)}`,
      "{",
      ...svc.operations.map((op) => renderOperation(op, ctx, false)),
      "}",
    );
  }

  // The DI'd reading service: ctor-injected repository fields + a constructor.
  // A reading op's `Task` / `CancellationToken` are written through `ref`.
  const fields = ports.map(
    (p) => `    private readonly I${p.aggregate}Repository ${portFieldName(p.repo)};`,
  );
  const ctorParams = ports.map((p) => `I${p.aggregate}Repository ${lowerFirst(p.repo)}`).join(", ");
  const ctorAssigns = ports
    .map((p) => `${portFieldName(p.repo)} = ${lowerFirst(p.repo)}`)
    .join("; ");
  return lines(
    header,
    ...sortedCsUsings(usings, ["System.Threading", "System.Threading.Tasks"]),
    "",
    `namespace ${ns}.${ROLE_ROOT.Domain}.Services;`,
    "",
    `public sealed class ${upperFirst(svc.name)}`,
    "{",
    ...fields,
    `    public ${upperFirst(svc.name)}(${ctorParams})`,
    "    {",
    `        ${ctorAssigns};`,
    "    }",
    "",
    ...svc.operations.map((op) => renderOperation(op, ctx, true)),
    "}",
  );
}

/** Add the `Domain.<Plural>` namespace of every aggregate type reachable
 *  through `t` to `into` — so a signature / union variant naming an aggregate
 *  class resolves.  Only `entity` types that name an aggregate in this context
 *  contribute (value objects / enums / ids already have flat usings). */
function addAggregateNamespaces(
  t: TypeIR,
  ctx: BoundedContextIR,
  ns: string,
  into: Set<string>,
): void {
  switch (t.kind) {
    case "entity":
      if (ctx.aggregates.some((a) => a.name === t.name)) {
        into.add(`${ns}.${ROLE_ROOT.Domain}.${plural(t.name)}`);
      }
      break;
    case "array":
      addAggregateNamespaces(t.element, ctx, ns, into);
      break;
    case "optional":
      addAggregateNamespaces(t.inner, ctx, ns, into);
      break;
    case "union":
      for (const v of t.variants) addAggregateNamespaces(v, ctx, ns, into);
      break;
    case "genericInstance":
      addAggregateNamespaces(t.arg, ctx, ns, into);
      break;
  }
}

/** Render one operation.  In a `pure` (static) service every op is `public
 *  static`.  In a `reading` (sealed) service an op is an instance method; if THIS
 *  op reads a repository (has read-repos) it becomes `async Task<…>` with a
 *  trailing `CancellationToken cancellationToken = default`, and its `repo-read`
 *  Calls render against the injected `_<repo>` fields
 *  (domain-services.md rev. 4).  A non-reading op inside a reading service stays a synchronous
 *  instance method. */
function renderOperation(
  op: DomainServiceOperationIR,
  ctx: BoundedContextIR,
  serviceIsReading: boolean,
): string {
  const opReads = readReposForOperation(op).length > 0;
  const userParams = op.params.map(
    (p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.binding(p.name)}`,
  );
  const params = (
    opReads ? [...userParams, `${CS.CancellationToken} cancellationToken = default`] : userParams
  ).join(", ");
  const baseRet = op.returnType ? renderCsType(op.returnType) : "void";
  // A reading op awaits its repo reads → `async Task<T>` (or `async Task` for a
  // void return).  Pure ops keep the bare return type.
  const retType = opReads ? (op.returnType ? `${CS.Task}<${baseRet}>` : CS.Task) : baseRet;
  // An `or`-union return threads the Domain union name + variant order so a
  // tagged `return { … }` constructs the right `<Union>_<Tag>(...)` record.
  const returnUnion =
    op.returnType?.kind === "union"
      ? {
          name: unionInstanceName(op.returnType.variants),
          members: unionMembers(op.returnType.variants, ctx) as UnionMember[],
        }
      : undefined;
  const body = renderCsStatements(op.body, serviceRenderContext(opReads, returnUnion, ctx));
  // Pure service → `public static`; reading service → instance method (the read
  // op also carries `async`).
  const modifiers = serviceIsReading ? (opReads ? "public async" : "public") : "public static";
  // A reading op is awaited at the call site (`await _svc.<Op>Async(...)`), so it
  // carries the .NET `Async` suffix — matching the call-site resolver in
  // workflow-emit.ts (`${upperFirst(op)}Async`).  Pure ops keep the bare name.
  const methodName = opReads ? `${upperFirst(op.name)}Async` : upperFirst(op.name);
  return lines(`    ${modifiers} ${retType} ${methodName}(${params})`, "    {", body, "    }", "");
}

/** Pure Domain union record files for a service's `or`-union operation returns.
 *  Mirrors `domainUnionFiles` (cqrs/dtos.ts) for aggregate operations: an
 *  abstract base record + one sealed variant record per arm, placed under the
 *  service's Domain folder.  No serialization attributes — Domain stays
 *  transport-agnostic; the controller maps a success variant before serializing. */
function domainServiceUnionFiles(
  svc: DomainServiceIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): { name: string; content: string }[] {
  const files: { name: string; content: string }[] = [];
  const seen = new Set<string>();
  for (const op of svc.operations) {
    if (op.returnType?.kind !== "union") continue;
    const name = unionInstanceName(op.returnType.variants);
    if (seen.has(name)) continue;
    seen.add(name);
    files.push({
      name: `${ROLE_ROOT.Domain}/Services/${name}.cs`,
      content: renderDomainUnion(name, unionMembers(op.returnType.variants, ctx), ns),
    });
  }
  return files;
}

function renderDomainUnion(name: string, members: UnionMember[], ns: string): string {
  const memberParams = (m: UnionMember): string => {
    if (m.shape === "none") return "";
    if (m.shape === "scalar") return `${renderCsType(m.type)} Value`;
    return m.fields.map((f) => `${renderCsType(f.type)} ${upperFirst(f.name)}`).join(", ");
  };
  const typeOf = (m: UnionMember): TypeIR[] =>
    m.shape === "scalar" ? [m.type] : m.shape === "record" ? m.fields.map((f) => f.type) : [];
  const namesVo = members.some((m) => typeOf(m).some((t) => typeNamesValueObject(t)));
  return lines(
    "// Auto-generated — domain-service union return (domain-services.md).",
    "using System;",
    "using System.Collections.Generic;",
    `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
    ...(namesVo ? [`using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`] : []),
    "",
    `namespace ${ns}.${ROLE_ROOT.Domain}.Services;`,
    "",
    `public abstract record ${name};`,
    "",
    ...members.map((m) => `public sealed record ${name}_${m.tag}(${memberParams(m)}) : ${name};`),
  );
}

/** True when `t` names a value object, through any array / optional wrapper. */
function typeNamesValueObject(t: TypeIR): boolean {
  if (t.kind === "array") return typeNamesValueObject(t.element);
  if (t.kind === "optional") return typeNamesValueObject(t.inner);
  return t.kind === "valueobject";
}
