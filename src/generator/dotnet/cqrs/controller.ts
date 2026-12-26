import { operationVersionCheck, readsIfMatch } from "../../../ir/enrich/version-check.js";
import { createInputFields } from "../../../ir/enrich/wire-projection.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import { unionInstanceName } from "../../../ir/stdlib/unions.js";
import type {
  AggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import { operationIsGuarded } from "../../../ir/types/loom-ir.js";
import { type ApiOperationIR, apiStatusContext, isAllFind } from "../../../ir/util/api-surface.js";
import { operationNameOf } from "../../../ir/util/declared-request.js";
import { deriveAggregateOperations } from "../../../ir/util/derived-operations.js";
import { mergePatchFields } from "../../../ir/util/merge-patch.js";
import { isPermissionQueryOp } from "../../../ir/util/op-gates.js";
import { valueObjectPool } from "../../../ir/util/reachable-types.js";
import {
  aggregateTypeKey,
  errorVariantCode,
  errorVariantResponse,
} from "../../../ir/util/wire-policy.js";
import { escapeCsharpIdent, plural, upperFirst } from "../../../util/naming.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { findUnionSpec, unionMembers } from "../../_payload/union-wire.js";
import {
  csIdValueClrType,
  isWireValueType,
  wireToCommandArgument,
  wireType,
} from "../dto-mapping.js";
import type { ControllerShape } from "../emit/api.js";
import { CS_PAGED_QUERY_PARAMS } from "../emit/common.js";
import { renderController } from "../emit.js";
import { ROLE_ROOT } from "../layout.js";
import { AMBIENT_CURRENT_USER, renderCsExpr } from "../render-expr.js";
import { requestVoValidatorName } from "../validator-emit.js";
import { hasNullableWireDefault, omitsToEmptyCollection } from "../wire-default.js";

/** One arm of a return-typed operation's controller translation. */
export interface ReturnUnionArm {
  tag: string;
  isError: boolean;
  /** Error arm: the HTTP status, RFC-7807 title + type URI. */
  status: number;
  title: string;
  typeUri: string;
  /** Success arm: the App-DTO variant constructor args (`v.Id`, `v.Code`, …);
   *  `["v.Value"]` for a scalar, `[]` for `none`. */
  ctorArgs: string[];
  /** ERROR arm: the declared payload fields as `{ wire key, C# accessor }` —
   *  `error NotFound { resource: string }` → `[{ json: "resource",
   *  accessor: "v.Resource" }]`.  They ride the problem body as 7807 extension
   *  members (RS-19); dropping them shipped a 404 with no payload. */
  errorFields: { json: string; accessor: string }[];
  /** ERROR arm: the wire `code` — `<Ctx>.<Error>.message`. */
  code: string;
}

/** Controller-side translation spec for an exception-less operation return. */
export interface ReturnUnionSpec {
  unionName: string;
  /** Fully-qualified Domain union namespace (the `_mediator.Send` result type)
   *  and Application wire-DTO namespace — both define `<Union>` / `<Union>_<Tag>`,
   *  so the controller spells them out to disambiguate. */
  domainNs: string;
  appNs: string;
  arms: ReturnUnionArm[];
}

/** Build the controller-shape spec for ONE public operation (F5d
 *  decomposition) — the object `renderController`'s `publicOps` array
 *  carries per op, and the input `renderOperationActionBlock` consumes.
 *  The cqrs StyleAdapter's `emitEndpoint(op)` builds a single spec
 *  through this. */
export function buildOperationSpec(
  agg: AggregateIR,
  op: AggregateIR["operations"][number],
  ctx: EnrichedBoundedContextIR,
  ns: string,
): Omit<ControllerShape["publicOps"][number], "apiOp" | "probeOp"> {
  return {
    name: op.name,
    requestName: `${operationNameOf(ctx.payloads, agg, op.name)}Request`,
    // URL segment from routeSlug (D-URLSTYLE); name stays the verb
    // for the C# action method + command type.
    routeSlug: op.routeSlug,
    cmdArgs: operationCommandArgs(op, ctx, ns),
    // Wire-shape key set for --trace's wire_in line.  Param names
    // are lowerCamel in the IR — same form the JSON wire uses
    // (default ASP.NET JsonNamingPolicy.CamelCase).
    paramNames: op.params.map((p) => p.name),
    requestValidator:
      requestVoValidatorName(
        `${operationNameOf(ctx.payloads, agg, op.name)}Request`,
        op.params.map((p) => ({ name: p.name, type: p.type })),
        valueObjectPool(ctx),
      ) ?? undefined,
    guarded: operationIsGuarded(op),
    // The GET can_<op> companion: present exactly for an operation with a
    // permission query (`isPermissionQueryOp`).
    whenGated: isPermissionQueryOp(op),
    // A versioned aggregate's `update` declares 409 (stale `If-Match` →
    // optimistic-concurrency conflict), mirroring the Hono contract so the
    // conformance error-response dimension compares equal.
    versionedUpdate: readsIfMatch(operationVersionCheck(agg, op)),
    // Exception-less return-typed op: the controller-side translation spec
    // (Domain union → ProblemDetails / Ok-wrapped wire DTO).
    returnUnion: buildReturnUnionSpec(op, agg, ctx, ns),
    // Scalar return-typed op (BUG-003): the value's wire type, driving the
    // `[ProducesResponseType(typeof(<Wire>), 200)]` + `return Ok(result)` path.
    returnScalar: buildReturnScalarSpec(op, ctx),
  };
}

/** The command arguments an operation's request DTO converts to, in parameter
 *  order — a merge-patch update's trailing `PatchedKeys()` included.  The
 *  derived controller and an explicit route that carries the same request
 *  convert alike. */
export function operationCommandArgs(
  op: OperationIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string[] {
  return (
    mergePatchCmdArgs(op, ctx, ns) ??
    op.params.map((p) =>
      wireToCommandArgument(`request.${upperFirst(p.name)}`, p.type, ctx, {
        ns,
        pointer: `/${p.name}`,
      }),
    )
  );
}

/** The fields a create request carries and its command is built from: an
 *  event-sourced aggregate's `create` action params, else the create input. */
export function createRequestFieldsOf(agg: AggregateIR): AggregateIR["fields"] {
  const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
  return esCreate
    ? esCreate.params.map(
        (p) => ({ name: p.name, type: p.type, optional: false }) as AggregateIR["fields"][number],
      )
    : createInputFields(agg);
}

/** A merge-patch update's command arguments (RS-47): every request property
 *  is nullable, so a REQUIRED field's absent key binds a placeholder the
 *  handler never reads — it passes the stored value for every key outside
 *  `PatchedKeys()`, the trailing argument.  An optional field converts exactly
 *  as before (`null` is a value the patch may carry).  `undefined` for any
 *  other operation. */
function mergePatchCmdArgs(
  op: OperationIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string[] | undefined {
  const fields = mergePatchFields(op);
  if (!fields) return undefined;
  return [
    ...fields.map((f) => {
      const expr = `request.${upperFirst(f.name)}`;
      const site = { ns, pointer: `/${f.name}` };
      if (f.nullable) return wireToCommandArgument(expr, f.type, ctx, site);
      const present = isWireValueType(f.type) ? `${expr}!.Value` : `${expr}!`;
      return `(${expr} is null ? default! : ${wireToCommandArgument(present, f.type, ctx, site)})`;
    }),
    "request.PatchedKeys()",
  ];
}

/** Wire type for a SCALAR operation return (`operation describe(): string` —
 *  non-void, non-`or`-union).  `undefined` for a void op (204) or a union op
 *  (handled by `buildReturnUnionSpec`).  The handler already projects the
 *  domain value to this wire type (`projectToResponse`), so the controller
 *  returns it raw at 200 — no Union DTO wrapping. */
function buildReturnScalarSpec(
  op: OperationIR,
  ctx: EnrichedBoundedContextIR,
): { wireType: string } | undefined {
  if (!op.returnType || op.returnType.kind === "union") return undefined;
  return { wireType: wireType(op.returnType, ctx, "response") };
}

function buildReturnUnionSpec(
  op: OperationIR,
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): ReturnUnionSpec | undefined {
  if (op.returnType?.kind !== "union") return undefined;
  const variants = op.returnType.variants;
  const members = unionMembers(variants, ctx);
  const isError = (i: number): boolean => {
    const v = variants[i]!;
    return v.kind === "entity" && v.declKind === "error";
  };
  const arms: ReturnUnionArm[] = members.map((m, i) => {
    const variant = errorVariantResponse(m.tag, ctx.errorStatusOverrides);
    const ctorArgs =
      m.shape === "none"
        ? []
        : m.shape === "scalar"
          ? ["v.Value"]
          : m.fields.map((f) => `v.${upperFirst(f.name)}`);
    return {
      tag: m.tag,
      isError: isError(i),
      status: variant.status,
      title: variant.title,
      typeUri: variant.type,
      ctorArgs,
      errorFields:
        m.shape === "record"
          ? m.fields.map((f) => ({ json: f.name, accessor: `v.${upperFirst(f.name)}` }))
          : [],
      code: errorVariantCode(ctx.name, m.tag),
    };
  });
  return {
    unionName: unionInstanceName(variants),
    domainNs: `${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}`,
    appNs: `${ns}.${ROLE_ROOT.Application}.${plural(agg.name)}.Responses`,
    arms,
  };
}

/** The command arguments a create request converts to, one per field of
 *  `requiredFields`: the derived controller and an explicit route that carries
 *  the same request convert alike. */
export function createCommandArgs(
  agg: AggregateIR,
  requiredFields: AggregateIR["fields"],
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string[] {
  return requiredFields.map((f) => {
    const wireArg = wireToCommandArgument(`request.${upperFirst(f.name)}`, f.type, ctx, {
      ns,
      pointer: `/${f.name}`,
    });
    // Widened to VALUE-OBJECT defaults alongside the server-sourced ones:
    // both are emitted as a NULLABLE request param (neither is a C#
    // compile-time constant), so both coalesce here.  `renderCsExpr` yields
    // the DOMAIN value in each case — `DateTime.UtcNow` / the ambient claim
    // / `new Money(0m, "USD")` — which is exactly the command's param type.
    if (f.default !== undefined && hasNullableWireDefault(f)) {
      // The nullable request field coalesces to the per-request default.
      // `renderCsExpr` yields the DOMAIN value (`DateTime.UtcNow`, the
      // ambient claim) matching the command's param type; in the `: <parse>`
      // arm C# flow-narrows `request.X` to non-null, so the parse is clean.
      const dflt = renderCsExpr(f.default, {
        thisName: "this",
        currentUserExpr: AMBIENT_CURRENT_USER,
      });
      return `request.${upperFirst(f.name)} is null ? ${dflt} : ${wireArg}`;
    }
    // An omitted non-nullable collection is the empty collection (the
    // request field is nullable; see `omitsToEmptyCollection`).
    if (omitsToEmptyCollection(agg, f)) {
      return `request.${upperFirst(f.name)} is null ? [] : ${wireArg}`;
    }
    return wireArg;
  });
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export function emitController(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  requiredFields: AggregateIR["fields"],
  ns: string,
  out: Map<string, string>,
  routePrefix?: string,
  emitTrace?: boolean,
  usingDapper?: boolean,
  /** Force the POST create action on/off.  Defaults to
   *  `emitsRestCreate(agg)` — a canonical `create` (explicit / crud) for a
   *  state aggregate, or a creation event for an event-sourced one. */
  createActionOverride?: boolean,
  /** Strongly-typed id class for the route id param (default `<Agg>Id`); a TPH
   *  concrete passes its base's `<Base>Id` (the shared inherited key). */
  idClass: string = `${agg.name}Id`,
  /** The aggregate's cached by-id read, when a cache resource caches it. */
  cache?: CachedByIdRead,
): void {
  // Namespaces the wire→command conversions below reach into (e.g.
  // System.Globalization for a datetime/money parse); collected over the
  // same types those conversions consume so the controller file imports
  // each once, only when actually needed.
  // THE UNIFICATION SEAM (api-surface.ts): the aggregate's HTTP surface —
  // which routes exist, at which method + path, declaring which error
  // statuses — comes from the shared derivation.  This file keeps what is
  // genuinely .NET's: DTO/command names, binding, handler bodies, the
  // union-absent ProblemDetails payload.  The entity-history action stays a
  // named local extra (`apiSurfaceCoverage.notLifted` documents it).
  const derivedOps = deriveAggregateOperations(agg, repo, apiStatusContext(ctx), ctx.payloads);
  const opEntries = derivedOps.filter((o) => o.kind === "operation");
  const probeByOp = new Map<unknown, ApiOperationIR>(
    derivedOps.filter((o) => o.kind === "gateProbe").map((o) => [o.operation, o]),
  );
  const findEntries = derivedOps.filter((o) => isAllFind(o));
  const exposedFinds = findEntries.map((o) => o.find!);
  const usings = new Set<string>();
  // A paged find's action returns `Paged<…Response>` from the shared runtime.
  if (exposedFinds.some((f) => pagedReturn(f.returnType)))
    usings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
  // A server-sourced field default (`now()` / `currentUser.*`) is applied
  // per-request in the create command construction (the field is a nullable
  // optional request param): `request.X is null ? <default> : <parse>`.  A
  // `currentUser.*` default binds the ambient principal via RequestContext
  // (Domain.Common); a bare now() does not.
  if (
    requiredFields.some(
      (f) =>
        f.default !== undefined &&
        isServerSourcedDefault(f.default) &&
        !(f.default.kind === "literal" && f.default.lit === "now"),
    )
  )
    usings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
  out.set(
    `${ROLE_ROOT.Api}/${upperFirst(plural(agg.name))}Controller.cs`,
    renderController(agg, repo, ns, {
      typeKey: aggregateTypeKey(ctx.name, agg.name),
      cache,
      idClass,
      idClrType: csIdValueClrType(),
      createAction: createActionOverride ?? derivedOps.some((o) => o.kind === "create"),
      destroyAction: derivedOps.some((o) => o.kind === "destroy"),
      createApiOp: derivedOps.find((o) => o.kind === "create"),
      getByIdApiOp: derivedOps.find((o) => o.kind === "getById")!,
      destroyApiOp: derivedOps.find((o) => o.kind === "destroy"),
      // Entity history (docs/audit.md): the derived read sits BESIDE `finds`
      // (see `RepositoryIR.historyFind`), so it drives its own action rather
      // than riding the `exposedFinds` loop.  `guarded` is the gate the find
      // inherited from the aggregate's list read — declared so the action's
      // OpenAPI 403 matches what the handler can actually throw.
      historyAction: repo?.historyFind
        ? { guarded: ladderPredicates(findLadder(repo.historyFind)).length > 0 }
        : undefined,
      // The create validator's existence is decided by the RECORD's field set,
      // so probe `requiredFields` — the very list `emitRequestDtos` builds the
      // record from (the event-sourced `create` action's params when the
      // aggregate is event-sourced, `createInputFields` otherwise).  Probing
      // `createInputFields(agg)` instead let the controller call a
      // `Create<Agg>RequestValidator` the validator emitter never wrote, on any
      // event-sourced aggregate whose FIELDS carry a rule-bearing VO its create
      // params do not.
      createRequestValidator:
        requestVoValidatorName(
          `Create${agg.name}Request`,
          requiredFields.map((f) => ({ name: f.name, type: f.type })),
          valueObjectPool(ctx),
        ) ?? undefined,
      createCmdArgs: createCommandArgs(agg, requiredFields, ctx, ns),
      publicOps: opEntries.map((o) => ({
        ...buildOperationSpec(agg, o.operation!, ctx, ns),
        apiOp: o,
        probeOp: probeByOp.get(o.operation),
      })),
      finds: findEntries.map((entry) => {
        const find = entry.find!;
        const paged = pagedReturn(find.returnType);
        // A single-success union find returns the SUCCESS variant's
        // `<Agg>Response` directly at 200 (exception-less.md §4); the
        // query/handler yield it as an optional twin (`<Agg>Response?`).
        const isUnion = find.returnType.kind === "union";
        // Producer-side absence translation (validator-pinned shape): a null
        // result maps to its HTTP edge — `none` rides the optional-find 404, an
        // `error` payload becomes ProblemDetails at its mapped status (api
        // `httpStatus` override or the stdlib default).  The error variant is
        // NEVER part of the 200 schema.
        const spec = isUnion ? findUnionSpec(find.returnType, agg.name, ctx) : null;
        const unionAbsent = spec
          ? spec.absent.kind === "none"
            ? ({ kind: "none" } as const)
            : ({
                kind: "error",
                status: errorVariantResponse(spec.absent.tag, ctx.errorStatusOverrides).status,
                title: errorVariantResponse(spec.absent.tag).title,
                typeUri: errorVariantResponse(spec.absent.tag).type,
                // The `resource` extension carries the aggregate name when the
                // error payload declares it — matching the cross-backend absent
                // body (Hono / Python / Java / Phoenix / vanilla all emit it).
                resource: spec.absent.hasResource ? agg.name : undefined,
                code: errorVariantCode(ctx.name, spec.absent.tag),
              } as const)
          : undefined;
        return {
          unionAbsent,
          name: find.name,
          isRoot: isAllFind(entry),
          apiOp: entry,
          responseType: isUnion ? `${agg.name}Response` : undefined,
          paramNames: find.params.map((p) => p.name),
          queryRouteParams: [
            ...find.params.map((p) => {
              // A required find param must bind required so Swashbuckle emits
              // `required: true` — a non-nullable reference type alone reads as
              // optional, diverging from Hono/Phoenix (which mark it required).
              // Optional params (`kind === "optional"`) stay optional.  Attribute
              // fully-qualified to avoid an unused `using` under /warnaserror.
              const bind =
                p.type.kind === "optional"
                  ? ""
                  : "[Microsoft.AspNetCore.Mvc.ModelBinding.BindRequired] ";
              return `[FromQuery] ${bind}${wireType(p.type, ctx, "request")} ${escapeCsharpIdent(p.name)}`;
            }),
            // Paged finds auto-gain 1-based page/pageSize + sort/dir query
            // params with defaults (P3b / M-T2.6), mirroring the Hono contract.
            ...(paged ? CS_PAGED_QUERY_PARAMS : []),
          ].join(", "),
          queryConstructorArgs: [
            ...find.params.map((p) =>
              wireToCommandArgument(escapeCsharpIdent(p.name), p.type, ctx, {
                ns,
                pointer: `/${p.name}`,
              }),
            ),
            ...(paged ? ["page", "pageSize", "sort", "dir"] : []),
          ].join(", "),
          guarded: ladderPredicates(findLadder(find)).length > 0,
          returnShape: (paged
            ? "paged"
            : isUnion
              ? "union"
              : find.returnType.kind === "array"
                ? "list"
                : find.returnType.kind === "optional"
                  ? "optional"
                  : "single") as "list" | "optional" | "single" | "paged" | "union",
        };
      }),
      extraUsings: [...usings].sort(),
      routePrefix,
      emitTrace,
      usingDapper,
      // Structural-conflict `httpStatus` overrides (M-T3.4a) — drives the
      // destroy FK-restrict arm + the per-op when/versioned 409 declarations.
      structuralStatuses: ctx.structuralErrorStatuses,
    }),
  );
}
