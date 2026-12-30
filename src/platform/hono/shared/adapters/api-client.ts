// ---------------------------------------------------------------------------
// Typed in-system api client (M-T4.8) — the Hono caller half.
//
// For a `resource { kind: api, use: <Api> }`, emit one typed function per
// operation the CALLEE exposes, instead of the untyped `get(path): json` /
// `post(path, body): json` verbs the `storage restApi` binding carries.
//
// Two properties make this worth generating rather than hand-writing:
//
//   1. The operation set comes from `contextOperations` — the same
//      derivation the callee's route builders answer to, its abstract bases'
//      polymorphic reads included.  A path can't
//      drift from what the callee actually mounts, which is the failure the
//      untyped path allowed (a hand-written "/orders/{id}" compiled clean and
//      404'd at runtime).
//   2. The response schema walks the callee's declared response record
//      (`responseWireIn`) — literally the field list the callee
//      serializes.  So the caller parses exactly what the callee sends, and a
//      wire-shape change breaks the caller at build time.
//
// The base URL rides `resourceEnvUrlVar`, the same seam `src/system/index.ts`
// injects into compose.  A drift there is invisible at compile time, which is
// why both sides read one helper.
// ---------------------------------------------------------------------------

import { polymorphicRowOf } from "../../../../generator/_api/polymorphic-row.js";
import { OUTBOX_RELAY } from "../../../../generator/_channels/delivery-policy.js";
import { S } from "../../../../generator/_frontend/ts-frontend-symbols.js";
import { emitEnumSchema, zodForResponse } from "../../../../generator/_frontend/zod-schemas.js";
import { ref } from "../../../../generator/_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../../../generator/_imports/ts.js";
import { numericEncode } from "../../../../generator/_numeric/target.js";
import { SCHEMA_NAMES } from "../../../../generator/_symbols/plan.js";
import { TS_NUMERIC } from "../../../../generator/typescript/numeric-codec.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { apiCallPrincipal } from "../../../../ir/enrich/hosting-facts.js";
import {
  apiCallStepName,
  EFFECT_KEY_HEADER,
  EFFECT_KEY_SEPARATOR,
  idempotentMethod,
  remoteCallRetry,
} from "../../../../ir/plan/effect-key.js";
import { accessRecord, routedContextOperations } from "../../../../ir/plan/index.js";
import type {
  AggregateIR,
  BoundedContextIR,
  SystemIR,
  TypeIR,
  WireField,
} from "../../../../ir/types/loom-ir.js";
import {
  type ApiResourceBinding,
  servedContextsFor,
} from "../../../../ir/util/api-resource-binding.js";
import {
  type ApiOperationIR,
  absenceUnionSuccess,
  collectionSuccess,
} from "../../../../ir/util/api-surface.js";
import { enumPool, valueObjectPool } from "../../../../ir/util/reachable-types.js";
import { responseWireFor, valueObjectWire } from "../../../../ir/util/response-wire.js";
import { escapeTsIdent } from "../../../../util/naming.js";
import { ACCESS_REASON_HEADER, CURRENT_TENANT_HEADER } from "../../../../util/principal.js";
import { resourceEnvUrlVar } from "../../../../util/resource-env.js";
import { JOIN_URL_TS } from "./join-url.js";

/** The aggregate an operation answers with, looked up ACROSS the system — the
 *  callee's context belongs to another deployable, so it isn't in the caller's
 *  own `contexts`. */
function aggregateNamed(
  sys: SystemIR,
  name: string,
): { agg: AggregateIR; ctx: BoundedContextIR } | undefined {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      const agg = ctx.aggregates.find((a) => a.name === name);
      if (agg) return { agg, ctx };
    }
  }
  return undefined;
}

/** TS parameter type for one operation parameter.  Ids and every scalar the
 *  path/query can carry are strings on the wire; a body param takes the
 *  callee's request shape, which we keep as the zod-inferred type. */
function tsParamType(t: TypeIR): string {
  if (t.kind === "array") return `${tsParamType(t.element)}[]`;
  if (t.kind === "id") return "string";
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
      case "decimal":
        return "number";
      case "long":
        return "bigint";
      case "bool":
        return "boolean";
      // A `Date` serialises to the wire's ISO string.
      case "datetime":
        return "string | Date";
      default:
        return "string";
    }
  }
  // An entity-typed body is the callee's createInput projection.  Typing it
  // properly means emitting that projection's schema on the caller side —
  // real work — so it stays `unknown` rather
  // than pretending to a precision the emitter does not have.
  return "unknown";
}

/** Interpolate `{id}` placeholders against the operation's path params. */
function pathExpr(op: ApiOperationIR): string {
  let out = op.path;
  for (const p of op.params) {
    if (p.location !== "path") continue;
    out = out.replace(`{${p.name}}`, `\${encodeURIComponent(String(${escapeTsIdent(p.name)}))}`);
  }
  return `\`${out}\``;
}

/** Zod schema for an aggregate's read wire shape.
 *
 *  Built from `responseWireIn(sys, agg)` — the rows the CALLEE's own response
 *  emitter renders — rather than from `_frontend/emitResponseSchema`, whose
 *  parameter is branded `EnrichedAggregateIR`: the Hono emitter only receives
 *  `SystemIR`, and the rows need no more than a plain `AggregateIR` and its
 *  context's payloads. */
function responseSchema(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  schemaName: string,
  declared: Set<string>,
  out: string[],
): void {
  const rows = responseWireFor(ctx.payloads, agg);
  declareWireTypes(rows, ctx, agg, declared, out);
  const lines: string[] = [`export const ${schemaName} = z.object({`];
  for (const wf of rows) {
    lines.push(
      wf.source === "id"
        ? `  ${wf.name}: z.string(),`
        : `  ${wf.name}: ${calleeZod(wf.type, wf.optional)},`,
    );
  }
  lines.push(`});`);
  out.push(...lines, ``);
}

const MONEY_SCHEMA = "moneySchema";
/** The digits of a `long`, read into its `bigint`. */
const LONG_SCHEMA = `z.string().transform((s) => ${numericEncode(TS_NUMERIC, "long", "find-param", "s")})`;

/** The reader of one callee field.  The callee's response schema, except that a
 *  `datetime` is read into the `Date`, and a `long` into the `bigint`, the
 *  caller's own domain holds. */
function calleeZod(t: TypeIR, optional: boolean): string {
  let base = t;
  while (base.kind === "array" || base.kind === "optional") {
    base = base.kind === "array" ? base.element : base.inner;
  }
  // This module reads with plain zod, which has no `.openapi`.
  // Its money schema is the node runtime's.
  const zod = zodForResponse(t, optional)
    .replace(/\.openapi\(\{ format: "[\w-]+" \}\)/g, "")
    .replaceAll(S.moneySchema, MONEY_SCHEMA)
    .replaceAll(S.longSchema, LONG_SCHEMA);
  return base.kind === "primitive" && base.name === "datetime"
    ? zod.replace("z.string()", "z.coerce.date()")
    : zod;
}

/** The declarations `rows` name, pushed to `out` ahead of the schema that uses
 *  them, dependencies first and each once: the callee's enums, value objects and
 *  entity parts.  Money reads through the project's own `moneySchema`.  The caller's deployable holds none of
 *  them — they belong to the callee's context. */
function declareWireTypes(
  rows: readonly { type: TypeIR }[],
  ctx: BoundedContextIR,
  agg: AggregateIR,
  declared: Set<string>,
  out: string[],
): void {
  const declare = (name: string, lines: () => string[]): void => {
    if (declared.has(name)) return;
    declared.add(name);
    out.push(...lines(), ``);
  };
  const object = (name: string, fields: readonly WireField[]): string[] => {
    declareWireTypes(fields, ctx, agg, declared, out);
    return [
      `export const ${name} = z.object({`,
      ...fields.map((f) =>
        f.source === "id"
          ? `  ${f.name}: z.string(),`
          : `  ${f.name}: ${calleeZod(f.type, f.optional)},`,
      ),
      `});`,
    ];
  };
  const visit = (t: TypeIR): void => {
    if (t.kind === "array") {
      visit(t.element);
    } else if (t.kind === "optional") {
      visit(t.inner);
    } else if (t.kind === "primitive" && t.name === "money") {
      declared.add(MONEY_SCHEMA);
    } else if (t.kind === "enum") {
      const e = enumPool(ctx).find((x) => x.name === t.name);
      if (e) declare(`${e.name}Schema`, () => emitEnumSchema(e));
    } else if (t.kind === "valueobject") {
      const vo = valueObjectPool(ctx).find((x) => x.name === t.name);
      if (vo) declare(`${vo.name}Schema`, () => object(`${vo.name}Schema`, valueObjectWire(vo)));
    } else if (t.kind === "entity") {
      const part = agg.parts.find((x) => x.name === t.name);
      if (part) {
        declare(SCHEMA_NAMES.response(part.name), () =>
          object(SCHEMA_NAMES.response(part.name), responseWireFor(ctx.payloads, part)),
        );
      }
    }
  };
  for (const row of rows) visit(row.type);
}

/** The tagged row of a polymorphic base read: a union discriminated on
 *  `type` over each concrete's row schema, exactly the callee's own
 *  `<Base>Response`. */
function taggedRowSchema(
  variants: readonly { aggregate: AggregateIR; tag: string }[],
  schemaName: string,
): string[] {
  const members = variants.map(
    (v) =>
      `${SCHEMA_NAMES.response(v.aggregate.name)}.extend({ type: z.literal(${JSON.stringify(v.tag)}) })`,
  );
  return [`export const ${schemaName} = z.discriminatedUnion("type", [${members.join(", ")}]);`];
}

/** Emit the typed client module for every api-bound resource this deployable
 *  wires.  Empty when it wires none — the gate that keeps existing projects
 *  byte-identical. */
export function emitApiClientModule(
  bindings: readonly ApiResourceBinding[],
  sys: SystemIR,
): string[] {
  if (bindings.length === 0) return [];
  const out: string[] = ['import { z } from "zod";', ""];
  // A callee that requires auth receives the caller's own credential, captured
  // per request by `forwardCallerCredential` (mounted after the auth
  // middleware) and replayed on every call to it.  A deployable whose callees
  // are all open captures nothing.
  const forwarding = bindings.some((b) => apiCallPrincipal(b.server) === "forward-caller");
  out.push(...JOIN_URL_TS);
  if (forwarding) out.push(...callerCredentialCapture(accessRecord(sys) !== undefined));
  out.push(`/** Raised when an in-system call answers with a status the callee's`);
  out.push(` *  contract doesn't describe as a success.  Carries the status so a`);
  out.push(` *  caller can branch on it rather than string-matching a message. */`);
  // Plain fields, not constructor parameter properties: the generated project
  // compiles under `erasableSyntaxOnly` so it runs under Node type-stripping.
  out.push(...effectKeyScope());
  out.push(`export class RemoteCallError extends ${T.UpstreamFailed} {`);
  out.push(`  readonly resource: string;`);
  out.push(`  readonly operationId: string;`);
  out.push(`  readonly status: number;`);
  out.push(`  /** The api-call step that failed, as a run's failure names it. */`);
  out.push(`  readonly step: string;`);
  out.push(`  constructor(resource: string, operationId: string, status: number, step: string) {`);
  out.push(`    super(resource, operationId, status);`);
  out.push(
    "    this.message = `in-system call ${resource}.${operationId} failed with status ${status}`;",
  );
  out.push(`    this.name = "RemoteCallError";`);
  out.push(`    this.resource = resource;`);
  out.push(`    this.operationId = operationId;`);
  out.push(`    this.status = status;`);
  out.push(`    this.step = step;`);
  out.push(`  }`);
  out.push(`}`);
  out.push(``);

  // One response schema per aggregate reached, emitted once and shared by every
  // operation that answers with it.
  const emittedSchemas = new Set<string>();

  for (const b of bindings) {
    const envVar = resourceEnvUrlVar(b.resource.name);
    const ops = servedContextsFor(b, sys).flatMap((ctx) =>
      routedContextOperations(sys.apis.find((a) => a.name === b.apiName)?.routes ?? [], ctx).map(
        (op) => ({ op, ctx, poly: polymorphicRowOf(op, ctx) }),
      ),
    );
    out.push(`// ---- ${b.resource.name} → api '${b.apiName}' (served by '${b.server.name}')`);
    out.push(
      // The fallback serves a caller run outside compose: the callee's declared
      // port is the one compose publishes on the host.
      `export const ${b.resource.name}BaseUrl = process.env.${envVar} || "http://localhost:${b.server.port}";`,
    );
    out.push(``);

    for (const { op, ctx, poly } of ops) {
      // A union find answers the success body directly at 200 and rides the
      // absent variant on its own status — no `type` discriminator on the wire
      // (payloads.md §Union finds).  So it parses the SAME schema as a plain
      // entity response; only the absent status becomes `null` instead of a
      // throw.  Without this arm a union responseType fell through to `void`,
      // and the call site read fields off nothing.
      const absentAgg = absenceUnionSuccess(op.responseType);
      // A COLLECTION response carries the same per-row schema, wrapped: the
      // auto-`findAll` answers with the paged envelope, a declared `T[]` find
      // with a bare array.  Without this arm both fell through to `void` — the
      // client issued the request and discarded every row.
      const coll = collectionSuccess(op.responseType);
      const respAgg =
        op.responseType?.kind === "entity" ? op.responseType.name : (absentAgg ?? coll?.agg);
      const home = respAgg ? aggregateNamed(sys, respAgg) : undefined;
      const agg = home?.agg;
      const schemaName = agg ? SCHEMA_NAMES.response(agg.name) : undefined;
      // A polymorphic base read answers tagged rows — the discriminated union
      // of each concrete's own row schema with its `type` tag — never the
      // abstract base's own field list.
      if (poly) {
        for (const v of poly.variants) {
          const variantName = SCHEMA_NAMES.response(v.aggregate.name);
          if (emittedSchemas.has(variantName)) continue;
          emittedSchemas.add(variantName);
          responseSchema(v.aggregate, ctx, variantName, emittedSchemas, out);
        }
      }
      if (agg && schemaName && !emittedSchemas.has(schemaName)) {
        emittedSchemas.add(schemaName);
        if (poly) out.push(...taggedRowSchema(poly.variants, schemaName), ``);
        else responseSchema(agg, home.ctx, schemaName, emittedSchemas, out);
      }
      // The paged envelope is emitted once per aggregate, beside its row
      // schema.  Its field list mirrors the callee's `<Agg>Paged` exactly —
      // `{ items, page, pageSize, total, totalPages }`.
      // The SHIPPED create route answers `201 { id }` — not the whole entity
      // its declared responseType names.  Parsing the entity schema against
      // that body fails on every other field, which is a RUNTIME error a
      // compile gate cannot see (the client type-checks perfectly).
      const createName = agg && op.kind === "create" ? `${agg.name}Created` : undefined;
      if (createName && !emittedSchemas.has(createName)) {
        emittedSchemas.add(createName);
        out.push(`export const ${createName} = z.object({ id: z.string() });`, ``);
      }
      const pagedName = agg && coll?.carrier === "paged" ? SCHEMA_NAMES.paged(agg.name) : undefined;
      if (pagedName && schemaName && !emittedSchemas.has(pagedName)) {
        emittedSchemas.add(pagedName);
        out.push(
          `export const ${pagedName} = z.object({ items: z.array(${schemaName}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });`,
          ``,
        );
      }

      const bodyParams = op.params.filter((p) => p.location === "body");
      // Two body shapes, both derived (api-surface.ts): `create` carries ONE
      // whole-shape param (the createInput projection), while a domain
      // operation carries one param PER declared argument, which the callee
      // reads as a flat JSON object.  Sending the first body param alone —
      // which a naive `JSON.stringify(bodyParams[0])` does — silently drops
      // every argument after the first.
      const wholeShapeBody = bodyParams.length === 1 && bodyParams[0]?.type.kind === "entity";
      const params = op.params.map((p) => `${escapeTsIdent(p.name)}: ${tsParamType(p.type)}`);
      // The parsed shape and the declared return move together: whichever
      // schema the body is parsed against is the one the signature names.
      const parseSchema = createName ?? pagedName ?? schemaName;
      const returns = createName
        ? `z.infer<typeof ${createName}>`
        : pagedName
          ? `z.infer<typeof ${pagedName}>`
          : schemaName
            ? `z.infer<typeof ${schemaName}>${absentAgg ? " | null" : ""}${coll ? "[]" : ""}`
            : "void";
      const query = op.params.filter((p) => p.location === "query");

      out.push(
        `export async function ${b.resource.name}$${op.id}(${params.join(", ")}): Promise<${returns}> {`,
      );
      out.push(`  const url = joinUrl(${b.resource.name}BaseUrl, ${pathExpr(op)});`);
      for (const q of query) {
        out.push(
          `  if (${escapeTsIdent(q.name)} !== undefined) url.searchParams.set(${JSON.stringify(q.name)}, String(${escapeTsIdent(q.name)}));`,
        );
      }
      const forward = apiCallPrincipal(b.server) === "forward-caller";
      // Every call takes its position under the body's effect key; a call that
      // changes something sends the key, so the callee answers it once.
      const keyed = idempotentMethod(op.method);
      const step = JSON.stringify(apiCallStepName(b.resource.name, op.id));
      out.push(keyed ? `  const key = nextEffectKey(${step});` : `  nextEffectKey(${step});`);
      out.push(
        `  const res = await ${T.upstreamCall}(${JSON.stringify(b.resource.name)}, ${JSON.stringify(op.id)}, (signal) => remoteFetch(url, {`,
      );
      out.push(`    method: ${JSON.stringify(op.method.toUpperCase())},`);
      if (bodyParams.length > 0) {
        const payload = wholeShapeBody
          ? escapeTsIdent(bodyParams[0]?.name ?? "body")
          : // Shorthand keeps the wire key; an escaped binding spells it out.
            `{ ${bodyParams.map((p) => (escapeTsIdent(p.name) === p.name ? p.name : `${p.name}: ${escapeTsIdent(p.name)}`)).join(", ")} }`;
        out.push(
          `    headers: { ${forward ? "...callerCredentialHeaders(), " : ""}${keyed ? "...keyHeader(key), " : ""}"content-type": "application/json" },`,
        );
        out.push(`    body: JSON.stringify(${payload}),`);
      } else if (forward || keyed) {
        out.push(
          `    headers: { ${[forward ? "...callerCredentialHeaders()" : "", keyed ? "...keyHeader(key)" : ""].filter(Boolean).join(", ")} },`,
        );
      }
      out.push(`    signal,`, `  }));`);
      if (absentAgg) {
        // The absent variant is a VALUE, not a failure: `match o { Order x =>
        // …, else => … }` narrows on presence.  Every OTHER non-2xx is still a
        // real error.
        out.push(`  if (res.status === 404) return null;`);
      }
      out.push(
        `  if (!res.ok) {`,
        `    ${T.requestLog}().error({ event: "port_call_failed", port: ${JSON.stringify(b.resource.name)}, op: ${JSON.stringify(op.id)}, error: \`status \${res.status}\` });`,
        `    throw new RemoteCallError(${JSON.stringify(b.resource.name)}, ${JSON.stringify(op.id)}, res.status, ${step});`,
        `  }`,
      );
      if (parseSchema) {
        // Parse at the boundary: the callee's wire shape is a contract, and a
        // violation should fail here, not three frames deeper on a field read.
        // A bare-array find is wrapped at the parse site rather than given its
        // own named schema — there is no envelope to name.
        const expr =
          !createName && coll?.carrier === "array"
            ? `z.array(${parseSchema})`
            : (parseSchema as string);
        out.push(`  return ${expr}.parse(JSON.parse(res.text));`);
      }
      out.push(`}`);
      out.push(``);
    }
  }
  // The project's one money reader, shared with its own routes (`lib/schemas`).
  if (emittedSchemas.has(MONEY_SCHEMA)) {
    out.splice(1, 0, `import { ${MONEY_SCHEMA} } from "../lib/schemas";`);
  }
  return out;
}

/** The effect key of each call a workflow body makes (`src/ir/plan/effect-key.ts`):
 *  the body runs under a base, and each call takes the next position under it.
 *  A call outside any body carries no key.  `remoteFetch` retries per the one
 *  retry policy, with the same key. */
function effectKeyScope(): string[] {
  const retry = remoteCallRetry();
  const sep = EFFECT_KEY_SEPARATOR;
  return [
    `/** The effect-key base of the running workflow body and the position of its next call. */`,
    `const effectScope = new ${ref(tsNamed("node:async_hooks", "AsyncLocalStorage"))}<{ base: string; position: number }>();`,
    ``,
    `/** Run \`body\` with its api calls keyed under \`base\`, the first taking \`position\`. */`,
    `export function withEffectKeys<T>(base: string, body: () => Promise<T>, position = 0): Promise<T> {`,
    `  return effectScope.run({ base, position }, body);`,
    `}`,
    ``,
    `/** Key the api calls of the running body, from here on, under \`base\`. */`,
    `export function beginEffectKeys(base: string, position = 0): void {`,
    `  effectScope.enterWith({ base, position });`,
    `}`,
    ``,
    `/** The position the next call of the running body takes. */`,
    `export function effectPosition(): number {`,
    `  return effectScope.getStore()?.position ?? 0;`,
    `}`,
    ``,
    `function nextEffectKey(step: string): string | undefined {`,
    `  const scope = effectScope.getStore();`,
    `  if (scope === undefined) return undefined;`,
    `  const key = scope.base + ${JSON.stringify(sep)} + step + ${JSON.stringify(sep)} + scope.position;`,
    `  scope.position += 1;`,
    `  return key;`,
    `}`,
    ``,
    `function keyHeader(key: string | undefined): Record<string, string> {`,
    `  return key === undefined ? {} : { ${JSON.stringify(EFFECT_KEY_HEADER)}: key };`,
    `}`,
    ``,
    `const RETRIED_STATUSES: ReadonlySet<number> = new ${jsGlobal("Set")}(${JSON.stringify(retry.statuses)});`,
    ``,
    `/** True for an answer tried again with the same key. */`,
    `function retried(status: number): boolean {`,
    `  return ${retry.serverErrors ? "status >= 500 || " : ""}RETRIED_STATUSES.has(status);`,
    `}`,
    ``,
    `/** The wait before attempt \`attempt\` + 1: the one retry policy's backoff. */`,
    `function retryBackoffMs(attempt: number): number {`,
    `  return Math.min(${OUTBOX_RELAY.intervalMs} * 2 ** Math.min(attempt - 1, ${OUTBOX_RELAY.maxBackoffDoublings}), ${OUTBOX_RELAY.maxBackoffMs});`,
    `}`,
    ``,
    `/** One call, tried up to ${OUTBOX_RELAY.maxAttempts} times with the same request: a network error${retry.serverErrors ? ", a 5xx" : ""}${retry.statuses.length > 0 ? ` or ${retry.statuses.join(", ")}` : ""} is tried again, any other answer is final.`,
    ` *  The call's time limit covers all of it, the reading of the answer included. */`,
    `async function remoteFetch(`,
    `  url: URL,`,
    `  init: RequestInit & { signal: AbortSignal },`,
    `): Promise<{ status: number; ok: boolean; text: string }> {`,
    `  for (let attempt = 1; ; attempt += 1) {`,
    `    const last = attempt >= ${OUTBOX_RELAY.maxAttempts};`,
    `    let res: Response;`,
    `    try {`,
    `      res = await fetch(url, init);`,
    `    } catch (err) {`,
    `      if (last || init.signal.aborted || !${retry.networkErrors}) throw err;`,
    `      await new Promise((r) => setTimeout(r, retryBackoffMs(attempt)));`,
    `      continue;`,
    `    }`,
    `    if (last || !retried(res.status))`,
    `      return { status: res.status, ok: res.ok, text: await res.text() };`,
    `    await res.body?.cancel();`,
    `    await new Promise((r) => setTimeout(r, retryBackoffMs(attempt)));`,
    `  }`,
    `}`,
    ``,
  ];
}

/** The per-request capture of the caller's credential: the bearer token the
 *  auth middleware accepted (an `Authorization` header, or the HttpOnly
 *  `session` cookie the sign-in sets), plus the requested operating-tenant switch
 *  (and, when the system records access, its reason) so the callee re-runs its
 *  own switch gate.  Read back by every call to a callee that
 *  requires auth. */
function callerCredentialCapture(forwardsReason: boolean): string[] {
  return [
    `const callerCredential = new ${ref(tsNamed("node:async_hooks", "AsyncLocalStorage"))}<Record<string, string>>();`,
    ``,
    `/** Captures the inbound caller's credential for the in-system calls this`,
    ` *  request makes.  Mounted after the auth middleware. */`,
    `export const forwardCallerCredential = ${ref(tsNamed("hono/factory", "createMiddleware"))}(async (c, next) => {`,
    `  const headers: Record<string, string> = {};`,
    `  const authorization = c.req.header("authorization");`,
    `  const session = authorization ? null : ${T.sessionToken}(c.req.header("cookie"));`,
    `  if (authorization) headers.authorization = authorization;`,
    "  else if (session) headers.authorization = `Bearer ${session}`;",
    `  const tenantContext = c.req.header("${CURRENT_TENANT_HEADER}");`,
    `  if (tenantContext) headers["${CURRENT_TENANT_HEADER}"] = tenantContext;`,
    ...(forwardsReason
      ? [
          `  const accessReason = c.req.header("${ACCESS_REASON_HEADER}");`,
          `  if (accessReason) headers["${ACCESS_REASON_HEADER}"] = accessReason;`,
        ]
      : []),
    `  await callerCredential.run(headers, next);`,
    `});`,
    ``,
    `function callerCredentialHeaders(): Record<string, string> {`,
    `  return callerCredential.getStore() ?? {};`,
    `}`,
    ``,
  ];
}
