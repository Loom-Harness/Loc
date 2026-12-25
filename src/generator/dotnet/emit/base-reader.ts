import { type PolymorphicRead, polymorphicReadFor } from "../../../ir/enrich/read-scope.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import { polymorphicReadOperations, readLadder, readLadderGates } from "../../../ir/plan/index.js";
import {
  type AggregateIR,
  type EnrichedAggregateIR,
  type EnrichedBoundedContextIR,
  findGateUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import type { AggPool } from "../../../ir/util/inheritance.js";
import { wireStatus } from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { plural } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { renderCsGate } from "../cqrs/queries.js";
import { reservedLocal } from "../cs-names.js";
import { CS_NAME } from "../cs-symbols.js";
import { csIdValueClrType, projectEntityExpr } from "../dto-mapping.js";
import { efSetName } from "../ef-read-source.js";
import { csFindMethodName } from "../find-method-name.js";
import { ROLE_ROOT } from "../layout.js";
import { collectCsExprUsings } from "../render-expr.js";
import { csProducesProblem } from "../wire-policy-cs.js";
import { csPagedQueryParams, dotnetNotFoundThrow } from "./common.js";

const N = DOMAIN_NAMES.csharp;

// The polymorphic base read (aggregate-inheritance.md): a read of an abstract
// base returns every row as its real subtype, filtered by each subtype's own
// restrictions, in ONE global `Id` order, paged globally.  Rendered from the
// `polymorphicReadFor` fact.
//
//   - TPH (`sharedTable`): ONE query over `DbSet<Base>`.  The root's own
//     filters and every concrete's type-guarded ones (`!(x is Car) || …`) are
//     all registered on the root entity type, so EF applies each to exactly
//     the rows it governs — nothing here re-states a restriction.  The row
//     materialises as its concrete CLR type off the `kind` discriminator.
//   - TPC (`ownTable`): the base owns no table (`Ignore<Base>()`), so the
//     reader merges each concrete repository's own read — each under its own
//     entity type's filters, hydrated by the loader that knows its tree — in
//     `Id` order, then pages the merge.
//
// Read-only: writes go through the per-concrete repositories.

/** True when a polymorphic reader is emitted for `base`: it has a read home
 *  (`polymorphicReadFor`).  A TPH reader queries the root `DbSet` on EF and the
 *  shared table directly on Dapper (`dapper-base-reader.ts`).  Program.cs
 *  registers exactly these. */
export function emitsBaseReader(base: AggregateIR, pool: AggPool): boolean {
  return !!polymorphicReadFor(base, pool);
}

/** One concrete of the read, with its enriched node. */
interface Variant {
  agg: EnrichedAggregateIR;
  tag: string;
}

function variantsOf(read: PolymorphicRead, ctx: EnrichedBoundedContextIR): Variant[] {
  return read.variants.flatMap((v) => {
    const agg = ctx.aggregates.find((a) => a.name === v.aggregate);
    return agg ? [{ agg, tag: v.tag }] : [];
  });
}

/** The read-only `I<Base>Repository` interface (Domain layer). */
export function renderBaseReaderInterface(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  ns: string,
): string {
  const B = base.name;
  return (
    lines(
      "// Auto-generated.",
      "using System.Collections.Generic;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.${plural(B)};`,
      "",
      `// Read-only polymorphic reader for the abstract base ${B}: every row as its`,
      "// concrete subtype, under each subtype's own restrictions, in Id order.",
      `public interface I${B}Repository`,
      "{",
      read.layout === "sharedTable"
        ? `    Task<${B}?> GetByIdAsync(${B}Id id, CancellationToken cancellationToken = default);`
        : `    Task<IReadOnlyList<${B}>> FindAllAsync(CancellationToken cancellationToken = default);`,
      `    Task<Paged<${B}>> FindPageAsync(int page, int pageSize, CancellationToken cancellationToken = default);`,
      "}",
    ) + "\n"
  );
}

/** The `<Base>Repository` implementation (Infrastructure layer). */
export function renderBaseReaderImpl(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string {
  return read.layout === "sharedTable"
    ? renderTphBaseReaderImpl(base, ns)
    : renderTpcBaseReaderImpl(base, variantsOf(read, ctx), ns);
}

const PAGE_LINES = [
  "        var __totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)__total / pageSize) : 0;",
];

/** TPH: one query over the root set; EF applies every root-hosted filter. */
function renderTphBaseReaderImpl(base: EnrichedAggregateIR, ns: string): string {
  const B = base.name;
  const set = efSetName(B);
  return (
    lines(
      "// Auto-generated.",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      "using Microsoft.EntityFrameworkCore;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(B)};`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${B}Repository : I${B}Repository`,
      "{",
      "    private readonly AppDbContext _db;",
      "",
      `    public ${B}Repository(AppDbContext db)`,
      "    {",
      "        _db = db;",
      "    }",
      "",
      `    public async Task<${B}?> GetByIdAsync(${B}Id id, CancellationToken cancellationToken = default)`,
      "    {",
      `        return await _db.${set}.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id, cancellationToken);`,
      "    }",
      "",
      `    public async Task<Paged<${B}>> FindPageAsync(int page, int pageSize, CancellationToken cancellationToken = default)`,
      "    {",
      `        var __total = await _db.${set}.CountAsync(cancellationToken);`,
      ...PAGE_LINES,
      `        var __items = await _db.${set}.AsNoTracking().OrderBy(x => x.Id).Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(cancellationToken);`,
      `        return new Paged<${B}>(__items, page, pageSize, __total, __totalPages);`,
      "    }",
      "}",
    ) + "\n"
  );
}

/** TPC: each concrete repository's own read, merged in `Id` order. */
function renderTpcBaseReaderImpl(
  base: EnrichedAggregateIR,
  variants: readonly Variant[],
  ns: string,
): string {
  const B = base.name;
  const field = (c: EnrichedAggregateIR): string => `_${N.stem(plural(c.name))}`;
  const ctorParam = (c: EnrichedAggregateIR): string => `${N.stem(plural(c.name))}`;
  const concretes = variants.map((v) => v.agg);
  const concreteUsings = [
    ...new Set(concretes.map((c) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(c.name)};`)),
  ].sort();
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(B)};`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      ...concreteUsings,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${B}Repository : I${B}Repository`,
      "{",
      ...concretes.map((c) => `    private readonly I${c.name}Repository ${field(c)};`),
      "",
      `    public ${B}Repository(${concretes
        .map((c) => `I${c.name}Repository ${ctorParam(c)}`)
        .join(", ")})`,
      "    {",
      ...concretes.map((c) => `        ${field(c)} = ${ctorParam(c)};`),
      "    }",
      "",
      `    public async Task<IReadOnlyList<${B}>> FindAllAsync(CancellationToken cancellationToken = default)`,
      "    {",
      `        var result = new List<(IComparable Key, ${B} Row)>();`,
      ...concretes.map(
        (c) =>
          `        result.AddRange((await ${field(c)}.${csFindMethodName("all")}(cancellationToken)).Select(x => ((IComparable)x.Id.Value, (${B})x)));`,
      ),
      "        return result.OrderBy(r => r.Key).Select(r => r.Row).ToList();",
      "    }",
      "",
      `    public async Task<Paged<${B}>> FindPageAsync(int page, int pageSize, CancellationToken cancellationToken = default)`,
      "    {",
      "        var __all = await FindAllAsync(cancellationToken);",
      "        var __total = __all.Count;",
      ...PAGE_LINES,
      "        var __items = __all.Skip((page - 1) * pageSize).Take(pageSize).ToList();",
      `        return new Paged<${B}>(__items, page, pageSize, __total, __totalPages);`,
      "    }",
      "}",
    ) + "\n"
  );
}

/** `Api/<Bases>Controller.cs` — `GET /api/<bases>` (paged, tagged items) and,
 *  under TPH, `GET /api/<bases>/{id}` (one tagged row; 404 when absent or
 *  hidden by a restriction).  Each item is `{ "type": "<Concrete>", …that
 *  concrete's own by-id wire body }` (the tagged-union wire, payloads.md).
 *
 *  Both reads check every concrete's list-read gate (`readLadder`) before they load:
 *  a caller who fails any one gets that concrete's own pre-load 403
 *  (`Forbidden: find <name>`).  A concrete's `mask unless` fields are redacted
 *  per row by its own response projection, under the request's principal. */
export function renderBaseController(
  base: EnrichedAggregateIR,
  read: PolymorphicRead,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  routePrefix: string,
): string {
  const B = base.name;
  const gates = readLadderGates(readLadder(base, ctx));
  const C = plural(N.type(B));
  const gateUsesUser = gates.some((g) => findGateUsesCurrentUser(g.find));
  const gateUsings = new Set<string>();
  if (gateUsesUser) gateUsings.add(`${ns}.Auth`);
  for (const g of gates)
    collectCsExprUsings(ladderPredicates(findLadder(g.find))[0], gateUsings, ns);
  gateUsings.delete(`${ns}.${ROLE_ROOT.Domain}.Common`);
  const gateLines = [
    ...(gateUsesUser ? ["        var currentUser = _currentUser.User;"] : []),
    ...gates.map(
      (g) =>
        `        if (!(${renderCsGate(ladderPredicates(findLadder(g.find))[0])})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(`Forbidden: find ${g.find.name}`)});`,
    ),
  ];
  // Each route declares the 403 its derived operation answers.
  const forbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const ops = polymorphicReadOperations(base, ctx);
  const forbidden = (kind: "find" | "getById"): string[] =>
    ops.find((o) => o.kind === kind)?.errorStatuses.includes(forbiddenStatus)
      ? [csProducesProblem("forbidden", ctx.structuralErrorStatuses)]
      : [];
  const readers = DOMAIN_NAMES.csharp.stem(plural(B));
  const ctorParams = [
    `I${B}Repository ${readers}`,
    "IOptions<JsonOptions> json",
    ...(gateUsesUser ? ["ICurrentUserAccessor currentUser"] : []),
  ].join(", ");
  const ctorBody = [
    `_${readers} = ${readers};`,
    "_json = json.Value.JsonSerializerOptions;",
    ...(gateUsesUser ? ["_currentUser = currentUser;"] : []),
  ].join(" ");
  const variants = variantsOf(read, ctx);
  const route = `${routePrefix}${routeSegmentFor(B)}`;
  const [pageParam, pageSizeParam] = csPagedQueryParams();
  const idClr = csIdValueClrType();
  // Most-derived arm first is moot (every concrete is a leaf), but a C#
  // `switch` over type patterns must still name each concrete once.
  const arms = variants.map(
    (v) =>
      `        ${v.agg.name} ${reservedLocal(N.stem(v.agg.name), v.agg.name)} => Tagged(${JSON.stringify(v.tag)}, ${projectEntityExpr(reservedLocal(N.stem(v.agg.name), v.agg.name), v.agg, ctx)}),`,
  );
  const responseUsings = [
    ...new Set(
      variants.flatMap((v) => [
        `using ${ns}.${ROLE_ROOT.Domain}.${plural(v.agg.name)};`,
        `using ${ns}.${ROLE_ROOT.Application}.${plural(v.agg.name)}.Responses;`,
      ]),
    ),
  ];
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Linq;",
      "using System.Text.Json;",
      "using System.Text.Json.Nodes;",
      "using System.Threading.Tasks;",
      "using Microsoft.AspNetCore.Mvc;",
      "using Microsoft.Extensions.Options;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(B)};`,
      ...responseUsings,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      ...[...gateUsings].sort().map((u) => `using ${u};`),
      "",
      `namespace ${ns}.Api;`,
      "",
      "[ApiController]",
      `[Route("${route}")]`,
      `public sealed class ${C}Controller : ControllerBase`,
      "{",
      `    private readonly I${B}Repository _${readers};`,
      "    private readonly JsonSerializerOptions _json;",
      ...(gateUsesUser ? ["    private readonly ICurrentUserAccessor _currentUser;"] : []),
      `    public ${C}Controller(${ctorParams}) { ${ctorBody} }`,
      "",
      "    [HttpGet]",
      "    [ProducesResponseType(typeof(Paged<JsonObject>), 200)]",
      ...forbidden("find"),
      csProducesProblem("field-invalid"),
      `    public async Task<ActionResult<Paged<JsonObject>>> All${B}(${pageParam}, ${pageSizeParam})`,
      "    {",
      ...gateLines,
      `        var result = await _${readers}.FindPageAsync(page, pageSize, HttpContext.RequestAborted);`,
      "        return Ok(new Paged<JsonObject>(result.Items.Select(ToWire).ToList(), result.Page, result.PageSize, result.Total, result.TotalPages));",
      "    }",
      ...(read.layout === "sharedTable"
        ? [
            "",
            '    [HttpGet("{id}")]',
            "    [ProducesResponseType(typeof(JsonObject), 200)]",
            ...forbidden("getById"),
            csProducesProblem("not-found"),
            csProducesProblem("field-invalid"),
            `    public async Task<ActionResult<JsonObject>> Get${B}ById([FromRoute] ${idClr} id)`,
            "    {",
            ...gateLines,
            `        var found = await _${readers}.GetByIdAsync(new ${B}Id(id), HttpContext.RequestAborted);`,
            `        if (found is null) ${dotnetNotFoundThrow(ns, B, "id")}`,
            "        return Ok(ToWire(found));",
            "    }",
          ]
        : []),
      "",
      `    private JsonObject ToWire(${B} row) => row switch`,
      "    {",
      ...arms,
      `        _ => throw new InvalidOperationException($"unmapped ${B} subtype {row.GetType().Name}"),`,
      "    };",
      "",
      "    /// The concrete's own wire body with the `type` tag first.",
      "    private JsonObject Tagged(string type, object response)",
      "    {",
      "        var body = JsonSerializer.SerializeToNode(response, response.GetType(), _json)!.AsObject();",
      '        var tagged = new JsonObject { ["type"] = type };',
      "        foreach (var (key, value) in body.ToList())",
      "        {",
      "            body.Remove(key);",
      "            tagged[key] = value;",
      "        }",
      "        return tagged;",
      "    }",
      "}",
    ) + "\n"
  );
}
