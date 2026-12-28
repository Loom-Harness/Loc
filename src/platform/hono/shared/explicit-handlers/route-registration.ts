// The request half of a route: its slots, the `createRoute` config that declares
// them, and the lines that bind each to a local of the handler body.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../../generator/_obs/render-hono.js";
import { requestComponentNamer } from "../../../../generator/_openapi/request-component-names.js";
import { camelId, DOMAIN_NAMES, opHandler } from "../../../../generator/_symbols/plan.js";
import { routesModule } from "../../../../generator/typescript/layout.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { commandHandlerKey } from "../../../../ir/plan/effect-key.js";
import { type HatchHost, handlerHatch } from "../../../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  bodyPorts,
  handlerNeedsCurrentUser,
  handlerScope,
} from "../../../../ir/plan/index.js";
import { handlerPatchedTypes, routedRequestSlot } from "../../../../ir/plan/request-slot.js";
import {
  serverDefaultedFields,
  serverDefaultsReadPrincipal,
} from "../../../../ir/plan/server-default.js";
import type {
  ApiIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
} from "../../../../ir/types/loom-ir.js";
import { bytesType } from "../../../../ir/util/bytes-type.js";
import { requestRecordFor } from "../../../../ir/util/handler-contracts.js";
import { bodyCreatesNeedCurrentUser } from "../../../../ir/util/op-gates.js";
import { writtenPageControls } from "../../../../ir/util/paged-run.js";
import {
  claimsDerivedCreate,
  type RoutedParamSource,
  routedParamSource,
  routedWireName,
  routeFormBody,
} from "../../../../ir/util/routed-handler.js";
import { PAGING_WIRE } from "../../../../util/paging-controls.js";
import { commandMiddlewareLines } from "../command-entry.js";
import { requestKeyBase } from "../effect-key-builder.js";
import { bodyZod } from "../record-body.js";
import { serverDefaultCoalesce, wireToDomainExpr } from "../routes-builder.js";
import {
  IDENT,
  type Materialised,
  pageControlZod,
  pathParamZod,
  queryParamZod,
  wireKey,
} from "./request.js";
import { type RouteAnswers, routeResponses } from "./route-answers.js";
import { CURRENT_USER_BIND, type Handler, handlerEntryKey, handlerUserBind } from "./shared.js";

/** One wire slot of a route: a scalar param, or a field of a request record.
 *  `wire` is the name its binding gives it (`routedWireName`), else its own.
 *  `defaulted`: the record field declares a default the door fills, so the
 *  wire may leave the value out. */
export interface Slot {
  readonly name: string;
  readonly type: TypeIR;
  readonly source: RoutedParamSource;
  readonly wire: string;
  readonly defaulted: boolean;
  /** A paging control of a hand-written page (`writtenPageControls`): its own
   *  schema bounds and defaults it. */
  readonly control?: true;
}

/** What a route reads off its request. */
export interface RouteRequest {
  readonly pathSlots: readonly Slot[];
  readonly querySlots: readonly Slot[];
  readonly bodySlots: readonly Slot[];
  readonly headerSlots: readonly Slot[];
  readonly formSlots: readonly Slot[];
  readonly rawBodySlot: Slot | undefined;
  readonly formBody: ReturnType<typeof routeFormBody>;
  readonly materialised: readonly Materialised[];
  /** The derived router's request component the body names, as a reference to
   *  the routes file that declares it. */
  readonly component: string | undefined;
  readonly patchedTypes: ReturnType<typeof handlerPatchedTypes>;
  /** A parameterless command answering the derived create's media-type contract. */
  readonly bodylessCommand: boolean;
}

const mayBeAbsent = (slot: Slot): boolean => slot.defaulted && slot.type.kind !== "optional";
const absentZod = (slot: Slot, zod: string): string =>
  mayBeAbsent(slot) ? `${zod}.optional()` : zod;
/** The type a query slot is parsed and published as: a defaulted one is not
 *  a required parameter (`requiredParam`). */
const slotType = (slot: Slot): TypeIR =>
  mayBeAbsent(slot) ? { kind: "optional", inner: slot.type } : slot.type;
/** The header a header slot reads, lower-cased as hono's validator keys it. */
const headerKey = (slot: Slot): string => slot.wire.toLowerCase();

/** The slots of a route and the handler params they build. */
export function bindRouteRequest(at: {
  readonly route: RouteIR;
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
}): RouteRequest {
  const { route, h, ctx } = at;
  // Classify each handler param: a path-bound id/scalar (name in a `{token}`),
  // a `command`/`query` request RECORD (`cmd`/`query` — the body/query-string
  // deserialises into the payload's DTO; the body reads `cmd.<field>`), or a
  // legacy scalar body param.  A record's fields bind from the SAME request
  // location an equivalent flat param would (path if the field name is a route
  // token, else the query string on a bodyless method, else the body), so the
  // wire is unchanged.  The location is `routedParamSource`'s — the rule the
  // e2e surface and every other backend read too.
  const bodySlots: Slot[] = [];
  const pathSlots: Slot[] = [];
  const querySlots: Slot[] = [];
  // A `send` route's binding block reads a field off a header, the raw body,
  // or a form field or multipart part.
  const headerSlots: Slot[] = [];
  const formSlots: Slot[] = [];
  let rawBodySlot: Slot | undefined;
  const formBody = routeFormBody(route);
  const addSlot = (name: string, type: TypeIR, defaulted = false): void => {
    const source = routedParamSource(name, route, false);
    const slot = { name, type, source, wire: routedWireName(name, route) ?? name, defaulted };
    if (source === "raw-body") rawBodySlot = slot;
    else if (source === "header") headerSlots.push(slot);
    else if (source === "form" || source === "part") formSlots.push(slot);
    else (source === "path" ? pathSlots : source === "query" ? querySlots : bodySlots).push(slot);
  };
  const materialised: Materialised[] = [];
  // The derived request this route carries (`routedRequestSlot`): the route
  // names the derived router's component instead of spelling an anonymous
  // schema, so the two answer alike, and a merge patch (RS-47) leaves an absent
  // field `undefined` for the handler to fill from the stored row.
  const request = routedRequestSlot(ctx, route, h);
  let component: RouteRequest["component"];
  let namedBody: string | undefined;
  if (request) {
    const { slot } = request;
    namedBody = requestComponentNamer(ctx)(
      slot.kind === "create"
        ? { kind: "create", aggregate: slot.aggregate.name }
        : { kind: "operation", aggregate: slot.aggregate.name, operation: slot.operation!.name },
    );
    component = ref(tsNamed(routesModule(slot.aggregate.name), namedBody));
  }
  const patchedTypes = handlerPatchedTypes(ctx, h);
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) {
      const typeOfField = (f: { name: string; type: TypeIR }): TypeIR =>
        patchedTypes.get(f.name) ?? f.type;
      // The derived request's own schema applies its constant defaults
      // (`.default(…)`), so there the door fills only the server-sourced ones.
      const serverSourced = new Set(serverDefaultedFields(rec.fields).map((f) => f.name));
      const atDoor = (name: string): boolean =>
        serverSourced.has(name) ||
        namedBody === undefined ||
        routedParamSource(name, route, false) !== "body";
      const doorDefaults = new Map(
        rec.fields.flatMap((f) => (f.default && atDoor(f.name) ? [[f.name, f.default]] : [])),
      );
      for (const f of rec.fields) addSlot(f.name, typeOfField(f), doorDefaults.has(f.name));
      materialised.push({
        kind: "record",
        name: p.name,
        fields: rec.fields.map((f) => ({
          field: f.name,
          type: typeOfField(f),
          // A field the handler applies as a merge patch may be absent: the
          // record type says so whichever route (or the bus) builds it.
          patched: patchedTypes.has(f.name),
          default: doorDefaults.get(f.name),
        })),
        readsPrincipal: serverDefaultsReadPrincipal(rec.fields),
      });
    } else {
      addSlot(p.name, p.type);
      materialised.push({ kind: "scalar", name: p.name });
    }
  }
  const controls = writtenPageControls(h, ctx);
  for (const { name, type } of controls)
    querySlots.push({
      name,
      type,
      source: "query",
      wire: PAGING_WIRE[name],
      defaulted: false,
      control: true,
    });
  const paged = materialised.length === 1 ? materialised[0] : undefined;
  if (paged?.kind === "record")
    paged.fields.push(...controls.map((c) => ({ field: c.name, type: c.type })));
  else materialised.push(...controls.map((c) => ({ kind: "scalar" as const, name: c.name })));
  // A parameterless command that takes over the derived create slot answers
  // that route's media-type contract: an optional JSON body, and a foreign
  // Content-Type refused with the declared 415.  Any other parameterless command
  // reads no body and accepts any request.
  const bodylessCommand = !h.extern && bodySlots.length === 0 && claimsDerivedCreate(route, ctx);
  return {
    pathSlots,
    querySlots,
    bodySlots,
    headerSlots,
    formSlots,
    rawBodySlot,
    formBody,
    materialised,
    component,
    patchedTypes,
    bodylessCommand,
  };
}

/** `serve(app, createRoute({ … }), async (__c) => {` — the route's document
 *  and the opening of its handler. */
export function routeRegistration(at: {
  readonly api: Pick<ApiIR, "name" | "routeStatuses">;
  readonly route: RouteIR;
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly tenancyHost: HatchHost["sys"] | undefined;
  readonly request: RouteRequest;
  readonly answers: RouteAnswers;
  /** What the body may do outside its transaction (`outsideEffects`). */
  readonly effects: readonly string[];
  /** The route counts its caller (`rateLimited`) before it writes. */
  readonly counts: boolean;
  /** It waits for another service outside a transaction (`callsOutside`). */
  readonly waits: boolean;
}): string[] {
  const { api, route, h, ctx, tenancyHost, request, answers, effects, counts, waits } = at;
  const { pathSlots, querySlots, bodySlots, headerSlots, formSlots, rawBodySlot, formBody } =
    request;
  const { patchedTypes, bodylessCommand } = request;
  const method = route.method.toLowerCase();
  const out: string[] = [];
  out.push(`${T.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${api.name}"],`);
  // The bare lower-first handler name — the operationId .NET (action name),
  // python (`operation_id=`) and java (method name) publish for the same route,
  // which the 5-way OpenAPI parity gate compares exactly.
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  const routeRole = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  out.push(
    ...commandMiddlewareLines(
      ctx,
      handlerEntryKey(h, ctx),
      "    ",
      bodyIsolation(handlerScope(h, routeRole), ctx, tenancyHost).level,
      effects,
      counts,
      waits,
    ),
  );
  const reqParts: string[] = [];
  if (pathSlots.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathSlots.map((s) => `${wireKey(s.wire)}: ${pathParamZod(s.type, ctx)}`).join(", ")} })`,
    );
  }
  if (querySlots.length > 0) {
    reqParts.push(
      `query: z.object({ ${querySlots.map((s) => `${wireKey(s.wire)}: ${s.control ? pageControlZod(s.wire) : queryParamZod(slotType(s), ctx)}`).join(", ")} })`,
    );
  }
  if (headerSlots.length > 0) {
    reqParts.push(
      `headers: z.object({ ${headerSlots.map((s) => `${JSON.stringify(headerKey(s))}: ${absentZod(s, `z.string()${s.type.kind === "optional" ? ".optional()" : ""}`)}`).join(", ")} })`,
    );
  }
  if (formBody) {
    // A form field is text, parsed as a query value is; a `bytes` part is a
    // file, a `string` part its text.
    const media =
      formBody === "multipart" ? "multipart/form-data" : "application/x-www-form-urlencoded";
    const fieldZod = (s: Slot): string =>
      s.source === "part" && bytesType(s.type.kind === "optional" ? s.type.inner : s.type)
        ? `z.custom<File>((v) => v instanceof File).openapi({ type: "string", format: "binary" })${s.type.kind === "optional" ? ".optional()" : ""}`
        : pathParamZod(s.type, ctx);
    reqParts.push(
      `body: { content: { "${media}": { schema: z.object({ ${formSlots.map((s) => `${wireKey(s.wire)}: ${absentZod(s, fieldZod(s))}`).join(", ")} }) } }, required: true }`,
    );
  }
  if (rawBodySlot) {
    reqParts.push(
      `body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } }, required: true }`,
    );
  }
  if (bodySlots.length > 0) {
    // A field the handler passes on to a `patch(…)` update may be left out.
    const slotZod = (s: Slot): string =>
      patchedTypes.has(s.name) && s.type.kind !== "optional"
        ? `${bodyZod(s.type, ctx)}.optional()`
        : absentZod(s, bodyZod(s.type, ctx));
    const inline = `z.object({ ${bodySlots.map((s) => `${s.name}: ${slotZod(s)}`).join(", ")} })`;
    reqParts.push(
      `body: { content: { "application/json": { schema: ${request.component ?? inline} } } }`,
    );
  }
  if (bodylessCommand) {
    reqParts.push(
      `body: { content: { "application/json": { schema: z.object({}) } }, required: false }`,
    );
  }
  if (reqParts.length > 0) {
    out.push(`    request: { ${reqParts.join(", ")} },`);
  }
  out.push(...routeResponses({ route, h, ctx, answers }));
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  return out;
}

/** The lines a route's handler opens with: each request value bound to a
 *  local, and the caller when the body reads it. */
export interface RequestLocals {
  readonly lines: readonly string[];
  /** The handler param → the local that holds it. */
  readonly paramExprs: Map<string, string>;
  /** The caller is bound already, for a default the door fills. */
  readonly principalAtDoor: boolean;
}

export function requestLocals(at: {
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly request: RouteRequest;
  readonly hatchHost: HatchHost | undefined;
  /** Whether the route's caller is resolved. */
  readonly hostPrincipal: boolean;
  /** The route reaches a workflow start, which binds its own caller. */
  readonly starts: boolean;
  readonly emitTrace: boolean;
}): RequestLocals {
  const { h, ctx, request, hatchHost, hostPrincipal, starts, emitTrace } = at;
  const { pathSlots, querySlots, bodySlots, headerSlots, formSlots, rawBodySlot, formBody } =
    request;
  const { materialised, bodylessCommand } = request;
  const out: string[] = [];
  // A port effect is keyed under the request's Idempotency-Key, else this
  // execution (`PORT_EFFECT_KEY_BASES`).  A hand-written body's calls are not
  // known, so a body whose `ctx` carries ports is keyed whenever it runs.
  const keyed = h.extern
    ? (handlerHatch(h, ctx, hatchHost)?.ctx.ports.length ?? 0) > 0
    : bodyPorts(h.statements, [h.returnValue]).some((p) => p.kind === "effect");
  if (keyed)
    out.push(
      `    ${T.beginPortKeys}(${requestKeyBase("__c", commandHandlerKey(ctx.name, h.name))});`,
    );
  if (pathSlots.length > 0) out.push(`    const params = __c.req.valid("param");`);
  if (formBody) out.push(`    const __form = __c.req.valid("form");`);
  if (querySlots.length > 0) out.push(`    const __query = __c.req.valid("query");`);
  if (headerSlots.length > 0) out.push(`    const __headers = __c.req.valid("header");`);
  if (rawBodySlot)
    out.push(
      `    const __rawBody = await ${T.readRawBody}(__c, ${bytesType(rawBodySlot.type)?.max ?? 0});`,
    );
  if (bodySlots.length > 0) {
    // A foreign Content-Type SKIPS hono's zod body validator (schemathesis F1).
    out.push(`    ${T.requireJsonContentType}(__c);`);
    out.push(`    const __body = __c.req.valid("json");`);
    if (emitTrace) {
      // Keys only: a dev trace stream must not carry request values.
      out.push(
        `    ${renderHonoLogCall("wireIn", "keys: Object.keys(__body as Record<string, unknown>)", "__c")}`,
      );
    }
  } else if (bodylessCommand) {
    out.push(`    ${T.requireJsonContentType}(__c);`);
  }
  // Bind each handler param to a local (path/body scalar → one wire-coerced
  // local; record → an object literal of wire-coerced fields), so every param
  // `ref` / `cmd.<field>` in the body renders against a local in scope.
  const paramExprs = new Map<string, string>();
  const slotOf = new Map(
    [
      ...pathSlots,
      ...querySlots,
      ...bodySlots,
      ...headerSlots,
      ...formSlots,
      ...(rawBodySlot ? [rawBodySlot] : []),
    ].map((sl) => [sl.name, sl]),
  );
  const wireSrc = (name: string): string => {
    const slot = slotOf.get(name)!;
    const at = IDENT.test(slot.wire) ? `.${slot.wire}` : `[${JSON.stringify(slot.wire)}]`;
    switch (slot.source) {
      case "raw-body":
        return "__rawBody";
      case "header":
        return `__headers[${JSON.stringify(headerKey(slot))}]`;
      case "path":
        return `params${at}`;
      case "query":
        return `__query${at}`;
      case "form":
      case "part":
        return `__form${at}`;
      default:
        return `__body.${name}`;
    }
  };
  // The raw body is already the field's bytes and a `bytes` part is read
  // from its file, up to the field's maximum; every other value is decoded
  // from its wire form.
  const toDomain = (name: string, type: TypeIR): string => {
    const slot = slotOf.get(name)!;
    if (slot.source === "raw-body") return wireSrc(name);
    const bytes = bytesType(type.kind === "optional" ? type.inner : type);
    if (slot.source === "part" && bytes)
      return type.kind === "optional"
        ? `(${wireSrc(name)} == null ? null : await ${T.readPart}(${wireSrc(name)}, ${bytes.max}))`
        : `await ${T.readPart}(${wireSrc(name)}, ${bytes.max})`;
    return wireToDomainExpr(wireSrc(name), type, ctx, true);
  };
  // A server-sourced default (`now()` / `currentUser.*`) is filled HERE, where
  // the record is built: the request door, as on the derived create route.  A
  // `currentUser.*` default reads the principal, so it is bound first.
  const principalAtDoor = materialised.some((m) => m.kind === "record" && m.readsPrincipal);
  if (principalAtDoor) out.push(CURRENT_USER_BIND);
  for (const m of materialised) {
    if (m.kind === "scalar") {
      const { type } = slotOf.get(m.name)!;
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = ${toDomain(m.name, type)};`);
    } else {
      // A merge-patch field the body leaves out stays `undefined`: the
      // handler reads that as "keep the stored value".
      const fields = m.fields
        .map((f) => {
          const value = toDomain(f.field, f.type);
          if (f.patched) {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${wireSrc(f.field)} === undefined ? undefined : ${value}`;
          }
          if (f.default && slotOf.get(f.field)!.source !== "path") {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${serverDefaultCoalesce(wireSrc(f.field), value, f.default)}`;
          }
          return `${DOMAIN_NAMES.ts.field(f.field)}: ${value}`;
        })
        .join(", ");
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = { ${fields} };`);
    }
    paramExprs.set(m.name, DOMAIN_NAMES.ts.binding(m.name));
  }
  // A body that reads `currentUser` (a `requires` gate — `getHandler` splices
  // the aggregate's read gate in — or an expression) needs it bound, exactly as
  // the workflow and aggregate routes bind it.
  const passesOn = !h.extern && bodyCreatesNeedCurrentUser(h.statements, ctx);
  if (!starts && hostPrincipal && (handlerNeedsCurrentUser(h, ctx) || passesOn) && !principalAtDoor)
    out.push(handlerUserBind(h, passesOn));
  return { lines: out, paramExprs, principalAtDoor };
}
