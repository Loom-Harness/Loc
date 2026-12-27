// ---------------------------------------------------------------------------
// The reference wire contract: one OpenAPI 3.1 document per backend
// deployable, `contracts/<deployable>.openapi.json`.
//
// Rendered purely from the plan facts every backend renders its routes from
// (the derived aggregate operations with their statuses, the declared request
// and response records, the routed parameter bindings, the workflow and
// projection route facts, the sign-in and operating-scope facts).  Each
// backend still serves its own document; the parity gate compares each of
// them against this one, so a backend that answers differently from the plan
// is the one that is wrong.
//
// This module renders; it decides nothing.  Every status, parameter, field
// set and optionality it writes is read from a shared helper, and
// `test/system/openapi-reference-census.test.ts` forbids re-deriving them
// here.  What is this module's own is the JSON Schema spelling of a wire type.
//
// Pure and browser-safe: it runs in the playground and under `loom_diff`.
// ---------------------------------------------------------------------------

import { requestComponentNamer } from "../generator/_openapi/request-component-names.js";
import {
  opUnionResponses,
  type UnionMember,
  unionMembers,
} from "../generator/_payload/union-wire.js";
import {
  camelId,
  opCreate,
  opDestroy,
  opFind,
  opGetById,
  SCHEMA_NAMES,
} from "../generator/_symbols/plan.js";
import { isNumberSized, sizeOf } from "../ir/enrich/codec.js";
import { accessRecord, switchLeavesHomeTenant } from "../ir/plan/access-record.js";
import { workflowStartOperation } from "../ir/plan/command-bus.js";
import { contractComponents } from "../ir/plan/contract-components.js";
import { createRequestRecord } from "../ir/plan/create-request.js";
import { createRequestRequiredNames } from "../ir/plan/create-request-required.js";
import { mountedSurfaceView, servesDerivedRoute } from "../ir/plan/derived-surface.js";
import { tenantContextDeclared } from "../ir/plan/entry-rules.js";
import { anonymousRoutes, entrySurface, requiresSignIn } from "../ir/plan/entry-surface.js";
import { sharedContexts } from "../ir/plan/event-org.js";
import { eventStreamUnionAggregate } from "../ir/plan/event-stream.js";
import { linkOnlyRoutes } from "../ir/plan/link-tenant.js";
import { projectionQueryParams } from "../ir/plan/projection-params.js";
import {
  historyRouteStatuses,
  projectionRouteStatuses,
  queryProjectionRouteStatuses,
  workflowInstanceRouteStatuses,
} from "../ir/plan/read-route-status.js";
import { mountedOperations, routedPolymorphicRead } from "../ir/plan/repo-polymorphic.js";
import { handlerPatchedTypes, routedRequestSlot } from "../ir/plan/request-slot.js";
import { resolveRoute } from "../ir/plan/route-handler.js";
import { routeSuccess } from "../ir/plan/route-success.js";
import { tenantSourceOf } from "../ir/plan/tenant-source.js";
import { workflowRequestParams } from "../ir/plan/workflow-request.js";
import { commandCreateReturnsSelf } from "../ir/plan/workflow-result.js";
import { workflowRouteErrorStatuses } from "../ir/plan/workflow-route-status.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_DIRECTIONS,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
  pagedSortDefault,
} from "../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
  EntityPartIR,
  FieldIR,
  PayloadIR,
  ProjectionIR,
  SystemIR,
  TypeIR,
  WireField,
  WorkflowIR,
} from "../ir/types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../ir/types/projection.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../ir/types/wire-types.js";
import {
  type ApiOperationIR,
  aggregateSegment,
  derivedRouteTag,
  successStatus,
} from "../ir/util/api-surface.js";
import { bytesType } from "../ir/util/bytes-type.js";
import { commandBodyOptional } from "../ir/util/command-body.js";
import { declaredRequestFor, operationIdOf } from "../ir/util/declared-request.js";
import {
  foreignValueTypeSeeds,
  foreignValueTypes,
  withForeignValueTypes,
} from "../ir/util/foreign-event-types.js";
import { routedAbsenceAnswers404 } from "../ir/util/handler-contracts.js";
import { nullableSelectFields } from "../ir/util/join-read.js";
import { wireMaskable } from "../ir/util/mask-of.js";
import { mergeContexts } from "../ir/util/merge-contexts.js";
import { isMergePatchUpdate } from "../ir/util/merge-patch.js";
import {
  pagedRunSortColumns,
  pagedRunSortDefault,
  pagesInReadOrder,
  writtenPageControls,
} from "../ir/util/paged-run.js";
import { wholeTableAggregates } from "../ir/util/projection-aggregate.js";
import { responseWireFor } from "../ir/util/response-wire.js";
import {
  apisServedBy,
  routedErrorStatuses,
  routedPagedRun,
  routedParamBindings,
  routeFormBody,
  routeReplyPlan,
} from "../ir/util/routed-handler.js";
import { sortableFields } from "../ir/util/sortable-fields.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { reasonPhrase, successPhrase } from "../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  commandStarts,
  workflowRunPath,
} from "../ir/util/workflow-command-route.js";
import { descriptorFor, factsFor } from "../platform/metadata.js";
import { API_BASE_PATH } from "../util/api-base.js";
import { EVENT_STREAM_META_FIELDS } from "../util/event-stream.js";
import { sizeDescription } from "../util/exact-decimal.js";
import { inLanguageOf, snake, upperFirst } from "../util/naming.js";
import {
  opHandler,
  opProjection,
  opProjectionGet,
  opProjectionList,
  opWorkflowInstanceById,
  opWorkflowInstances,
} from "../util/openapi-ids.js";
import { PAGING_WIRE } from "../util/paging-controls.js";
import {
  ACCESS_REASON_HEADER,
  ACCESS_REASON_MAX_LENGTH,
  CURRENT_TENANT_HEADER,
  LINK_TENANT_PARAM,
} from "../util/principal.js";
import { serviceSlug } from "../util/service-slug.js";
import { routeSegmentFor } from "../util/storage-names.js";
import { contextForEmission, systemForEmission } from "./deployable-view.js";
import { operationRules } from "./openapi-rules.js";

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

const INT32 = { minimum: -2147483648, maximum: 2147483647 };
const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const UUID: Schema = { type: "string", format: "uuid", pattern: UUID_PATTERN };
/** An id a live backend answers; a frozen one publishes a plain string. */
const answeredId = (used: Used): Schema =>
  used.uuidGuids ? { type: "string", format: "uuid" } : { type: "string" };
/** A read row's key: an id, or the text of any other key type. */
const rowKey = (t: TypeIR, used: Used): Schema =>
  t.kind === "id" ? answeredId(used) : { type: "string" };
const FILE_REF: Schema = {
  type: "object",
  properties: {
    url: { type: "string" },
    key: { type: "string" },
    contentType: { type: "string" },
    size: { type: "integer" },
  },
  required: ["url", "key", "contentType", "size"],
};
/** A live backend keeps the uploaded file's own name. */
const NAMED_FILE_REF: Schema = {
  ...FILE_REF,
  properties: { ...(FILE_REF.properties as Record<string, Schema>), name: { type: "string" } },
};

/** The RFC 9457 problem body every error status answers with. */
const PROBLEM_DETAILS: Schema = {
  type: "object",
  properties: {
    type: { type: ["string", "null"] },
    title: { type: ["string", "null"] },
    status: { type: ["integer", "null"] },
    detail: { type: ["string", "null"] },
    instance: { type: ["string", "null"] },
    code: { type: ["string", "null"] },
    params: { type: ["object", "null"], additionalProperties: {} },
    errors: {
      type: ["array", "null"],
      items: {
        type: "object",
        properties: {
          pointer: { type: "string" },
          message: { type: "string" },
          code: { type: ["string", "null"] },
          params: { type: ["object", "null"], additionalProperties: {} },
        },
        required: ["pointer", "message"],
      },
    },
  },
};

type Direction = "request" | "query" | "response";

/** A `bytes` value in a JSON body: a base64 string. */
const BYTES_JSON: Schema = { type: "string", format: "byte" };

/** A schema that also admits `null`.  A named schema stays a bare `$ref`:
 *  its field is left out of `required`, which is how the document says a
 *  named value may be absent. */
function nullable(s: Schema): Schema {
  if (typeof s.$ref === "string") return s;
  const t = s.type;
  if (typeof t === "string") return { ...s, type: [t, "null"] };
  if (Array.isArray(t)) return t.includes("null") ? s : { ...s, type: [...t, "null"] };
  return { anyOf: [s, { type: "null" }] };
}

/** `s` or null, where a caller may be answered null.  A frozen backend's
 *  reference leaves a component reference as it is. */
function nullableAnswer(s: Schema, live: boolean): Schema {
  if (live && typeof s.$ref === "string") return { anyOf: [s, { type: "null" }] };
  // A value set admits null only by listing it.
  if (live && Array.isArray(s.enum)) return { ...nullable(s), enum: [...s.enum, null] };
  return nullable(s);
}

/** The JSON Schema of a wire type, in one direction. */
function schemaFor(t: TypeIR, dir: Direction, used: Used): Schema {
  if (t.kind === "union") return unionSchema(unionMembers(t.variants, used.ctx), used);
  if (t.kind === "optional" && t.inner.kind === "union") return schemaFor(t.inner, dir, used);
  // A `bytes` field rides a JSON body as base64 (`format: byte`); a raw body
  // bound to one is the route's `application/octet-stream` request body.
  const bytes = bytesType(t);
  if (bytes) return bytes.optional ? nullable(BYTES_JSON) : BYTES_JSON;
  const info = wireTypeInfo(t, dir === "response" ? "response" : "request");
  if (info.isNullable) {
    const s = schemaFor(peelNullable(t), dir, used);
    return nullableAnswer(s, used.live);
  }
  if (info.isCollection) return { type: "array", items: schemaFor(peelCollection(t), dir, used) };
  switch (info.refKind) {
    case "primitive":
      return exactSchema(t) ?? primitiveSchema(info.primitive as string, dir, used);
    case "id":
      return dir === "response" ? answeredId(used) : UUID;
    case "enum":
      used.enums.add(info.base);
      return ref(info.base);
    case "valueObject":
      used.valueObjects.add(info.base);
      return ref(info.base);
    case "entity":
      return entitySchema(t, dir, used);
    case "provenanced":
      return {
        type: "object",
        properties: {
          value: schemaFor(info.carried as TypeIR, dir, used),
          lineage: { type: ["object", "null"] },
        },
        required: ["value"],
      };
  }
}

/** A `decimal(p, s)` with a size of its own: the wire form and its limits. */
function exactSchema(t: TypeIR): Schema | undefined {
  if (t.kind !== "primitive" || t.precision === undefined) return undefined;
  const size = sizeOf(t);
  return {
    ...(isNumberSized(size) ? { type: "number" } : { type: "string", format: "decimal" }),
    description: sizeDescription(size),
  };
}

function primitiveSchema(name: string, dir: Direction, used: Used): Schema {
  const response = dir === "response";
  switch (name) {
    case "int":
      return response
        ? { type: "integer", format: "int32" }
        : { type: "integer", format: "int32", ...INT32 };
    case "long":
      // The safe-integer ceiling is enforced, never published: a published
      // bound would make the contract narrower than the int64 backends'.
      return { type: "integer" };
    case "decimal":
      return { type: "number" };
    case "money":
      return used.live ? { type: "string", format: "decimal" } : { type: "string" };
    case "string":
      return { type: "string" };
    case "bool":
      return { type: "boolean" };
    case "datetime":
      return response ? { type: "string" } : { type: "string", format: "date-time" };
    case "date":
      return response ? { type: "string" } : { type: "string", format: "date" };
    case "guid":
      return response ? answeredId(used) : used.uuidGuids ? UUID : { type: "string" };
    case "json":
      return {};
    case "File":
      return used.live ? NAMED_FILE_REF : FILE_REF;
    case "AuditEntry":
      used.audit = true;
      return ref("AuditEntry");
    default:
      return {};
  }
}

/** A record-shaped type: an aggregate or part answers its `<Name>Response`, a
 *  declared record its own fields under its own name. */
function entitySchema(t: TypeIR, dir: Direction, used: Used): Schema {
  const e = peelNullable(peelCollection(t));
  if (e.kind !== "entity") return {};
  if (e.declKind === "aggregate" || e.declKind === "part") {
    if (dir !== "response") return {};
    used.entities.add(e.name);
    return ref(`${e.name}Response`);
  }
  // A create that returns its own workflow answers the instance it started.
  if (e.declKind === "workflow") return ref(SCHEMA_NAMES.instanceResponse(e.name));
  if (e.declKind === "projection") {
    used.entities.add(e.name);
    return ref(listsQueryRows(e.name, used) ? `${e.name}Row` : `${e.name}Response`);
  }
  const owner = e.name.endsWith("Response") ? e.name.slice(0, -"Response".length) : undefined;
  if (owner && isEntityName(used.ctx, owner)) {
    used.entities.add(owner);
    return ref(e.name);
  }
  used.payloads.add(e.name);
  return ref(`${e.name}Response`);
}

/** True for a query-time projection whose `<Name>Response` is the list its own
 *  route answers, so one row of it, or a list a handler returns, is spelled with
 *  `<Name>Row`.  A frozen backend's reference is unchanged. */
function listsQueryRows(name: string, used: Used): boolean {
  const p = used.ctx.projections?.find((x) => x.name === name);
  return (
    used.live && !!p?.query?.source && isQueryTimeProjection(p) && wholeTableAggregates(p) === null
  );
}

function isEntityName(ctx: EnrichedBoundedContextIR, name: string): boolean {
  return ctx.aggregates.some(
    (a) => a.name === name || (a.parts ?? []).some((p) => p.name === name),
  );
}

/** The tagged wire object of each union member: `type` names the arm, a
 *  scalar arm carries `value`, a record arm its fields. */
function unionSchema(members: readonly UnionMember[], used: Used): Schema {
  return {
    oneOf: members.map((m) => {
      const properties: Record<string, Schema> = { type: { type: "string", enum: [m.tag] } };
      const required = ["type"];
      if (m.shape === "scalar") {
        properties.value = schemaFor(m.type, "response", used);
        required.push("value");
      } else if (m.shape === "record") {
        for (const f of m.fields) {
          const s: Schema = f.isId ? answeredId(used) : schemaFor(f.type, "response", used);
          properties[f.name] = f.masked ? nullableAnswer(s, used.live) : s;
          if (!f.optional && !f.masked && f.type.kind !== "optional") required.push(f.name);
        }
      }
      return { type: "object", properties, required };
    }),
    discriminator: { propertyName: "type" },
  };
}

/** The named schemas a document references, collected while rendering. */
interface Used {
  ctx: EnrichedBoundedContextIR;
  enums: Set<string>;
  valueObjects: Set<string>;
  entities: Set<string>;
  payloads: Set<string>;
  audit: boolean;
  /** The reference of a live backend says what its server does: an absent named
   *  value is `$ref` or `null` (`docs/decisions/D-ABSENCE-MODEL.md`), and
   *  money is a `decimal` string; a request record's defaults are filled by the
   *  server, and a union is answered at the route's declared status.  A frozen
   *  backend's reference is unchanged. */
  live: boolean;
  /** The deployable's server refuses a `guid` input that is no uuid, and says
   *  `format: uuid` for it and for every id it answers (a frozen backend does neither). */
  uuidGuids: boolean;
}

/** An object schema over `fields`, `required` listing the ones a client must send. */
function objectSchema(
  fields: readonly { name: string; type: TypeIR }[],
  required: (name: string) => boolean,
  dir: Direction,
  used: Used,
): Schema {
  const properties: Record<string, Schema> = {};
  const req: string[] = [];
  for (const f of fields) {
    properties[f.name] = schemaFor(f.type, dir, used);
    if (required(f.name)) req.push(f.name);
  }
  return req.length > 0
    ? { type: "object", properties, required: req }
    : { type: "object", properties };
}

const problem = (status: number) => ({
  description: reasonPhrase(status),
  content: { "application/problem+json": { schema: ref("ProblemDetails") } },
});

const json = (schema: Schema) => ({ "application/json": { schema } });

interface Document {
  paths: Record<string, Record<string, Schema>>;
  schemas: Map<string, Schema>;
  /** The names a component the model does not declare may take. */
  generated: ReadonlySet<string>;
  used: Used;
}

function addOperation(doc: Document, path: string, method: string, op: Schema): void {
  const item = doc.paths[path] ?? {};
  item[method] = op;
  doc.paths[path] = item;
}

/** Publish a component the model does not declare.  Its name is one the plan
 *  lists (`contractComponents`): the validator keeps the model's own value
 *  objects and enums off that list, so a component is never replaced. */
function publish(doc: Document, name: string, schema: Schema): void {
  if (!doc.generated.has(name))
    throw new Error(`internal: the contract publishes '${name}', which contractComponents omits`);
  doc.schemas.set(name, schema);
}

/** The paged carrier of a list: its items and the paging counters. */
function pagedSchema(paged: { arg: TypeIR; name: string }, doc: Document): void {
  publish(doc, paged.name, {
    type: "object",
    properties: {
      items: { type: "array", items: schemaFor(paged.arg, "response", doc.used) },
      page: { type: "integer" },
      pageSize: { type: "integer" },
      total: { type: "integer" },
      totalPages: { type: "integer" },
    },
    required: ["items", "page", "pageSize", "total", "totalPages"],
  });
}

/** The paging controls a paged read parses beside its own parameters. */
function pagingParameters(sort: Schema, live: boolean): Schema[] {
  return [
    {
      name: "page",
      in: "query",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: PAGED_MAX_PAGE, default: PAGED_DEFAULT_PAGE },
    },
    {
      name: "pageSize",
      in: "query",
      required: false,
      schema: {
        type: "integer",
        minimum: 1,
        maximum: PAGED_MAX_PAGE_SIZE,
        default: PAGED_DEFAULT_PAGE_SIZE,
      },
    },
    { name: "sort", in: "query", required: false, schema: sort },
    {
      name: "dir",
      in: "query",
      required: false,
      // A frozen backend takes any text and reads all but `desc` as `asc`.
      schema: {
        type: "string",
        ...(live ? { enum: [...PAGED_DIRECTIONS] } : {}),
        default: "asc",
      },
    },
  ];
}

/** A union return: the success arms at 200, each `error` arm as a problem at its status. */
function unionResponses(
  t: Extract<TypeIR, { kind: "union" }>,
  doc: Document,
): Record<string, Schema> {
  const split = opUnionResponses(t.variants, doc.used.ctx);
  publish(doc, split.successName, unionSchema(split.success, doc.used));
  const out: Record<string, Schema> = {
    200: { description: "OK", content: json(ref(split.successName)) },
  };
  for (const arm of split.errors) {
    publish(doc, arm.problemName, {
      allOf: [
        ref("ProblemDetails"),
        objectSchema(
          arm.fields,
          (n) => arm.fields.some((f) => f.name === n && !f.optional),
          "response",
          doc.used,
        ),
      ],
    });
  }
  for (const { status, arms } of split.errorStatuses) {
    out[status] = {
      description: reasonPhrase(status),
      content: {
        "application/problem+json": {
          schema: { anyOf: [ref("ProblemDetails"), ...arms.map((a) => ref(a.problemName))] },
        },
      },
    };
  }
  return out;
}

/** The success response of a derived aggregate operation. */
function successResponse(op: ApiOperationIR, doc: Document): Record<string, Schema> {
  const status = successStatus(op);
  if (op.kind === "create") {
    const name = SCHEMA_NAMES.createResponse(op.aggregate);
    publish(doc, name, {
      type: "object",
      properties: { id: answeredId(doc.used) },
      required: ["id"],
    });
    return { 201: { description: "Created", content: json(ref(name)) } };
  }
  if (op.kind === "gateProbe") {
    return {
      200: {
        description: "OK",
        content: json({
          type: "object",
          properties: { allowed: { type: "boolean" } },
          required: ["allowed"],
        }),
      },
    };
  }
  if (status === 204) return { 204: { description: "No Content" } };
  const t = op.responseType as TypeIR;
  const paged = pagedReturn(t);
  if (paged) {
    pagedSchema(paged, doc);
    return { 200: { description: "OK", content: json(ref(paged.name)) } };
  }
  if (t.kind === "union") return unionResponses(t, doc);
  return { 200: { description: "OK", content: json(schemaFor(t, "response", doc.used)) } };
}

function pathParameters(op: ApiOperationIR): Schema[] {
  return op.params
    .filter((p) => p.location === "path")
    .map((p) => ({ name: p.name, in: "path", required: true, schema: UUID }));
}

/** The query parameters of a find: its declared parameters, then the paging controls. */
function findParameters(op: ApiOperationIR, agg: AggregateIR, doc: Document): Schema[] {
  const find = op.find;
  if (!find) return [];
  const out: Schema[] = find.params.map((p) => ({
    name: p.name,
    in: "query",
    required: p.type.kind !== "optional",
    schema: schemaFor(p.type, "query", doc.used),
  }));
  if (pagedReturn(find.returnType)) {
    out.push(
      ...pagingParameters(
        {
          type: "string",
          enum: [...sortableFields(agg), ""],
          default: pagedSortDefault(find),
        },
        doc.used.live,
      ),
    );
  }
  return out;
}

/** The request body of a create or an operation: its declared command record,
 *  without the fields the route binds from its path. */
function requestBody(
  op: ApiOperationIR,
  ctx: EnrichedBoundedContextIR,
  agg: AggregateIR,
  name: string,
  doc: Document,
): Schema | undefined {
  const record: PayloadIR | undefined =
    op.kind === "create"
      ? createRequestRecord(ctx.payloads, agg)
      : declaredRequestFor(ctx.payloads, ctx.aggregates, op);
  if (op.kind !== "create" && op.kind !== "operation") return undefined;
  // An operation that takes no parameter reads no body.
  if (op.kind === "operation" && !op.params.some((p) => p.location === "body")) return undefined;
  const pathNames = new Set(op.params.filter((p) => p.location === "path").map((p) => p.name));
  const fields: readonly FieldIR[] = (record?.fields ?? []).filter((f) => !pathNames.has(f.name));
  let required: (n: string) => boolean;
  if (op.kind === "create") {
    const names = new Set(createRequestRequiredNames(ctx.payloads, agg));
    required = (n) => names.has(n);
  } else if (op.operation && isMergePatchUpdate(op.operation)) {
    required = () => false;
  } else {
    const byName = new Map(fields.map((f) => [f.name, f]));
    required = (n) => {
      const f = byName.get(n);
      return !!f && !f.optional && f.type.kind !== "optional";
    };
  }
  publish(doc, name, objectSchema(fields, required, "request", doc.used));
  return {
    content: json(ref(name)),
    ...(commandBodyOptional(fields) ? { required: false } : { required: true }),
  };
}

function aggregateOperations(
  ctx: EnrichedBoundedContextIR,
  reqName: ReturnType<typeof requestComponentNamer>,
  doc: Document,
): void {
  for (const op of mountedOperations(ctx)) {
    const agg = ctx.aggregates.find((a) => a.name === op.aggregate);
    if (!agg) continue;
    if (op.polymorphicBase) {
      polymorphicRead(op, agg, ctx, doc);
      continue;
    }
    doc.used.entities.add(agg.name);
    const operation: Schema = {
      tags: [derivedRouteTag(agg)],
      operationId: operationId(op, agg, ctx),
    };
    const params = op.kind === "find" ? findParameters(op, agg, doc) : pathParameters(op);
    if (params.length > 0) operation.parameters = params;
    const bodyName =
      op.kind === "create"
        ? reqName({ kind: "create", aggregate: agg.name })
        : op.kind === "operation" && op.operation
          ? reqName({ kind: "operation", aggregate: agg.name, operation: op.operation.name })
          : undefined;
    if (bodyName) {
      const body = requestBody(op, ctx, agg, bodyName, doc);
      if (body) operation.requestBody = body;
    }
    const responses: Record<string, Schema> = successResponse(op, doc);
    for (const s of [...op.errorStatuses].sort((a, b) => a - b)) responses[s] ??= problem(s);
    operation.responses = responses;
    addOperation(doc, op.path, op.method, operation);
  }
}

/** A routed polymorphic base read: every concrete's row, tagged with its `type`. */
function polymorphicRead(
  op: ApiOperationIR,
  base: AggregateIR,
  ctx: EnrichedBoundedContextIR,
  doc: Document,
): void {
  const read = routedPolymorphicRead(base, ctx);
  if (!read) return;
  const name = SCHEMA_NAMES.response(base.name);
  publish(doc, name, {
    oneOf: read.variants.map((v) => {
      doc.used.entities.add(v.aggregate);
      return {
        allOf: [
          ref(`${v.aggregate}Response`),
          {
            type: "object",
            properties: { type: { type: "string", enum: [v.tag] } },
            required: ["type"],
          },
        ],
      };
    }),
  });
  const operation: Schema = { tags: [aggregateTag(op)], operationId: operationId(op, base, ctx) };
  const responses: Record<string, Schema> = {};
  if (op.kind === "find") {
    // The base read pages over every concrete's rows in one global order, so
    // it takes the paging controls and no sort.
    operation.parameters = pagingParameters({ type: "string" }, doc.used.live).filter(
      (p) => p.name === "page" || p.name === "pageSize",
    );
    const paged = {
      arg: { kind: "entity", name: base.name, declKind: "aggregate" } as TypeIR,
      name: SCHEMA_NAMES.paged(base.name),
    };
    publish(doc, paged.name, {
      type: "object",
      properties: {
        items: { type: "array", items: ref(name) },
        page: { type: "integer" },
        pageSize: { type: "integer" },
        total: { type: "integer" },
        totalPages: { type: "integer" },
      },
      required: ["items", "page", "pageSize", "total", "totalPages"],
    });
    responses[200] = { description: "OK", content: json(ref(paged.name)) };
  } else {
    operation.parameters = pathParameters(op);
    responses[200] = { description: "OK", content: json(ref(name)) };
  }
  for (const st of [...op.errorStatuses].sort((a, b) => a - b)) responses[st] = problem(st);
  operation.responses = responses;
  addOperation(doc, op.path, op.method, operation);
}

function aggregateTag(op: ApiOperationIR): string {
  return op.path.split("/")[2] ?? op.aggregate;
}

function operationId(op: ApiOperationIR, agg: AggregateIR, ctx: EnrichedBoundedContextIR): string {
  switch (op.kind) {
    case "create":
      return camelId(opCreate(op.aggregate));
    case "getById":
      return camelId(opGetById(op.aggregate));
    case "destroy":
      return camelId(opDestroy(op.aggregate));
    case "find":
      return camelId(opFind(op.aggregate, op.find?.name ?? "all"));
    case "operation":
      return camelId(operationIdOf(ctx.payloads, agg, op.operation?.name ?? ""));
    case "gateProbe":
      return op.id;
  }
}

/** The success response of a body: its declared return type, or a bodiless 204. */
function returnResponse(t: TypeIR | undefined, doc: Document): Record<string, Schema> {
  if (!t) return { 204: { description: "No Content" } };
  const paged = pagedReturn(t);
  if (paged) {
    pagedSchema(paged, doc);
    return { 200: { description: "OK", content: json(ref(paged.name)) } };
  }
  if (t.kind === "union") return unionResponses(t, doc);
  return { 200: { description: "OK", content: json(schemaFor(t, "response", doc.used)) } };
}

/** The explicit routes of every api `d` serves that reach a hosted context. */
function explicitRoutes(
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly EnrichedBoundedContextIR[],
  reqName: ReturnType<typeof requestComponentNamer>,
  doc: Document,
): void {
  for (const api of apisServedBy(d, sys.apis)) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      const { context: ctx, routed } = resolved;
      const h = routed.handler;
      const paged = routedPagedRun(h);
      const slots = routedParamBindings(route, h, ctx).flatMap((b) => b.slots);
      // A defaulted field may be left out where the server fills it (a frozen
      // backend requires it).
      const mustSend = (s: (typeof slots)[number]): boolean =>
        s.type.kind !== "optional" && !(doc.used.live && s.default);
      // A parameter is named by its wire name; the raw body and a form's
      // fields and parts are the request body.
      const parameters: Schema[] = slots
        .filter((s) => s.source === "path" || s.source === "query" || s.source === "header")
        .map((s) => ({
          name: s.wire,
          in: s.source,
          required: s.source === "path" || mustSend(s),
          schema: schemaFor(s.type, "query", doc.used),
        }));
      if (paged) {
        // A read that pages in its own order takes `page` / `pageSize` only.
        const ownOrder = pagesInReadOrder(h);
        const sortColumns = pagedRunSortColumns(h, ctx);
        parameters.push(
          ...pagingParameters(
            {
              type: "string",
              ...(sortColumns ? { enum: [...sortColumns] } : {}),
              default: pagedRunSortDefault(h, ctx),
            },
            doc.used.live,
          ).filter((p) => !ownOrder || (p.name !== "sort" && p.name !== "dir")),
        );
      }
      const controls = new Set(writtenPageControls(h, ctx).map((c) => PAGING_WIRE[c.name]));
      parameters.push(
        ...pagingParameters({ type: "string", default: "" }, doc.used.live).filter((p) =>
          controls.has(p.name as string),
        ),
      );
      const operation: Schema = { tags: [api.name], operationId: camelId(opHandler(h.name)) };
      if (parameters.length > 0) operation.parameters = parameters;
      const body = paged ? [] : slots.filter((s) => s.source === "body");
      const request = paged ? undefined : routedRequestSlot(ctx, route, h);
      if (request && body.length > 0) {
        // The route carries the derived request: it names that component, so a
        // field added to the request is one change to one schema.
        const { slot } = request;
        const name = reqName(
          slot.kind === "create"
            ? { kind: "create", aggregate: slot.aggregate.name }
            : {
                kind: "operation",
                aggregate: slot.aggregate.name,
                operation: slot.operation!.name,
              },
        );
        if (!doc.schemas.has(name)) {
          const required =
            slot.kind === "create"
              ? new Set(createRequestRequiredNames(ctx.payloads, slot.aggregate))
              : request.patched
                ? new Set<string>()
                : new Set(body.filter(mustSend).map((b) => b.name));
          publish(
            doc,
            name,
            objectSchema(body, (n) => required.has(n), "request", doc.used),
          );
        }
        operation.requestBody = {
          required: !commandBodyOptional(body),
          content: json(ref(name)),
        };
      } else if (body.length > 0) {
        // A field the handler passes on to a `patch(…)` update may be left out.
        const patched = handlerPatchedTypes(ctx, h);
        operation.requestBody = {
          required: true,
          content: json(
            objectSchema(
              body.map((b) => ({ ...b, type: patched.get(b.name) ?? b.type })),
              (n) => !patched.has(n) && body.some((b) => b.name === n && mustSend(b)),
              "request",
              doc.used,
            ),
          ),
        };
      }
      const formBody = routeFormBody(route);
      if (formBody) {
        // A form's fields are text; a `bytes` part is a file.
        const parts = slots.filter((s) => s.source === "form" || s.source === "part");
        const properties: Record<string, Schema> = {};
        for (const s of parts)
          properties[s.wire] =
            s.source === "part" && bytesType(s.type.kind === "optional" ? s.type.inner : s.type)
              ? { type: "string", format: "binary" }
              : schemaFor(s.type, "query", doc.used);
        const required = parts.filter(mustSend).map((s) => s.wire);
        operation.requestBody = {
          required: true,
          content: {
            [formBody === "multipart"
              ? "multipart/form-data"
              : "application/x-www-form-urlencoded"]: {
              schema: {
                type: "object",
                properties,
                ...(required.length > 0 ? { required } : {}),
              },
            },
          },
        };
      }
      if (slots.some((s) => s.source === "raw-body")) {
        operation.requestBody = {
          required: true,
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        };
      }
      // A miss of a single-row `T?` answers the declared 404, so its 200 is the row.
      const responses = returnResponse(
        routedAbsenceAnswers404(h, ctx) ? peelNullable(h.returnType as TypeIR) : h.returnType,
        doc,
      );
      // A result of type `X id` is sent as `{"id": …}` at the status the api
      // declares for the route (`routeSuccess`), as the served route answers it.
      const success = routeSuccess(api, route, h);
      if (success.body === "id-object" && success.idOf) {
        const name = SCHEMA_NAMES.createResponse(success.idOf);
        publish(doc, name, {
          type: "object",
          properties: { id: answeredId(doc.used) },
          required: ["id"],
        });
        delete responses[200];
        responses[success.status] = {
          description: success.status === 201 ? "Created" : "OK",
          content: json(ref(name)),
        };
      }
      // A declared 201 moves the success answer there.  A paged read has one
      // status, and a frozen backend answers a union at 200.
      if (
        success.status === 201 &&
        success.body !== "id-object" &&
        !paged &&
        (h.returnType?.kind !== "union" || doc.used.live)
      ) {
        const { content } = (responses[200] ?? {}) as Schema;
        delete responses[200];
        delete responses[204];
        responses[201] = { description: "Created", ...(content ? { content } : {}) };
      }
      const reply = routeReplyPlan(route, h, ctx);
      if (reply) {
        // The reply block lays the result record on the response: its raw
        // body or the JSON of the fields it leaves, and its headers.
        delete responses[200];
        const headers: Record<string, Schema> = {};
        for (const hd of reply.headers)
          headers[hd.header] = { schema: schemaFor(hd.type, "query", doc.used) };
        if (reply.attachment) headers["Content-Disposition"] = { schema: { type: "string" } };
        const optional = (n: string): boolean => {
          const f = reply.record.fields.find((x) => x.name === n);
          return !f || !!f.optional || f.type.kind === "optional";
        };
        const content: Record<string, Schema> | undefined = reply.rawBody
          ? {
              [reply.rawBody.mediaType]: {
                schema: reply.rawBody.bytes
                  ? { type: "string", format: "binary" }
                  : { type: "string" },
              },
            }
          : reply.jsonFields.length > 0
            ? json(objectSchema(reply.jsonFields, (n) => !optional(n), "response", doc.used))
            : undefined;
        responses[success.status] = {
          description: successPhrase(success.status),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(content ? { content } : {}),
        };
      }
      for (const st of routedErrorStatuses(route, h, ctx)) responses[st] ??= problem(st);
      operation.responses = responses;
      addOperation(doc, `${API_BASE_PATH}${route.path}`, route.method.toLowerCase(), operation);
    }
  }
}

/** Each hosted workflow's command route and instance reads. */
function workflowRoutes(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
  reqName: ReturnType<typeof requestComponentNamer>,
  doc: Document,
): void {
  const base = `${API_BASE_PATH}/workflows`;
  for (const { wf, beside } of ctx.workflows.flatMap(commandStarts)) {
    const runPath = `${API_BASE_PATH}${workflowRunPath(wf)}`;
    if (servesDerivedRoute(ctx, "post", runPath)) {
      const name = reqName({ kind: "workflow", workflow: wf.name, create: beside });
      const request = workflowRequestParams(wf, ctx);
      publish(
        doc,
        name,
        objectSchema(
          request,
          (n) => request.some((p) => p.name === n && p.type.kind !== "optional"),
          "request",
          doc.used,
        ),
      );
      const result = commandCreateResult(wf);
      let responses: Record<string, Schema>;
      if (!result) responses = { 204: { description: "No Content" } };
      else if (result.type.kind === "union" && commandCreateEntryResult(wf))
        responses = unionResponses(result.type, doc);
      else if (commandCreateReturnsSelf(wf)) {
        instanceSchemas(wf, doc);
        responses = {
          200: { description: "OK", content: json(ref(SCHEMA_NAMES.instanceResponse(wf.name))) },
        };
      } else
        responses = {
          200: { description: "OK", content: json(schemaFor(result.type, "response", doc.used)) },
        };
      for (const st of workflowRouteErrorStatuses(wf, ctx, contexts)) responses[st] ??= problem(st);
      addOperation(doc, runPath, "post", {
        tags: ["workflows"],
        operationId: camelId(workflowStartOperation(wf)),
        requestBody: {
          content: json(ref(name)),
          required: !commandBodyOptional(request),
        },
        responses,
      });
    }
  }
  for (const wf of ctx.workflows) {
    const wfPath = `${base}/${snake(wf.name)}`;
    if (wf.instanceWireShape) {
      instanceSchemas(wf, doc);
      const statuses = workflowInstanceRouteStatuses(wf, ctx);
      const list: Record<string, Schema> = {
        200: { description: "OK", content: json(ref(SCHEMA_NAMES.instanceListResponse(wf.name))) },
      };
      for (const st of statuses.list) list[st] = problem(st);
      if (servesDerivedRoute(ctx, "get", `${wfPath}/instances`))
        addOperation(doc, `${wfPath}/instances`, "get", {
          tags: ["workflows"],
          operationId: camelId(opWorkflowInstances(wf.name)),
          responses: list,
        });
      const one: Record<string, Schema> = {
        200: { description: "OK", content: json(ref(SCHEMA_NAMES.instanceResponse(wf.name))) },
      };
      for (const st of statuses.byId) one[st] = problem(st);
      if (servesDerivedRoute(ctx, "get", `${wfPath}/instances/{id}`))
        addOperation(doc, `${wfPath}/instances/{id}`, "get", {
          tags: ["workflows"],
          operationId: camelId(opWorkflowInstanceById(wf.name)),
          parameters: [{ name: "id", in: "path", required: true, schema: UUID }],
          responses: one,
        });
    }
  }
}

/** Each hosted projection's reads: a folded projection's list and by-key
 *  reads, a query-time projection's one read. */
function projectionRoutes(ctx: EnrichedBoundedContextIR, doc: Document): void {
  const base = `${API_BASE_PATH}/projections`;
  for (const p of ctx.projections ?? []) {
    const T = upperFirst(p.name);
    if (isMaterializedProjection(p)) {
      const row = rowSchema(p.wireShape ?? [], doc);
      publish(doc, SCHEMA_NAMES.response(T), row);
      publish(doc, SCHEMA_NAMES.listResponse(p.name), {
        type: "array",
        items: ref(`${T}Response`),
      });
      const statuses = projectionRouteStatuses(p, ctx);
      const list: Record<string, Schema> = {
        200: { description: "OK", content: json(ref(SCHEMA_NAMES.listResponse(p.name))) },
      };
      for (const st of statuses.list) list[st] = problem(st);
      if (servesDerivedRoute(ctx, "get", `${base}/${snake(p.name)}`))
        addOperation(doc, `${base}/${snake(p.name)}`, "get", {
          tags: ["projections"],
          operationId: camelId(opProjectionList(T)),
          responses: list,
        });
      const one: Record<string, Schema> = {
        200: { description: "OK", content: json(ref(`${T}Response`)) },
      };
      for (const st of statuses.byKey) one[st] = problem(st);
      if (servesDerivedRoute(ctx, "get", `${base}/${snake(p.name)}/{key}`))
        addOperation(doc, `${base}/${snake(p.name)}/{key}`, "get", {
          tags: ["projections"],
          operationId: camelId(opProjectionGet(T)),
          parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
          responses: one,
        });
    } else if (isQueryTimeProjection(p) && p.query?.source) {
      const row = queryRowSchema(p, doc);
      // A whole-table aggregation answers its one row; any other read a list of rows.
      // The schemas stand even where an explicit route owns the slot: the
      // handler behind it answers the same rows.
      if (wholeTableAggregates(p)) publish(doc, SCHEMA_NAMES.response(T), row);
      else {
        publish(doc, SCHEMA_NAMES.row(p.name), row);
        publish(doc, SCHEMA_NAMES.response(T), { type: "array", items: ref(`${T}Row`) });
      }
      const path = `${base}/${snake(p.name)}`;
      if (!servesDerivedRoute(ctx, "get", path)) continue;
      const params = projectionQueryParams(p, ctx).map((q) => ({
        name: q.name,
        in: "query",
        required: q.type.kind !== "optional",
        schema: schemaFor(q.type, "query", doc.used),
      }));
      addOperation(doc, `${base}/${snake(p.name)}`, "get", {
        tags: ["projections", routeSegmentFor(p.query.source)],
        operationId: camelId(opProjection(T)),
        ...(params.length > 0 ? { parameters: params } : {}),
        responses: {
          200: { description: "OK", content: json(ref(`${T}Response`)) },
          // A frozen backend's reference declares the success row alone.
          ...(doc.used.live
            ? Object.fromEntries(queryProjectionRouteStatuses(p, ctx).map((s) => [s, problem(s)]))
            : {}),
        },
      });
    }
  }
}

/** A read row: the correlation key as a string, every other column absent-able. */
function rowSchema(fields: readonly WireField[], doc: Document): Schema {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const f of fields) {
    const s =
      f.source === "id" ? rowKey(f.type, doc.used) : schemaFor(f.type, "response", doc.used);
    const optional = f.optional || f.type.kind === "optional";
    const masked = doc.used.live && wireMaskable(f);
    properties[f.name] = masked && !optional ? nullableAnswer(s, true) : s;
    // A stored row holds a value in each required field.  A frozen backend's
    // reference requires the key alone.
    if (f.source === "id" || (doc.used.live && !optional && !masked)) required.push(f.name);
  }
  return { type: "object", properties, required };
}

/** Each hosted aggregate's history read, where its repository keeps one. */
function historyRoutes(ctx: EnrichedBoundedContextIR, doc: Document): void {
  for (const agg of ctx.aggregates) {
    if (agg.isAbstract) continue;
    const find = ctx.repositories.find((r) => r.aggregateName === agg.name)?.historyFind;
    const path = `${API_BASE_PATH}/${aggregateSegment(agg.name)}/{id}/history`;
    if (!find || !servesDerivedRoute(ctx, "get", path)) continue;
    auditSchemas(doc);
    const responses: Record<string, Schema> = {
      200: { description: "OK", content: json({ type: "array", items: ref("AuditEntry") }) },
    };
    for (const st of historyRouteStatuses(find, ctx)) responses[st] = problem(st);
    addOperation(doc, path, "get", {
      tags: [routeSegmentFor(agg.name)],
      operationId: camelId(opFind(agg.name, "history")),
      parameters: [{ name: "id", in: "path", required: true, schema: UUID }],
      responses,
    });
  }
}

/** The audit trail entry a history read answers with, and its field change. */
function auditSchemas(doc: Document): void {
  publish(doc, "AuditFieldChange", {
    type: "object",
    properties: { field: { type: "string" }, before: {}, after: {} },
    required: ["field"],
  });
  publish(doc, "AuditEntry", {
    type: "object",
    properties: {
      auditId: { type: "string" },
      at: { type: "string" },
      action: { type: "string" },
      operationId: { type: "string" },
      actor: {},
      correlationId: { type: ["string", "null"] },
      changes: { type: "array", items: ref("AuditFieldChange") },
    },
    required: ["auditId", "at", "action", "operationId", "correlationId", "changes"],
  });
}

/** A query-time projection's row: every declared column, each present, and a
 *  column read through a join, or one a mask hides, nullable
 *  (`nullableSelectFields`).  An enum column
 *  is its value set, since a row is computed, not stored. */
function queryRowSchema(p: ProjectionIR, doc: Document): Schema {
  const joined = nullableSelectFields(p);
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const f of p.wireShape ?? []) {
    const inner = peelNullable(f.type);
    const e =
      inner.kind === "enum" ? doc.used.ctx.enums.find((x) => x.name === inner.name) : undefined;
    const s: Schema =
      f.source === "id"
        ? rowKey(f.type, doc.used)
        : e
          ? { type: "string", enum: [...e.values] }
          : schemaFor(f.type, "response", doc.used);
    const absent = joined.has(f.name);
    const optional = f.optional || f.type.kind === "optional";
    properties[f.name] =
      absent || (doc.used.live && optional) ? nullableAnswer(s, doc.used.live) : s;
    if (!absent && (f.source === "id" || !optional)) required.push(f.name);
  }
  return { type: "object", properties, required };
}

/** A workflow instance's wire object and its list. */
function instanceSchemas(wf: WorkflowIR, doc: Document): void {
  const rows = wf.instanceWireShape ?? [];
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const f of rows) {
    properties[f.name] =
      f.source === "id" ? rowKey(f.type, doc.used) : schemaFor(f.type, "response", doc.used);
    if (f.source === "id" || (!f.optional && f.type.kind !== "optional")) required.push(f.name);
  }
  publish(doc, SCHEMA_NAMES.instanceResponse(wf.name), { type: "object", properties, required });
  publish(doc, SCHEMA_NAMES.instanceListResponse(wf.name), {
    type: "array",
    items: ref(SCHEMA_NAMES.instanceResponse(wf.name)),
  });
}

/** `<Ent>Response` for every entity the document references, parts included. */
function entityResponses(ctx: EnrichedBoundedContextIR, doc: Document): void {
  const done = new Set<string>();
  const queue = [...doc.used.entities];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (done.has(name)) continue;
    done.add(name);
    const ent: AggregateIR | EntityPartIR | undefined =
      ctx.aggregates.find((a) => a.name === name) ??
      ctx.aggregates.flatMap((a) => a.parts ?? []).find((p) => p.name === name);
    if (!ent || ("isAbstract" in ent && ent.isAbstract)) continue;
    const before = new Set(doc.used.entities);
    const rows = responseWireFor(ctx.payloads, ent);
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    for (const r of rows) {
      const masked = wireMaskable(r);
      const s = schemaFor(r.type, "response", doc.used);
      // An optional contained part is a row the record marks optional rather
      // than an optional type: the server answers `null` for an unset one.
      const unset = r.optional && doc.used.live && typeof s.$ref === "string";
      properties[r.name] = unset || masked ? nullableAnswer(s, doc.used.live) : s;
      if (!r.optional && !masked && r.type.kind !== "optional") required.push(r.name);
    }
    publish(doc, SCHEMA_NAMES.response(name), { type: "object", properties, required });
    for (const e of doc.used.entities) if (!before.has(e)) queue.push(e);
  }
}

/** Every declared record the document references, under its own name. */
function payloadSchemas(ctx: EnrichedBoundedContextIR, doc: Document): void {
  const payloads = new Set<string>();
  const pending = [...doc.used.payloads];
  while (pending.length > 0) {
    const name = pending.shift() as string;
    if (payloads.has(name)) continue;
    payloads.add(name);
    const p = ctx.payloads.find((x) => x.name === name);
    if (!p) continue;
    const before = new Set(doc.used.payloads);
    if (p.variants && p.variants.length > 0) {
      publish(doc, SCHEMA_NAMES.response(name), namedUnionSchema(name, p.variants, ctx, doc.used));
      for (const x of doc.used.payloads) if (!before.has(x)) pending.push(x);
      continue;
    }
    publish(
      doc,
      SCHEMA_NAMES.response(name),
      objectSchema(
        p.fields,
        (n) => p.fields.some((f) => f.name === n && !f.optional && f.type.kind !== "optional"),
        "response",
        doc.used,
      ),
    );
    for (const x of doc.used.payloads) if (!before.has(x)) pending.push(x);
  }
}

/** A named union payload (`payload U = A | B`) on its tagged wire.  An
 *  event-sourced aggregate's stream union (`<Aggregate>Event`) also carries the
 *  log row's members on every arm (`EVENT_STREAM_META_FIELDS`). */
function namedUnionSchema(
  name: string,
  variants: readonly TypeIR[],
  ctx: EnrichedBoundedContextIR,
  used: Used,
): Schema {
  const union = unionSchema(unionMembers([...variants], ctx), used);
  if (eventStreamUnionAggregate(ctx, name) === undefined) return union;
  for (const arm of union.oneOf as { properties: Record<string, Schema>; required: string[] }[]) {
    for (const m of EVENT_STREAM_META_FIELDS) {
      arm.properties[m.name] = schemaFor({ kind: "primitive", name: m.type }, "response", used);
      arm.required.push(m.name);
    }
  }
  return union;
}

function namedTypes(ctx: EnrichedBoundedContextIR, doc: Document): void {
  const vos = new Set<string>();
  const queue = [...doc.used.valueObjects];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (vos.has(name)) continue;
    vos.add(name);
    const vo = ctx.valueObjects.find((v) => v.name === name);
    if (!vo) continue;
    const before = new Set(doc.used.valueObjects);
    // One component serves requests and responses: a `secret` field is
    // `writeOnly`, an `internal` one is in neither.
    const fields = vo.fields.filter((f) => f.access !== "internal");
    const schema = objectSchema(
      fields,
      (n) => fields.some((f) => f.name === n && f.type.kind !== "optional"),
      "request",
      doc.used,
    );
    const properties = schema.properties as Record<string, Schema>;
    for (const f of fields) {
      if (f.access !== "secret") continue;
      const p = properties[f.name]!;
      properties[f.name] =
        typeof p.$ref === "string" ? { allOf: [p], writeOnly: true } : { ...p, writeOnly: true };
    }
    doc.schemas.set(name, schema);
    for (const v of doc.used.valueObjects) if (!before.has(v)) queue.push(v);
  }
  for (const name of doc.used.enums) {
    const e = ctx.enums.find((x) => x.name === name);
    if (e) doc.schemas.set(name, { type: "string", enum: [...e.values] });
  }
}

/** The security declarations of a deployable that requires sign-in. */
function withSecurity(
  doc: Document,
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly BoundedContextIR[],
): Schema {
  const components: Schema = {};
  if (!requiresSignIn(d, sys)) return components;
  // A route answered without sign-in (`anonymousRoutes`) carries no security.
  const anonymous = new Set(anonymousRoutes(entrySurface({ deployable: d, contexts, sys })));
  const source = tenantSourceOf(sys, d);
  const named = source && source.kind !== "claim" ? source : undefined;
  // A header or path source is the switch: `x-tenant-context` stays only where the
  // source is a claim.
  const tenantContext = named ? named.kind === "header" : tenantContextDeclared(sys);
  // A switch out of the home tenant must say why (`x-access-reason`), else 400.
  const accessReason =
    tenantContext && accessRecord(sys) !== undefined && switchLeavesHomeTenant(sys);
  const requirement = [{ bearerAuth: [] }, { sessionCookie: [] }];
  // A link-only route also reads the tenant from the query, on the backends that do.
  const linkPaths = new Set(
    tenantContext && factsFor(d.platform)?.frozen === false
      ? linkOnlyRoutes(sys.apis, contexts, sys.subdomains).map((r) => r.path)
      : [],
  );
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (anonymous.has(`${method.toUpperCase()} ${path}`)) continue;
      op.security = requirement;
      const responses = op.responses as Record<string, Schema>;
      op.responses = {
        ...(tenantContext ? { 403: problem(403) } : {}),
        ...(accessReason ? { 400: problem(400) } : {}),
        ...responses,
        401: problem(401),
      };
      if (tenantContext) {
        op.parameters = [
          ...((op.parameters as Schema[]) ?? []),
          { $ref: "#/components/parameters/TenantContext" },
          ...(accessReason ? [{ $ref: "#/components/parameters/AccessReason" }] : []),
          ...(method === "get" && linkPaths.has(path)
            ? [
                {
                  name: LINK_TENANT_PARAM,
                  in: "query",
                  required: false,
                  schema: { type: "string", format: "uuid" },
                },
              ]
            : []),
        ];
      }
    }
  }
  components.securitySchemes = {
    bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
  };
  if (tenantContext) {
    components.parameters = {
      TenantContext: {
        name: named?.kind === "header" ? named.name.toLowerCase() : CURRENT_TENANT_HEADER,
        in: "header",
        required: false,
        schema: { type: "string", format: "uuid" },
      },
      ...(accessReason
        ? {
            AccessReason: {
              name: ACCESS_REASON_HEADER,
              in: "header",
              required: false,
              description:
                "Required (1 to 200 characters) when x-tenant-context names a tenant the caller holds no membership in; omitted it is answered 400.",
              schema: { type: "string", minLength: 1, maxLength: ACCESS_REASON_MAX_LENGTH },
            },
          }
        : {}),
    };
  }
  return components;
}

/** Each operation's `x-rules` (`openapi-rules.ts`), where it has any. */
function withRules(
  doc: Document,
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly EnrichedBoundedContextIR[],
): void {
  const rules = operationRules(sys, d, contexts);
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      const r = rules.get(`${method} ${path}`);
      if (r && Object.keys(r).length > 0) op["x-rules"] = r;
    }
  }
}

/** The reference OpenAPI document of backend deployable `d`, as JSON text. */
function renderOpenApi(
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly EnrichedBoundedContextIR[],
): string {
  // A value object or enum published by a context hosted elsewhere is on this
  // deployable's wire too, so the document declares it beside the hosted ones.
  const hosted = mergeContexts([...contexts]);
  const merged = withForeignValueTypes(
    hosted,
    foreignValueTypes(foreignValueTypeSeeds([], contexts), sys, hosted),
  );
  const doc: Document = {
    paths: {},
    schemas: new Map([["ProblemDetails", PROBLEM_DETAILS]]),
    generated: new Set(contractComponents(merged).map((c) => c.name)),
    used: {
      ctx: merged,
      enums: new Set(),
      valueObjects: new Set(),
      entities: new Set(),
      payloads: new Set(),
      audit: false,
      live: factsFor(d.platform)?.frozen !== true,
      uuidGuids: factsFor(d.platform)?.frozen === false,
    },
  };
  const reqName = requestComponentNamer(merged);
  for (const ctx of contexts) aggregateOperations(ctx, reqName, doc);
  explicitRoutes(sys, d, contexts, reqName, doc);
  for (const ctx of contexts) workflowRoutes(ctx, contexts, reqName, doc);
  for (const ctx of contexts) projectionRoutes(ctx, doc);
  for (const ctx of contexts) historyRoutes(ctx, doc);
  payloadSchemas(merged, doc);
  if (doc.used.audit) auditSchemas(doc);
  entityResponses(merged, doc);
  namedTypes(merged, doc);
  const extra = withSecurity(doc, sys, d, contexts);
  withRules(doc, sys, d, contexts);
  const schemas = Object.fromEntries(
    [...doc.schemas.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
  const paths = Object.fromEntries(
    Object.entries(doc.paths).sort(([a], [b]) => a.localeCompare(b)),
  );
  const source = tenantSourceOf(sys, d);
  // The tenant-less contexts this deployable hosts: data every tenant shares.
  const hostedNames = new Set(contexts.map((c) => c.name));
  const shared = sharedContexts(sys).filter((n) => hostedNames.has(n));
  const out = {
    openapi: "3.1.0",
    info: { title: `${sys.name} ${d.name}`, version: "1.0.0" },
    // How a request names its tenant, where it is not the token claim: `ddd conform`
    // and `in { tenant }` read it.
    ...(source && source.kind !== "claim" ? { "x-tenant-source": source } : {}),
    ...(shared.length > 0 ? { "x-shared-contexts": shared } : {}),
    paths,
    components: { schemas, ...extra },
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** The reference document of every backend deployable of `sys` that hosts
 *  contexts, keyed by its service slug.  A frontend inherits its backend's
 *  modules but serves no api, so only a deployable that needs a database
 *  gets one.  Each reads the deployable's contexts as declared, so the
 *  document does not depend on the platform that serves it. */
export function renderSystemOpenApi(sys: EnrichedDeclaredSystemIR): Map<string, string> {
  return inLanguageOf(sys, () => renderSystemOpenApiIn(sys));
}

function renderSystemOpenApiIn(sys: EnrichedDeclaredSystemIR): Map<string, string> {
  const bySlug = new Map<string, string>();
  for (const d of sys.deployables) {
    if (d.gathers !== undefined || !descriptorFor(d.platform).needsDb) continue;
    const want = new Set(d.contextNames);
    const view = deployableView(sys, d);
    const hosted = view.subdomains
      .flatMap((m) => m.contexts)
      .filter((c) => want.has(c.name))
      .map((c) => contextForEmission(c, d, view.apis));
    if (hosted.length === 0) continue;
    // Only the derived surface a served api mounts is on the wire.
    const dSys = systemForEmission(view, d);
    bySlug.set(serviceSlug(d.name), renderOpenApi(dSys, d, mountedSurfaceView(d, dSys, hosted)));
  }
  return bySlug;
}
