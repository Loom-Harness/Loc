import {
  canOpLadder,
  findLadder,
  ladderGates,
  ladderPredicates,
  probeUndecided,
} from "../../../ir/plan/gate-ladder.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  FindIR,
  PayloadIR,
  RepositoryIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import {
  exprUsesCurrentUser,
  findGateUsesCurrentUser,
  findUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import { maskedHistoryFields } from "../../../ir/util/audit-history.js";
import { isPermissionQueryOp, operationGates } from "../../../ir/util/op-gates.js";
import { byIdRouteFind, isAlwaysDenyGate } from "../../../ir/util/read-gates.js";
import { plural } from "../../../util/naming.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { reservedLocal } from "../cs-names.js";
import { CS_NAME } from "../cs-symbols.js";
import { projectEntityExpr, projectionNamesDomainCommon } from "../dto-mapping.js";
import {
  HISTORY_RETURN_TYPE,
  historyHandlerName,
  historyQueryName,
  renderHistoryEntryMapperLines,
} from "../emit/audit-history.js";
import { renderQuery, renderQueryHandler } from "../emit.js";
import { csFindMethodName } from "../find-method-name.js";
import { ROLE_ROOT } from "../layout.js";
import {
  collectCsExprUsings,
  csExistsReadDeps,
  renderCsExpr,
  renderCsType,
} from "../render-expr.js";
import { csNotFoundException } from "../wire-policy-cs.js";

/** `<ns>.Domain.Common` holds the types a DTO PROJECTION can name —
 *  `RequestContext` (a `mask unless` field's `maskWrap`) and `Provenanced<T>`
 *  (a `provenanced` field's wire carrier, M-T6.12).  A read handler inlines the
 *  projection into its own file, so it needs the using whenever either applies;
 *  `projectionNamesDomainCommon` is the single predicate both the mask and the
 *  carrier register with, so a third such type cannot be forgotten here. */
function projectionUsings(agg: EnrichedAggregateIR, ns: string): string[] {
  return projectionNamesDomainCommon(agg) ? [`${ns}.${ROLE_ROOT.Domain}.Common`] : [];
}

// ---------------------------------------------------------------------------
// Get-by-id query (returns Response | null)
// ---------------------------------------------------------------------------

/** The side-effect-free companions of `when`-gated operations: per op a
 *  `Can<Op>Query(Id) : IQuery<CanResponse>` + handler, plus one `CanResponse`
 *  record per aggregate folder.  The canCommand pattern, criterion.md use
 *  site 2.
 *
 *  The handler runs the operation's gate ladder (`ir/plan/gate-ladder.ts`)
 *  without a body: the by-id read's gate refuses (403) and a row outside the
 *  read scope is 404, exactly as `GET /{id}` answers; the operation's own
 *  `requires` and `when` fold into `allowed`. */
export function emitCanOpQueriesAndHandlers(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
): void {
  const gated = agg.operations.filter(isPermissionQueryOp);
  if (gated.length === 0) return;
  out.set(
    `${ROLE_ROOT.Application}/${aggFolder}/Responses/CanResponse.cs`,
    `// Auto-generated.\n` +
      `using System.ComponentModel.DataAnnotations;\n\n` +
      `namespace ${ns}.${ROLE_ROOT.Application}.${aggFolder}.Responses;\n\n` +
      `public sealed record CanResponse([property: Required] bool Allowed);\n`,
  );
  const byIdFind = byIdRouteFind(ctx.repositories.find((r) => r.aggregateName === agg.name));
  for (const op of gated) {
    const opName = DOMAIN_NAMES.csharp.type(op.name);
    const pred = renderCsExpr(op.when!, { thisName: "aggregate" });
    const gates = operationGates(op);
    // A probe carries no body: a gate that reads an operation parameter cannot
    // be decided, so it answers `allowed: false`.
    const denies = (g: (typeof gates)[number]): string =>
      `        if (!(${renderCsExpr(g.expr, { thisName: "aggregate" })})) return new CanResponse(false);\n`;
    // The probe's ladder (`canOpLadder`): a gate that reads an operation
    // parameter cannot be decided without a body, so the probe answers `false`
    // for it, after the load so a missing row is still 404.
    const ladder = canOpLadder(op);
    const undecidable = probeUndecided(ladder);
    const rowFree = ladderGates(ladder, "requires");
    const rowReading = ladderGates(ladder, "row-requires");
    const readGate = ladderPredicates(findLadder(byIdFind))[0];
    const readGateUsesUser = readGate && byIdFind ? findGateUsesCurrentUser(byIdFind) : false;
    const needsUser = readGateUsesUser || gates.some((g) => exprUsesCurrentUser(g.expr));
    const usings = new Set<string>([`${ns}.${ROLE_ROOT.Domain}.Common`]);
    if (needsUser) usings.add(`${ns}.Auth`);
    // The predicates are arbitrary expressions rendered into THIS file and
    // scanned nowhere else, so it carries their own namespaces
    // (`System.Text.RegularExpressions` for `matches`, audit A17).
    collectCsExprUsings(op.when!, usings, ns);
    for (const g of gates) collectCsExprUsings(g.expr, usings, ns);
    if (readGate) collectCsExprUsings(readGate, usings, ns);
    out.set(
      `${ROLE_ROOT.Application}/${aggFolder}/Queries/Can${opName}Query.cs`,
      renderQuery({
        ns,
        aggName: agg.name,
        queryName: `Can${opName}Query`,
        queryParams: `${idClass} Id`,
        returnType: "CanResponse",
      }),
    );
    out.set(
      `${ROLE_ROOT.Application}/${aggFolder}/Queries/Can${opName}Handler.cs`,
      renderQueryHandler({
        ns,
        aggName: agg.name,
        handlerName: `Can${opName}Handler`,
        queryName: `Can${opName}Query`,
        returnType: "CanResponse",
        extraUsings: [...usings],
        extraDeps: [
          ...(needsUser ? [{ type: "ICurrentUserAccessor", field: "_currentUser" }] : []),
          ...csExistsReadDeps([op.when, ...gates.map((g) => g.expr), readGate]),
        ],
        body:
          (needsUser ? `        var currentUser = _currentUser.User;\n` : "") +
          (readGate
            ? `        if (!(${renderCsGate(readGate)})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
                `Forbidden: find ${byIdFind!.name}`,
              )});\n`
            : "") +
          rowFree.map(denies).join("") +
          `        var aggregate = await _repo.GetByIdAsync(query.Id, cancellationToken)\n` +
          `            ?? throw ${csNotFoundException(null, `${agg.name} {query.Id}`)};\n` +
          rowReading.map(denies).join("") +
          `        return new CanResponse(${undecidable ? "false" : pred});\n`,
      }),
    );
  }
}

export function emitGetByIdQueryAndHandler(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
): void {
  out.set(
    `${ROLE_ROOT.Application}/${aggFolder}/Queries/Get${agg.name}ByIdQuery.cs`,
    renderQuery({
      ns,
      aggName: agg.name,
      queryName: `Get${agg.name}ByIdQuery`,
      queryParams: `${idClass} Id`,
      returnType: `${agg.name}Response?`,
    }),
  );
  // The aggregate's read gate (`policy { read T requires <expr> }`) gates the
  // by-id read.  Evaluated BEFORE the load (403 for an existing and a missing
  // id alike — no existence oracle), with the same carrier + `detail` label as
  // the find's own handler (`buildFindHandlerBody`).
  const byIdFind = byIdRouteFind(ctx.repositories.find((r) => r.aggregateName === agg.name));
  const gate = ladderPredicates(findLadder(byIdFind))[0];
  const gateUsesUser = byIdFind ? findGateUsesCurrentUser(byIdFind) : false;
  const gateUsings = new Set<string>();
  if (gate) {
    gateUsings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
    if (gateUsesUser) gateUsings.add(`${ns}.Auth`);
    collectCsExprUsings(gate, gateUsings, ns);
  }
  const gateLines = gate
    ? (gateUsesUser ? `        var currentUser = _currentUser.User;\n` : "") +
      `        if (!(${renderCsGate(gate)})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
        `Forbidden: find ${byIdFind!.name}`,
      )});\n`
    : "";
  out.set(
    `${ROLE_ROOT.Application}/${aggFolder}/Queries/Get${agg.name}ByIdHandler.cs`,
    renderQueryHandler({
      ns,
      aggName: agg.name,
      handlerName: `Get${agg.name}ByIdHandler`,
      queryName: `Get${agg.name}ByIdQuery`,
      returnType: `${agg.name}Response?`,
      extraUsings: [...new Set([...gateUsings, ...projectionUsings(agg, ns)])],
      ...(gate && gateUsesUser
        ? { extraDeps: [{ type: "ICurrentUserAccessor", field: "_currentUser" }] }
        : {}),
      body:
        gateLines +
        `        var found = await _repo.GetByIdAsync(query.Id, cancellationToken);\n` +
        `        return found is null ? null : ${projectEntityExpr("found", agg, ctx)};\n`,
    }),
  );
}

// ---------------------------------------------------------------------------
// Entity history — `GET /<agg>/{id}/history` (docs/audit.md)
// ---------------------------------------------------------------------------

/** The per-entity history read, as a Mediator query + handler.
 *
 *  Driven by the enrichment-derived `repo.historyFind`, which sits BESIDE
 *  `finds` (see `RepositoryIR.historyFind`) — so the generic find loop above
 *  never sees it and this is the one place it is emitted.
 *
 *  Three things make it safe, in order:
 *
 *  1. **The gate.** `historyFind.requires` is the aggregate's own list-read
 *     gate, copied at enrichment — so history is never easier to reach than the
 *     entity read it replays.  Fails → `ForbiddenException` → 403, BEFORE any
 *     query runs.
 *
 *  2. **Entity reachability.** `audit_records` is a cross-context machinery
 *     table: it carries `target_type`/`target_id` and NO tenant column, so
 *     there is nothing on it for a capability query-filter to scope.  Scoping
 *     is therefore done on the ENTITY: the handler resolves the row through
 *     `_repo.GetByIdAsync`, which already carries every capability predicate
 *     (EF applies the read query-filter automatically; the Dapper repository
 *     inlines it).  A row the caller cannot read yields 404 here — the same
 *     answer the entity read gives, so history discloses nothing about rows in
 *     another tenant, not even their existence.
 *
 *  3. **The mask.** The row → entry mapper drops each `mask unless` field's
 *     change entry for a caller who fails the predicate.
 *
 *  All three are needed: the gate alone leaks across tenants, reachability
 *  alone leaks masked fields to legitimate readers, and the mask alone leaves
 *  the endpoint open. */
export function emitHistoryQueryAndHandler(
  agg: EnrichedAggregateIR,
  payloads: readonly PayloadIR[],
  repo: RepositoryIR | undefined,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
): void {
  const find = repo?.historyFind;
  if (!find) return;
  const gateUsesUser = findGateUsesCurrentUser(find);
  const masked = maskedHistoryFields(payloads, agg);
  // `Application.Common` carries AuditEntry / AuditFieldChange / AuditSnapshot /
  // IAuditHistoryReader; `Domain.Common` carries AggregateNotFoundException, the
  // gate's ForbiddenException and (for the mask pass) RequestContext.
  const usings = new Set<string>([
    `${ns}.${ROLE_ROOT.Application}.Common`,
    `${ns}.${ROLE_ROOT.Domain}.Common`,
  ]);
  if (gateUsesUser) usings.add(`${ns}.Auth`);
  const readGate = ladderPredicates(findLadder(find))[0];
  if (readGate) collectCsExprUsings(readGate, usings, ns);
  for (const f of masked) collectCsExprUsings(f.maskUnless!, usings, ns);
  out.set(
    `${ROLE_ROOT.Application}/${aggFolder}/Queries/${historyQueryName(agg)}.cs`,
    renderQuery({
      ns,
      aggName: agg.name,
      queryName: historyQueryName(agg),
      queryParams: `${idClass} Id`,
      returnType: HISTORY_RETURN_TYPE,
      extraUsings: [`${ns}.${ROLE_ROOT.Application}.Common`],
    }),
  );
  const body: string[] = [];
  if (readGate) {
    // (1) — the inherited read gate, before the audit table is touched.
    if (gateUsesUser) body.push(`        var currentUser = _currentUser.User;`);
    body.push(
      `        if (!(${renderCsExpr(readGate)}))`,
      `        {`,
      `            throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(`Forbidden: find ${find.name}`)});`,
      `        }`,
    );
  }
  // (2) — capability scoping rides the ENTITY read, because the audit table has
  // no tenant column of its own to filter on.
  body.push(
    `        var __target = await _repo.GetByIdAsync(query.Id, cancellationToken);`,
    `        if (__target is null)`,
    `        {`,
    `            throw ${csNotFoundException(null, `${agg.name} {query.Id}`)};`,
    `        }`,
    `        var __rows = await _history.ReadAsync(${JSON.stringify(agg.name)}, query.Id.Value.ToString(), cancellationToken);`,
    `        var __entries = new List<AuditEntry>(__rows.Count);`,
    `        foreach (var row in __rows)`,
    `        {`,
    // (3) — the mask pass lives in the mapper, the only place a caller enters.
    ...renderHistoryEntryMapperLines(payloads, agg, "            "),
    `        }`,
    `        return __entries;`,
  );
  out.set(
    `${ROLE_ROOT.Application}/${aggFolder}/Queries/${historyHandlerName(agg)}.cs`,
    renderQueryHandler({
      ns,
      aggName: agg.name,
      handlerName: historyHandlerName(agg),
      queryName: historyQueryName(agg),
      returnType: HISTORY_RETURN_TYPE,
      body: `${body.join("\n")}\n`,
      extraDeps: [
        { type: "IAuditHistoryReader", field: "_history" },
        ...(gateUsesUser ? [{ type: "ICurrentUserAccessor", field: "_currentUser" }] : []),
      ],
      extraUsings: [...usings],
    }),
  );
}

// ---------------------------------------------------------------------------
// Repository-defined finds → queries
// ---------------------------------------------------------------------------

export function emitFindQueriesAndHandlers(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
): void {
  if (!repo) return;
  // A synthesized find (paged-run queryHandler support) exposes no CQRS
  // query/handler of its own — the paged queryHandler emits a dedicated one and
  // calls the repository method directly.  The repo method itself still emits.
  for (const find of repo.finds.filter((f) => !f.synthesized)) {
    const queryReturn = renderResponseReturnType(find.returnType, agg);
    const usesUser = findUsesCurrentUser(find);
    // A `requires` gate needs the principal accessor when it reads currentUser.
    const gateUsesUser = findGateUsesCurrentUser(find);
    const needsUser = usesUser || gateUsesUser;
    // A paged return references `Paged<T>` from the shared runtime; a gate needs
    // `ForbiddenException` from `Domain.Common` (→ 403 via DomainExceptionFilter).
    const pagedUsings = pagedReturn(find.returnType) ? [`${ns}.${ROLE_ROOT.Domain}.Common`] : [];
    const gateUsings = new Set<string>();
    const findGate = ladderPredicates(findLadder(find))[0];
    if (findGate) {
      gateUsings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
      collectCsExprUsings(findGate, gateUsings, ns);
    }
    out.set(
      `${ROLE_ROOT.Application}/${aggFolder}/Queries/${DOMAIN_NAMES.csharp.type(find.name)}Query.cs`,
      renderQuery({
        ns,
        aggName: agg.name,
        queryName: `${DOMAIN_NAMES.csharp.type(find.name)}Query`,
        queryParams: [
          ...find.params.map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`),
          // A paged find's query carries the pagination + sort controls (P3b /
          // M-T2.6): `Sort` names a whitelisted column, `Dir` the direction.
          ...(pagedReturn(find.returnType)
            ? ["int Page", "int PageSize", "string Sort", "string Dir"]
            : []),
        ].join(", "),
        returnType: queryReturn,
        extraUsings: pagedUsings,
      }),
    );
    out.set(
      `${ROLE_ROOT.Application}/${aggFolder}/Queries/${DOMAIN_NAMES.csharp.type(find.name)}Handler.cs`,
      renderQueryHandler({
        ns,
        aggName: agg.name,
        handlerName: `${DOMAIN_NAMES.csharp.type(find.name)}Handler`,
        queryName: `${DOMAIN_NAMES.csharp.type(find.name)}Query`,
        returnType: queryReturn,
        body: buildFindHandlerBody(find, agg, ctx, usesUser, gateUsesUser),
        extraDeps: needsUser ? [{ type: "ICurrentUserAccessor", field: "_currentUser" }] : [],
        extraUsings: [
          ...new Set([
            ...(needsUser ? [`${ns}.Auth`] : []),
            ...pagedUsings,
            ...gateUsings,
            ...projectionUsings(agg, ns),
          ]),
        ],
      }),
    );
  }
}

function buildFindHandlerBody(
  find: FindIR,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  usesUser: boolean = false,
  gateUsesUser: boolean = false,
): string {
  // Authorization gate (default-deny): a 403 when the `requires` predicate
  // fails, BEFORE the repository call.  ForbiddenException → 403 via the
  // DomainExceptionFilter — the read-side analogue of an operation `requires`
  // gate (render-stmt).  `var currentUser = _currentUser.User;` binds the local
  // the rendered predicate references (renderCsExpr → bare `currentUser`).
  let gate = "";
  const findGate = ladderPredicates(findLadder(find))[0];
  if (findGate) {
    if (gateUsesUser) gate += `        var currentUser = _currentUser.User;\n`;
    gate += `        if (!(${renderCsGate(findGate)})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
      `Forbidden: find ${find.name}`,
    )});\n`;
  }
  const row = reservedLocal(DOMAIN_NAMES.csharp.stem(agg.name), "row");
  const rows = reservedLocal(DOMAIN_NAMES.csharp.stem(plural(agg.name)), "rows");
  const baseArgs = find.params.map((p) => `query.${DOMAIN_NAMES.csharp.prop(p.name)}`);
  const allArgs = usesUser ? [...baseArgs, "_currentUser.User"] : baseArgs;
  // The repository signature ends with `CancellationToken cancellationToken`; drop the
  // separator when there are no domain params, so the auto-included
  // zero-arg `all` find compiles cleanly.
  const argList = allArgs.join(", ");
  const callArgs = argList.length > 0 ? `${argList}, cancellationToken` : `cancellationToken`;
  if (pagedReturn(find.returnType)) {
    // Repo returns `Paged<Agg>` (domain); map each item to its response DTO
    // and re-wrap, preserving the page metadata (P3b).
    const pagedArgs = [
      ...baseArgs,
      "query.Page",
      "query.PageSize",
      "query.Sort",
      "query.Dir",
      ...(usesUser ? ["_currentUser.User"] : []),
    ];
    const pagedCall = `${pagedArgs.join(", ")}, cancellationToken`;
    return (
      gate +
      `        var __page = await _repo.${csFindMethodName(find.name)}(${pagedCall});\n` +
      `        return new Paged<${agg.name}Response>(__page.Items.Select(d => ${projectEntityExpr("d", agg, ctx)}).ToList(), __page.Page, __page.PageSize, __page.Total, __page.TotalPages);\n`
    );
  }
  if (find.returnType.kind === "union") {
    // A single-success union find (`Agg or Err`) is handled exactly like an
    // optional find: the repository returns the optional twin (`Agg?`) and the
    // handler projects a found row into `<Agg>Response` or returns null.  The
    // 200 body is the SUCCESS variant DIRECTLY (exception-less.md §4) — the
    // error/absent variant is a status response the CONTROLLER emits (Problem
    // at its mapped status, or a 404 for `none`), never part of the 200 schema —
    // so no tagged union DTO is produced.  (Multi-success unions, which would
    // need a `oneOf`, are rejected for finds at IR validation.)
    return (
      gate +
      `        var ${row} = await _repo.${csFindMethodName(find.name)}(${callArgs});\n` +
      `        return ${row} is null ? null : ${projectEntityExpr(row, agg, ctx)};\n`
    );
  }
  if (find.returnType.kind === "array") {
    return (
      gate +
      `        var ${rows} = await _repo.${csFindMethodName(find.name)}(${callArgs});\n` +
      `        return ${rows}.Select(d => ${projectEntityExpr("d", agg, ctx)}).ToList();\n`
    );
  }
  if (find.returnType.kind === "optional") {
    return (
      gate +
      `        var ${row} = await _repo.${csFindMethodName(find.name)}(${callArgs});\n` +
      `        return ${row} is null ? null : ${projectEntityExpr(row, agg, ctx)};\n`
    );
  }
  return (
    gate +
    `        var ${row} = await _repo.${csFindMethodName(find.name)}(${callArgs});\n` +
    `        return ${projectEntityExpr(row, agg, ctx)};\n`
  );
}

function renderResponseReturnType(t: TypeIR, agg: AggregateIR): string {
  if (pagedReturn(t)) {
    // The wire-side paged envelope wraps the response DTO (P3b).
    return `Paged<${agg.name}Response>`;
  }
  // A single-success union find returns the SUCCESS variant's `<Agg>Response`
  // (nullable — absence is the error/`none` variant the controller maps to a
  // status), identical to an optional find (exception-less.md §4).
  if (t.kind === "union") return `${agg.name}Response?`;
  if (t.kind === "array") {
    return `IReadOnlyList<${agg.name}Response>`;
  }
  if (t.kind === "optional") {
    return `${agg.name}Response?`;
  }
  return `${agg.name}Response`;
}

/** A read gate's C# condition.  The always-deny gate (the literal `false`
 *  enrichment stamps on an undeclared read under denyByDefault, M-T3.19) is
 *  spelled as a non-constant expression: `if (!(false)) throw …` makes every
 *  following statement unreachable, and CS0162 fails `/warnaserror`. */
/** A find's `requires` gate as a C# condition; the always-deny gate renders
 *  as a constant false the compiler does not flag as unreachable code. */
export function renderCsGate(gate: ExprIR): string {
  return isAlwaysDenyGate(gate) ? "System.Array.Empty<object>().Length != 0" : renderCsExpr(gate);
}
