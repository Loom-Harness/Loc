// ---------------------------------------------------------------------------
// The mock's routers beyond the aggregates: explicit api routes to command /
// query handlers, workflow start and instance routes, projection reads, and
// the auth session routes a frontend signs in through.
//
// Paths, methods, operationIds, request schemas and declared statuses follow
// the node backend's builders.  A handler's answer is a stored row where the
// route reads one aggregate, else a generated value valid for the declared
// response; a command changes nothing.
// ---------------------------------------------------------------------------

import { tsDeclSlot } from "../../generator/_imports/ts.js";
import { requestComponentNamer } from "../../generator/_openapi/request-component-names.js";
import {
  camelId,
  opHandler,
  opProjection,
  opProjectionGet,
  opProjectionList,
  opWorkflowInstanceById,
  opWorkflowInstances,
  SCHEMA_NAMES,
} from "../../generator/_symbols/plan.js";
import { workflowStartOperation } from "../../ir/plan/command-bus.js";
import { projectionQueryParams } from "../../ir/plan/projection-params.js";
import { routedRequestSlot } from "../../ir/plan/request-slot.js";
import { routeConcurrency } from "../../ir/plan/route-concurrency.js";
import { resolveRoute } from "../../ir/plan/route-handler.js";
import { inMatchOrder } from "../../ir/plan/route-order.js";
import { routeSuccess } from "../../ir/plan/route-success.js";
import { workflowRequestParams } from "../../ir/plan/workflow-request.js";
import { commandCreateReturnsSelf } from "../../ir/plan/workflow-result.js";
import { workflowRouteErrorStatuses } from "../../ir/plan/workflow-route-status.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../ir/stdlib/generics.js";
import {
  type ApiIR,
  type CommandHandlerIR,
  type EnrichedBoundedContextIR,
  type ExprIR,
  isMaterializedProjection,
  isQueryTimeProjection,
  type QueryHandlerIR,
  type RouteIR,
  type SystemIR,
  type TypeIR,
} from "../../ir/types/loom-ir.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../../ir/types/wire-types.js";
import { normalizeHandlerReturn, requestRecordFor } from "../../ir/util/handler-contracts.js";
import { isMergePatchUpdate } from "../../ir/util/merge-patch.js";
import {
  pagedRowRead,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunSortColumns,
  pagedRunSortDefault,
  pagedRunStmt,
  requirePagedRunStmt,
  returnedListRead,
} from "../../ir/util/paged-run.js";
import { projectionReadShape } from "../../ir/util/projection-read.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import {
  claimsDerivedCreate,
  type RoutedParamSource,
  routedParamBindings,
  routedParamSource,
  routedWireName,
  routeFormBody,
} from "../../ir/util/routed-handler.js";
import { reasonPhrase, wireStatus } from "../../ir/util/wire-policy.js";
import {
  commandCreateResult,
  commandStarts,
  workflowRunPath,
} from "../../ir/util/workflow-command-route.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import {
  RETURN_TO_PARAM,
  RETURN_TO_PATH_PATTERN,
  RETURN_TO_URL_PATTERN,
} from "../../util/return-to.js";
import {
  pathParamZod,
  routedProblemResponseLines,
} from "../hono/shared/explicit-handlers-builder.js";
import {
  emitWireSchema,
  SORT_DIR_ZOD,
  zodFor,
  zodForResponse,
} from "../hono/shared/routes-builder.js";
import { PROVENANCE_LINEAGE_DECL, voSchemaFields } from "../hono/shared/wire-schema-decls.js";
import {
  emitInstanceResponseSchemas,
  zodForWorkflowParam,
} from "../hono/shared/workflow-builder.js";
import { ifMatchLines, singleFieldRules } from "./aggregate-routes.js";
import { specForType } from "./shape.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** A router file and the factory it exports. */
export interface MockRouterFile {
  path: string;
  content: string;
  fn: string;
}

/** The schema declarations a router body names but does not declare: the
 *  `<Vo>Schema` / `<Enum>Schema` value schemas and the `<Entity>Response`
 *  rows, each emitted (or imported, for an aggregate's or part's response,
 *  from its router) before anything that reads it. */
function scopeFor(
  body: string,
  ctx: EnrichedBoundedContextIR,
  imported: ReadonlyMap<string, string>,
): { decls: string[]; imports: Map<string, Set<string>> } {
  const decls: string[] = [];
  const imports = new Map<string, Set<string>>();
  // A name the file imports by name is not declared again, whatever record
  // shares its stem.
  const done = new Set<string>(imported.keys());
  const vos = valueObjectPool(ctx);
  const enums = enumPool(ctx);
  const ownerOf = (name: string): string | undefined =>
    ctx.aggregates.find((a) => a.name === name || a.parts.some((p) => p.name === name))?.name;
  const refsIn = (text: string): string[] => [
    ...new Set([...text.matchAll(/\b([A-Z][A-Za-z0-9_]*)(Schema|Response)\b/g)].map((m) => m[0])),
  ];
  const need = (ref: string): void => {
    if (done.has(ref)) return;
    done.add(ref);
    const isSchema = ref.endsWith("Schema");
    const name = ref.slice(0, isSchema ? -"Schema".length : -"Response".length);
    let decl: string[] = [];
    if (isSchema) {
      const e = enums.find((x) => x.name === name);
      const vo = vos.find((x) => x.name === name);
      if (e) {
        decl = [
          `const ${ref} = z.enum([${e.values.map((v) => JSON.stringify(v)).join(", ")}]).openapi("${name}");`,
        ];
      } else if (vo) {
        const members = voSchemaFields(vo, (zod) => `${zod}.openapi({ writeOnly: true })`);
        const names = new Set(members.map((f) => f.name));
        decl = emitWireSchema(
          `const ${ref}`,
          name,
          members,
          singleFieldRules(vo.invariants, names),
          names,
        );
      }
    } else {
      const owner = ownerOf(name);
      if (owner) {
        const module = `./${lowerFirst(owner)}.routes`;
        imports.set(module, new Set([...(imports.get(module) ?? []), ref]));
        return;
      }
      const record = ctx.payloads.find((p) => p.name === name && !p.variants);
      if (record) {
        decl = [
          `const ${ref} = z.object({`,
          ...record.fields.map((f) => `  ${f.name}: ${zodForResponse(f.type, f.optional)},`),
          `}).openapi("${ref}");`,
        ];
      }
    }
    for (const r of refsIn(decl.join("\n"))) if (r !== ref) need(r);
    decls.push(...decl);
  };
  for (const r of refsIn(body)) need(r);
  return { decls, imports };
}

/** Assemble a router file: the scope its body needs, then the body. */
function routerFile(
  path: string,
  fn: string,
  ctx: EnrichedBoundedContextIR,
  preamble: string[],
  routes: string[],
  named: ReadonlyMap<string, string> = new Map(),
): MockRouterFile {
  const body = [
    ...preamble,
    "",
    `export function ${fn}(store: MockStore): OpenAPIHono {`,
    "  const app = newApp();",
    "  void store;",
    "",
    ...routes,
    "  return app;",
    "}",
  ].join("\n");
  const { decls, imports } = scopeFor(body, ctx, named);
  for (const [name, module] of named) {
    imports.set(module, new Set([...(imports.get(module) ?? []), name]));
  }
  const full = [...decls, body].join("\n");
  const problem = [
    "ProblemDetails",
    "UuidString",
    "newApp",
    "requireJsonContentType",
    "versionETag",
  ].filter((n) => n === "newApp" || new RegExp(`\\b${n}\\b`).test(full));
  const runtime = [
    "filterRows",
    "notFound",
    "notImplemented",
    "pageOf",
    "parseIfMatch",
    "sample",
    "sampleMany",
    "versionConflict",
  ].filter((n) => new RegExp(`\\b${n}\\(`).test(full));
  const content = lines(
    "// Auto-generated: the mock target.  Do not edit by hand.",
    ...(/\bmoneySchema\b/.test(full) ? ['import { moneySchema } from "../lib/schemas";'] : []),
    'import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";',
    `import { ${problem.join(", ")} } from "./problem-details";`,
    `import { type MockStore${runtime.map((n) => `, ${n}`).join("")} } from "./mock-runtime";`,
    ...[...imports].map(([m, names]) => `import { ${[...names].sort().join(", ")} } from "${m}";`),
    "",
    tsDeclSlot([PROVENANCE_LINEAGE_DECL], [""]),
    full,
    "",
  );
  return { path, content, fn };
}

/** The aggregate (and whether a list of it) a handler's return reads, when it
 *  reads one: the route then answers stored rows. */
function returnAggregate(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): { agg: string; many: boolean; optional: boolean } | undefined {
  const norm = normalizeHandlerReturn(t, ctx);
  if (!norm || norm.kind === "union" || norm.kind === "genericInstance") return undefined;
  const info = wireTypeInfo(norm, "response");
  if (info.refKind !== "entity") return undefined;
  if (!ctx.aggregates.some((a) => a.name === info.base)) return undefined;
  return { agg: info.base, many: info.isCollection, optional: info.isNullable };
}

/** The answer lines of a route whose declared result is `t`: stored rows when
 *  it reads an aggregate, else a generated value valid for `schema`. */
function answerLines(
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
  schema: string,
  key: string,
  status: number,
  input: string,
): string[] {
  const read = returnAggregate(t, ctx);
  if (read) {
    const A = JSON.stringify(read.agg);
    if (read.many)
      return [`    return c.json(filterRows(store.rows(${A}), ${input}) as never, ${status});`];
    return [
      `    const row = filterRows(store.rows(${A}), ${input})[0];`,
      `    if (!row) return notFound(c, ${A}, ${JSON.stringify(key)});`,
      `    return c.json(row as never, ${status});`,
    ];
  }
  return [
    `    return c.json(sample(${schema}, ${JSON.stringify(specForType(t, ctx))}, ${JSON.stringify(key)}) as never, ${status});`,
  ];
}

/** The field a side of an equality reads off the row, when it reads one. */
function rowFieldOf(e: ExprIR): string | undefined {
  if (e.kind === "ref") return e.refKind === "this-prop" ? e.name : undefined;
  if (e.kind === "member") return e.receiver.kind === "this" ? e.member : undefined;
  return undefined;
}

/** \`param -> field\` for every top-level \`field == param\` conjunct of a
 *  read's filter: the equalities the mock can apply to its stored rows. */
function equalityBindings(e: ExprIR | undefined, out: Map<string, string>): Map<string, string> {
  if (e?.kind !== "binary") return out;
  if (e.op === "&&") {
    equalityBindings(e.left, out);
    return equalityBindings(e.right, out);
  }
  if (e.op !== "==") return out;
  for (const [row, other] of [
    [e.left, e.right],
    [e.right, e.left],
  ] as const) {
    const field = rowFieldOf(row);
    if (field !== undefined && other.kind === "ref" && other.refKind === "param")
      out.set(other.name, field);
  }
  return out;
}

/** The criteria object a paged-run route filters its rows by: each handler
 *  param the read's filter compares a row field to, under that field's
 *  name.  Undefined when the read compares none. */
function runCriteria(h: Handler, ctx: EnrichedBoundedContextIR): string | undefined {
  const run = pagedRunStmt(h);
  if (!run) return undefined;
  const find = ctx.repositories
    .find((r) => r.aggregateName === run.aggName)
    ?.finds.find((f) => f.name === pagedRunFindName(run));
  const retrieval =
    run.kind === "repo-run"
      ? (ctx.retrievals ?? []).find((r) => r.name === run.retrievalName)
      : undefined;
  const read = find
    ? { params: find.params, predicate: find.filter }
    : retrieval
      ? { params: retrieval.params, predicate: retrieval.where }
      : undefined;
  if (!read) return undefined;
  const byParam = equalityBindings(read.predicate, new Map());
  const entries: string[] = [];
  pagedRunArgs(run).forEach((arg, i) => {
    const param = read.params[i]?.name;
    const field = param !== undefined ? byParam.get(param) : undefined;
    // The input is the request's flat slots: a flat param reads its own key,
    // a `query` record's field (`query.rgn`) the field's key.
    const key =
      arg.kind === "ref"
        ? arg.name
        : arg.kind === "member" && arg.receiver.kind === "ref"
          ? arg.member
          : undefined;
    if (field !== undefined && key !== undefined)
      entries.push(
        `${/^[A-Za-z_$][\w$]*$/.test(field) ? field : JSON.stringify(field)}: input.${key}`,
      );
  });
  return entries.length > 0 ? `{ ${entries.join(", ")} }` : undefined;
}

/** The module that declares an aggregate's request and response components. */
const aggregateModule = (aggregate: string): string => `./${lowerFirst(aggregate)}.routes`;

function pagedRunRoute(
  apiName: string,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  named: Map<string, string>,
): string[] {
  // One slot per flat param or per field of a `query` record param.
  const slots = routedParamBindings(route, h, ctx).flatMap((b) => b.slots);
  const pathParams = slots.filter((s) => s.source === "path");
  // A read that pages in its own order takes `page` / `pageSize` only.  The mock
  // keeps no stored records, instances or projection rows, so it reads empty.
  const stream = pagedRowRead(h) ?? returnedListRead(h);
  const queryParams = stream ? [] : slots.filter((s) => s.source !== "path");
  const run = stream ? undefined : requirePagedRunStmt(h, ctx.name);
  const paged = h.returnType ? pagedReturn(h.returnType) : null;
  const carrier =
    paged?.arg.kind === "entity" &&
    ctx.aggregates.some((a) => paged.arg.kind === "entity" && a.name === paged.arg.name)
      ? paged.name
      : undefined;
  if (carrier && paged?.arg.kind === "entity") named.set(carrier, aggregateModule(paged.arg.name));
  const columns = stream ? undefined : pagedRunSortColumns(h, ctx);
  const sortSchema = columns
    ? `z.enum([${columns.map((c) => JSON.stringify(c)).join(", ")}])`
    : "z.string()";
  const req: string[] = [];
  if (pathParams.length > 0) {
    req.push(
      `params: z.object({ ${pathParams.map((p) => `${p.name}: ${pathParamZod(p.type, ctx)}`).join(", ")} })`,
    );
  }
  req.push(
    `query: z.object({ ${[
      ...queryParams.map((p) => `${p.name}: ${zodFor(p.type, "query")}`),
      `page: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE})`,
      `pageSize: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE})`,
      ...(stream
        ? []
        : [
            `sort: ${sortSchema}.default(${JSON.stringify(pagedRunSortDefault(h, ctx))})`,
            `dir: ${SORT_DIR_ZOD}`,
          ]),
    ].join(", ")} })`,
  );
  return [
    "  app.openapi(",
    "    createRoute({",
    `      method: "${route.method.toLowerCase()}",`,
    `      path: "${route.path}",`,
    `      tags: ["${apiName}"],`,
    `      operationId: "${camelId(opHandler(h.name))}",`,
    `      request: { ${req.join(", ")} },`,
    "      responses: {",
    `        200: { description: "OK", content: { "application/json": { schema: ${carrier ?? "z.unknown()"} } } },`,
    ...routedProblemResponseLines(route, h, ctx).map((l) => `  ${l}`),
    "      },",
    "    }),",
    "    async (c) => {",
    `      const query = c.req.valid("query") as Record<string, unknown> & { page: number; pageSize: number; sort?: string; dir?: string };`,
    ...(stream
      ? []
      : pathParams.length > 0
        ? [
            '      const input: Record<string, unknown> = { ...query, ...(c.req.valid("param") as Record<string, unknown>) };',
          ]
        : ["      const input: Record<string, unknown> = query;"]),
    run === undefined
      ? "      return c.json(pageOf([], query), 200);"
      : `      return c.json(pageOf(filterRows(store.rows(${JSON.stringify(run.aggName)}), ${runCriteria(h, ctx) ?? "input"}), query) as never, 200);`,
    "    },",
    "  );",
    "",
  ];
}

/** What a handler's body does to the store, read off its statements: the row
 *  it loads by an id the caller sends, checked and then changed or removed,
 *  and the row it creates.  No rule of the body runs. */
function storeEffects(
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { lines: string[]; idExpr: string | undefined; answersLoaded: boolean } {
  const out: string[] = [];
  let idExpr: string | undefined;
  let answersLoaded = false;
  const statements = h.extern ? [] : h.statements;
  const concurrency = routeConcurrency(route, ctx, h);
  for (const s of statements) {
    if (s.kind !== "repo-let" || s.op !== "load") continue;
    const arg = s.args[0];
    const name =
      arg?.kind === "ref" && arg.refKind === "param"
        ? arg.name
        : arg?.kind === "member" && arg.receiver.kind === "ref"
          ? arg.member
          : undefined;
    const aggregate = ctx.aggregates.find((a) => a.name === s.aggName);
    if (name === undefined || !aggregate) continue;
    const A = JSON.stringify(aggregate.name);
    out.push(
      `const id = String(input[${JSON.stringify(name)}]);`,
      `const row = store.get(${A}, id);`,
      `if (!row) return notFound(c, ${A}, id);`,
    );
    idExpr = "row.id";
    answersLoaded = !h.extern && h.returnValue?.kind === "ref" && h.returnValue.name === s.name;
    const token = aggregate.fields.find((f) => f.access === "token")?.name;
    if (token && concurrency?.loadedVar === s.name) {
      if (concurrency.readsIfMatch) out.push(...ifMatchLines(aggregate.name, token, ""));
      if (concurrency.sendsETag) out.push(`c.header("etag", versionETag(row.${token} as number));`);
    }
    for (const effect of statements) {
      if (effect.kind === "repo-delete" && effect.aggName === aggregate.name) {
        out.push(`store.remove(${A}, id);`);
      } else if (effect.kind === "op-call" && effect.target === s.name) {
        const op = aggregate.operations.find((o) => o.name === effect.op);
        if (op && isMergePatchUpdate(op)) out.push(`store.merge(${A}, row, input);`);
      }
    }
    break;
  }
  const created = statements.find((s) => s.kind === "factory-let");
  if (created?.kind === "factory-let") {
    out.push(`const created = store.create(${JSON.stringify(created.aggName)}, input);`);
    idExpr = "created.id";
  }
  return { lines: out, idExpr, answersLoaded };
}

function routedHandlerRoute(
  api: ApiIR,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  named: Map<string, string>,
): string[] {
  const slots: { name: string; type: TypeIR; source: RoutedParamSource; wire: string }[] = [];
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    const add = (name: string, type: TypeIR): void => {
      slots.push({
        name,
        type,
        source: routedParamSource(name, route, false),
        wire: routedWireName(name, route) ?? name,
      });
    };
    if (rec) for (const f of rec.fields) add(f.name, f.type);
    else add(p.name, p.type);
  }
  const pathSlots = slots.filter((s) => s.source === "path");
  const querySlots = slots.filter((s) => s.source === "query");
  const bodySlots = slots.filter((s) => s.source === "body");
  const req: string[] = [];
  if (pathSlots.length > 0)
    req.push(
      `params: z.object({ ${pathSlots.map((s) => `${JSON.stringify(s.wire)}: ${pathParamZod(s.type, ctx)}`).join(", ")} })`,
    );
  if (querySlots.length > 0)
    req.push(
      `query: z.object({ ${querySlots.map((s) => `${JSON.stringify(s.wire)}: ${pathParamZod(s.type, ctx)}`).join(", ")} })`,
    );
  // The derived request this route carries names the aggregate's component,
  // with its wire rules, so an invalid body is the node backend's 422.
  const request = routedRequestSlot(ctx, route, h);
  let namedBody: string | undefined;
  if (request) {
    const { slot } = request;
    namedBody = requestComponentNamer(ctx)(
      slot.kind === "create"
        ? { kind: "create", aggregate: slot.aggregate.name }
        : { kind: "operation", aggregate: slot.aggregate.name, operation: slot.operation!.name },
    );
    named.set(namedBody, aggregateModule(slot.aggregate.name));
  }
  if (bodySlots.length > 0) {
    const inline = `z.object({ ${bodySlots.map((s) => `${s.name}: ${zodFor(s.type)}`).join(", ")} })`;
    req.push(`body: { content: { "application/json": { schema: ${namedBody ?? inline} } } }`);
  }
  if (!h.extern && bodySlots.length === 0 && claimsDerivedCreate(route, ctx)) {
    req.push(
      `body: { content: { "application/json": { schema: z.object({}) } }, required: false }`,
    );
  }
  // A `send` route's binding block: the bound headers, and the raw body as
  // bytes of any media type.
  const headerSlots = slots.filter((s) => s.source === "header");
  if (headerSlots.length > 0) {
    req.push(
      `headers: z.object({ ${headerSlots.map((s) => `${JSON.stringify(s.wire.toLowerCase())}: z.string()${s.type.kind === "optional" ? ".optional()" : ""}`).join(", ")} })`,
    );
  }
  // A form body: its fields as text, a part as a file.
  const formBody = routeFormBody(route);
  if (formBody) {
    const parts = slots.filter((s) => s.source === "form" || s.source === "part");
    const media =
      formBody === "multipart" ? "multipart/form-data" : "application/x-www-form-urlencoded";
    req.push(
      `body: { content: { "${media}": { schema: z.object({ ${parts.map((s) => `${JSON.stringify(s.wire)}: ${s.source === "part" ? `z.any().openapi({ type: "string", format: "binary" })` : pathParamZod(s.type, ctx)}`).join(", ")} }) } }, required: true }`,
    );
  }
  if (slots.some((s) => s.source === "raw-body")) {
    req.push(
      `body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } }, required: true }`,
    );
  }
  const success = routeSuccess(api, route, h);
  const union = h.returnType?.kind === "union";
  const read = success.body === "value" && !union ? returnAggregate(h.returnType, ctx) : undefined;
  const typed = read && !read.many ? `${read.agg}Response` : undefined;
  const sampleSchema =
    success.body === "value" && !union && h.returnType && !read
      ? zodForResponse(h.returnType, false)
      : undefined;
  if (success.body === "id-object" && success.idOf) {
    named.set(`Create${success.idOf}Response`, aggregateModule(success.idOf));
  }
  const input = [
    ...(pathSlots.length > 0 ? ['...c.req.valid("param")'] : []),
    ...(querySlots.length > 0 ? ['...c.req.valid("query")'] : []),
    ...(bodySlots.length > 0 ? ['...(c.req.valid("json") as Record<string, unknown>)'] : []),
  ];
  const description =
    success.status === 201 ? "Created" : success.body === "none" ? "No content" : "OK";
  const schema =
    success.body === "id-object"
      ? `Create${success.idOf}Response`
      : success.body === "value"
        ? (typed ?? "z.unknown()")
        : undefined;
  const effects = storeEffects(route, h, ctx);
  const answer: string[] =
    success.body === "id-object"
      ? [
          `      return c.json({ id: ${effects.idExpr ?? `sample(z.string(), {"k":"guid"}, ${JSON.stringify(h.name)})`} as string }, ${success.status});`,
        ]
      : success.body === "value" && effects.answersLoaded
        ? [`      return c.json(row as never, ${success.status});`]
        : success.body === "value" && h.returnType
          ? answerLines(
              h.returnType,
              ctx,
              sampleSchema ?? "z.unknown()",
              h.name,
              success.status,
              runCriteria(h, ctx) ?? "input",
            ).map((l) => `  ${l}`)
          : [`      return c.body(null, ${success.status});`];
  return [
    "  app.openapi(",
    "    createRoute({",
    `      method: "${route.method.toLowerCase()}",`,
    `      path: "${route.path}",`,
    `      tags: ["${api.name}"],`,
    `      operationId: "${camelId(opHandler(h.name))}",`,
    ...(req.length > 0 ? [`      request: { ${req.join(", ")} },`] : []),
    "      responses: {",
    `        ${success.status}: { description: "${description}"${schema ? `, content: { "application/json": { schema: ${schema} } }` : ""} },`,
    ...routedProblemResponseLines(route, h, ctx).map((l) => `  ${l}`),
    "      },",
    "    }),",
    "    async (c) => {",
    ...(bodySlots.length > 0 ? ["      requireJsonContentType(c);"] : []),
    `      const input: Record<string, unknown> = { ${input.join(", ")} };`,
    "      void input;",
    ...(union
      ? [`      return notImplemented(c, ${JSON.stringify(`the result of ${h.name}`)});`]
      : [
          // The handler's rules are not simulated; its store effects are.
          ...effects.lines.map((l) => `      ${l}`),
          ...answer,
        ]),
    "    },",
    "  );",
    "",
  ];
}

/** `http/<api>-routes.ts` — an api's explicit `route` bindings. */
export function buildMockExplicitRoutesFile(
  api: ApiIR,
  ctx: EnrichedBoundedContextIR,
): MockRouterFile | undefined {
  const blocks: string[] = [];
  const named = new Map<string, string>();
  for (const r of inMatchOrder(api.routes, (route) => route)) {
    const resolved = resolveRoute(r, [ctx]);
    if (!resolved) continue;
    const h = resolved.routed.handler;
    blocks.push(
      ...(!h.extern && h.returnType && pagedReturn(h.returnType)
        ? pagedRunRoute(api.name, r, h, ctx, named)
        : routedHandlerRoute(api, r, h, ctx, named)),
    );
  }
  if (blocks.length === 0) return undefined;
  const slug = lowerFirst(api.name);
  return routerFile(`http/${slug}-routes.ts`, `${slug}Routes`, ctx, [], blocks, named);
}

/** `http/workflows.ts` — each workflow's start route and, for an observable
 *  workflow, its instance reads (always empty: no workflow runs here). */
export function buildMockWorkflowsFile(ctx: EnrichedBoundedContextIR): MockRouterFile | undefined {
  const reqNameFor = requestComponentNamer(ctx);
  const preamble: string[] = [];
  const routes: string[] = [];
  const notFound = wireStatus("not-found", ctx.structuralErrorStatuses);
  const invalid = wireStatus("field-invalid");
  for (const declared of ctx.workflows) {
    if (declared.instanceWireShape) preamble.push(...emitInstanceResponseSchemas(declared));
    for (const { wf, beside } of commandStarts(declared)) {
      const reqName = reqNameFor({ kind: "workflow", workflow: wf.name, create: beside });
      preamble.push(
        `const ${reqName} = z.object({`,
        ...workflowRequestParams(wf, ctx).map(
          (p) => `  ${p.name}: ${zodForWorkflowParam(p.type, ctx)},`,
        ),
        `}).openapi("${reqName}");`,
      );
      const result = commandCreateResult(wf);
      const union = result?.type.kind === "union";
      const self = !!result && commandCreateReturnsSelf(wf);
      const schema = !result
        ? undefined
        : union
          ? "z.unknown()"
          : self
            ? SCHEMA_NAMES.instanceResponse(wf.name)
            : zodForResponse(result.type, false);
      const key = `workflow:${wf.name}${beside ? `.${beside}` : ""}`;
      routes.push(
        "  app.openapi(",
        "    createRoute({",
        '      method: "post",',
        `      path: "${workflowRunPath(wf).slice("/workflows".length)}",`,
        '      tags: ["workflows"],',
        `      operationId: "${camelId(workflowStartOperation(wf))}",`,
        "      request: {",
        `        body: { content: { "application/json": { schema: ${reqName} } }${workflowRequestParams(wf, ctx).length === 0 ? ", required: false" : ""} },`,
        "      },",
        "      responses: {",
        schema
          ? `        200: { description: "OK", content: { "application/json": { schema: ${schema} } } },`
          : '        204: { description: "No content" },',
        ...workflowRouteErrorStatuses(wf, ctx).map(
          (s) =>
            `        ${s}: { description: ${JSON.stringify(reasonPhrase(s))}, content: { "application/problem+json": { schema: ProblemDetails } } },`,
        ),
        "      },",
        "    }),",
        "    async (c) => {",
        "      requireJsonContentType(c);",
        '      void c.req.valid("json");',
        "      // The workflow's steps are not simulated.",
        ...(!result || !schema
          ? ["      return c.body(null, 204);"]
          : union
            ? [
                `      return notImplemented(c, ${JSON.stringify(`the result of workflow ${wf.name}`)});`,
              ]
            : [
                `      return c.json(sample(${schema}, ${JSON.stringify(self ? { k: "obj", f: (wf.instanceWireShape ?? []).map((f) => ({ n: f.name, t: f.source === "id" ? { k: "guid" } : specForType(f.type, ctx) })) } : specForType(result.type, ctx))}, ${JSON.stringify(key)}) as never, 200);`,
              ]),
        "    },",
        "  );",
        "",
      );
    }
    if (declared.instanceWireShape) {
      const wf = declared;
      const slug = snake(wf.name);
      routes.push(
        "  app.openapi(",
        "    createRoute({",
        '      method: "get",',
        `      path: "/${slug}/instances",`,
        '      tags: ["workflows"],',
        `      operationId: "${camelId(opWorkflowInstances(wf.name))}",`,
        "      responses: {",
        `        200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceListResponse(wf.name)} } } },`,
        "      },",
        "    }),",
        "    // No workflow runs here, so none has an instance.",
        "    async (c) => c.json([], 200),",
        "  );",
        "",
        "  app.openapi(",
        "    createRoute({",
        '      method: "get",',
        `      path: "/${slug}/instances/{id}",`,
        '      tags: ["workflows"],',
        `      operationId: "${camelId(opWorkflowInstanceById(wf.name))}",`,
        "      request: { params: z.object({ id: UuidString }) },",
        "      responses: {",
        `        200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceResponse(wf.name)} } } },`,
        `        ${notFound}: { description: ${JSON.stringify(reasonPhrase(notFound))}, content: { "application/problem+json": { schema: ProblemDetails } } },`,
        `        ${invalid}: { description: ${JSON.stringify(reasonPhrase(invalid))}, content: { "application/problem+json": { schema: ProblemDetails } } },`,
        "      },",
        "    }),",
        `    async (c) => notFound(c, ${JSON.stringify(upperFirst(wf.name))}, c.req.valid("param").id),`,
        "  );",
        "",
      );
    }
  }
  if (routes.length === 0) return undefined;
  return routerFile("http/workflows.ts", "workflowsRoutes", ctx, preamble, routes);
}

/** `http/projections.ts` — each projection's read, answering generated rows
 *  of its declared shape. */
export function buildMockProjectionsFile(
  ctx: EnrichedBoundedContextIR,
): MockRouterFile | undefined {
  const preamble: string[] = [];
  const routes: string[] = [];
  for (const p of ctx.projections) {
    const T = upperFirst(p.name);
    const slug = snake(p.name);
    const shape = p.wireShape ?? [];
    preamble.push(
      `const ${T}Row = z.object({`,
      ...shape.map(
        (f) =>
          `  ${f.name}: ${f.source === "id" ? "z.string()" : zodForResponse(f.type, f.optional)},`,
      ),
      `}).openapi("${T}Row");`,
    );
    const rowSpec = JSON.stringify({
      k: "obj",
      f: shape.map((f) => ({
        n: f.name,
        t: f.source === "id" ? { k: "guid" } : specForType(f.type, ctx),
      })),
    });
    const key = `projection:${p.name}`;
    if (isQueryTimeProjection(p)) {
      const one = projectionReadShape(p) === "one";
      preamble.push(
        one
          ? `const ${T}Response = ${T}Row.openapi("${T}Response");`
          : `const ${T}Response = z.array(${T}Row).openapi("${T}Response");`,
      );
      const params = projectionQueryParams(p, ctx);
      if (params.length > 0) {
        preamble.push(
          `const ${T}Query = z.object({`,
          ...params.map((q) => `  ${q.name}: ${zodFor(q.type, "query")},`),
          `}).openapi("${T}Query");`,
        );
      }
      routes.push(
        "  app.openapi(",
        "    createRoute({",
        '      method: "get",',
        `      path: "/${slug}",`,
        `      tags: ["projections"],`,
        `      operationId: "${camelId(opProjection(T))}",`,
        ...(params.length > 0 ? [`      request: { query: ${T}Query },`] : []),
        "      responses: {",
        `        200: { description: "OK", content: { "application/json": { schema: ${T}Response } } },`,
        "      },",
        "    }),",
        one
          ? `    async (c) => c.json(sample(${T}Row, ${rowSpec}, ${JSON.stringify(key)}) as never, 200),`
          : `    async (c) => c.json(sampleMany(${T}Row, ${rowSpec}, ${JSON.stringify(key)}, 5) as never, 200),`,
        "  );",
        "",
      );
    } else if (isMaterializedProjection(p)) {
      preamble.push(
        `const ${T}Response = ${T}Row.openapi("${T}Response");`,
        `const ${SCHEMA_NAMES.listResponse(p.name)} = z.array(${T}Row).openapi("${SCHEMA_NAMES.listResponse(p.name)}");`,
      );
      routes.push(
        "  app.openapi(",
        "    createRoute({",
        '      method: "get",',
        `      path: "/${slug}",`,
        '      tags: ["projections"],',
        `      operationId: "${camelId(opProjectionList(T))}",`,
        `      responses: { 200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.listResponse(p.name)} } } } },`,
        "    }),",
        `    async (c) => c.json(sampleMany(${T}Row, ${rowSpec}, ${JSON.stringify(key)}, 5) as never, 200),`,
        "  );",
        "",
        "  app.openapi(",
        "    createRoute({",
        '      method: "get",',
        `      path: "/${slug}/{key}",`,
        '      tags: ["projections"],',
        `      operationId: "${camelId(opProjectionGet(T))}",`,
        "      request: { params: z.object({ key: z.string() }) },",
        `      responses: { 200: { description: "OK", content: { "application/json": { schema: ${T}Response } } } },`,
        "    }),",
        `    async (c) => c.json(sample(${T}Row, ${rowSpec}, \`${key}:\${c.req.valid("param").key}\`) as never, 200),`,
        "  );",
        "",
      );
    }
  }
  if (routes.length === 0) return undefined;
  return routerFile("http/projections.ts", "projectionsRoutes", ctx, preamble, routes);
}

/** A default user's claim value, by the claim's declared type. */
function defaultClaim(name: string, t: TypeIR, permissions: readonly string[]): unknown {
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return defaultClaim(name, peelNullable(t), permissions);
  if (info.isCollection) {
    return name === "permissions"
      ? [...permissions]
      : [defaultClaim(name, peelCollection(t), permissions)];
  }
  if (info.refKind === "id") return `mock-${name}`;
  if (info.refKind !== "primitive") return null;
  switch (info.primitive) {
    case "int":
    case "decimal":
      return 0;
    case "long":
      return "0";
    case "bool":
      return true;
    case "datetime":
      return "2025-01-01T00:00:00.000Z";
    case "date":
      return "2025-01-01";
    case "guid":
      return "00000000-0000-4000-8000-000000000001";
    default:
      return name === "email" ? "mock.user@example.test" : name === "role" ? "admin" : "mock-user";
  }
}

/** `http/auth.ts` — the session routes a frontend's sign-in gate calls.  The
 *  session is always the one default user, holding every declared
 *  permission. */
export function buildMockAuthFile(sys: SystemIR): string {
  const permissions = sys.subdomains.flatMap((s) => s.permissions.map((p) => p.runtimeString));
  const user: Record<string, unknown> = {};
  for (const f of sys.user?.fields ?? []) user[f.name] = defaultClaim(f.name, f.type, permissions);
  return lines(
    "// Auto-generated: the mock target.",
    "// There is no identity provider: every request is the one default user.",
    'import { Hono } from "hono";',
    "",
    "/** The signed-in user every session reads.  Edit it to try another role. */",
    `export const DEFAULT_USER = ${JSON.stringify(user, null, 2)};`,
    "",
    `const RETURN_TO_PATH = new RegExp(${JSON.stringify(RETURN_TO_PATH_PATTERN)});`,
    `const RETURN_TO_URL = new RegExp(${JSON.stringify(RETURN_TO_URL_PATTERN)});`,
    "",
    "/** Where sign-in and sign-out return to: a same-origin path, or an absolute",
    " *  URL on the origin the request came from; `/` otherwise. */",
    "function returnTarget(requestUrl: string, value: string | undefined): string {",
    '  if (value === undefined) return "/";',
    "  if (RETURN_TO_PATH.test(value)) return value;",
    "  const m = RETURN_TO_URL.exec(value);",
    '  return m !== null && m[1] === new URL(requestUrl).origin ? value : "/";',
    "}",
    "",
    "export function authRoutes(): Hono {",
    "  const app = new Hono();",
    '  app.get("/me", (c) => c.json(DEFAULT_USER));',
    '  app.post("/refresh", (c) => c.json({ ok: true }));',
    `  app.get("/login", (c) => c.redirect(returnTarget(c.req.url, c.req.query(${JSON.stringify(RETURN_TO_PARAM)}))));`,
    `  app.get("/callback", (c) => c.redirect("/"));`,
    `  app.get("/logout", (c) => c.redirect("/"));`,
    "  return app;",
    "}",
    "",
  );
}
