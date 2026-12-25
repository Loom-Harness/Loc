// What a route declares and answers: the response schemas of a handler's result,
// the reply table and the success answer.

import { nullishZod } from "../../../../generator/typescript/codec-spelling.js";
import { authModule } from "../../../../generator/typescript/layout.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type { EnrichedBoundedContextIR, RouteIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../../../../ir/types/wire-types.js";
import {
  entityForResponse,
  normalizeHandlerReturn,
} from "../../../../ir/util/handler-contracts.js";
import { type RouteReplyPlan, routedErrorStatuses } from "../../../../ir/util/routed-handler.js";
import {
  reasonPhrase,
  successPhrase,
  wireStatus,
  wireTitle,
} from "../../../../ir/util/wire-policy.js";
import { MASK_USER } from "../handler-answer.js";
import { zodForResponse } from "../routes-builder.js";
import { pathParamZod } from "./request.js";
import type { Handler } from "./shared.js";

/** The principal a masked answer is redacted for, bound where the body runs: read
 *  off the request in a route, the entry's own `currentUser` in a dispatch. */
export function maskBind(masked: boolean, host: "route" | "dispatch"): string[] {
  if (!masked) return [];
  const user =
    host === "dispatch"
      ? "currentUser"
      : `(__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`;
  return [`    const ${MASK_USER} = ${user} ?? null;`];
}

/** The wire schema and TypeScript type of a handler result whose wire value is
 *  its in-memory value: a plain scalar, or a payload record of plain scalars
 *  (`CanResult { allowed }`).  Money and datetime encode on the wire, so they
 *  are not plain.  Undefined for any other result. */
function scalarWire(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: string } | undefined {
  if (t?.kind === "primitive") {
    switch (t.name) {
      case "string":
      case "guid":
        return { schema: zodForResponse(t, false), ts: "string" };
      case "int":
      case "long":
        return { schema: zodForResponse(t, false), ts: "number" };
      case "bool":
        return { schema: zodForResponse(t, false), ts: "boolean" };
      default:
        return undefined;
    }
  }
  if (t?.kind !== "entity" || t.declKind !== "payload") return undefined;
  const rec = ctx.payloads.find((p) => p.name === t.name && !p.variants);
  if (!rec || rec.fields.length === 0) return undefined;
  const fields = rec.fields.map((f) => ({
    name: f.name,
    wire: f.optional ? undefined : scalarWire(f.type, ctx),
  }));
  if (fields.some((f) => !f.wire)) return undefined;
  return {
    schema: `z.object({ ${fields.map((f) => `${f.name}: ${f.wire!.schema}`).join(", ")} })`,
    ts: `{ ${fields.map((f) => `${f.name}: ${f.wire!.ts}`).join("; ")} }`,
  };
}

/** The response schema of a handler result made of declared records: the fields
 *  of a `payload` / `response` record, and lists and options of them.  The body
 *  answers the value as JSON spells it, which is what the schema names, so the
 *  answer is cast past its in-memory type (`never`).  Undefined for a result
 *  holding an aggregate, a projection row, a union or raw bytes: those answer
 *  through their own projections. */
function recordAnswer(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: "never" } | undefined {
  const as = (schema: string | undefined) =>
    schema === undefined ? undefined : { schema, ts: "never" as const };
  if (!t) return undefined;
  switch (t.kind) {
    case "optional": {
      const inner = recordAnswer(t.inner, ctx);
      return as(inner && nullishZod(inner.schema));
    }
    case "array": {
      const inner = recordAnswer(t.element, ctx);
      return as(inner && `z.array(${inner.schema})`);
    }
    case "id":
    case "enum":
    case "valueobject":
      return as(zodForResponse(t, false));
    case "primitive":
      return t.name === "bytes" ? undefined : as(zodForResponse(t, false));
    case "entity": {
      if (t.declKind !== "payload" && t.declKind !== "response") return undefined;
      const rec = ctx.payloads.find((p) => p.name === t.name && !p.variants);
      if (!rec || rec.fields.length === 0 || entityForResponse(rec.name, ctx)) return undefined;
      const fields: string[] = [];
      for (const f of rec.fields) {
        const wire = recordAnswer(f.type, ctx);
        if (!wire) return undefined;
        const zod =
          f.optional && f.type.kind !== "optional" ? nullishZod(wire.schema) : wire.schema;
        fields.push(`${f.name}: ${zod}`);
      }
      return as(`z.object({ ${fields.join(", ")} })`);
    }
    case "union":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return undefined;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** The workflow instance read a handler returns, if it returns one. */
export function returnedInstanceRead(
  h: Handler,
): Extract<Handler["statements"][number], { kind: "instance-let" }> | undefined {
  return h.statements.find(
    (st): st is Extract<typeof st, { kind: "instance-let" }> =>
      st.kind === "instance-let" && h.returnValue?.kind === "ref" && h.returnValue.name === st.name,
  );
}

/** The schema and cast of a handler's own-spelled answer: a plain scalar or
 *  record of them as it is, any other record through `recordAnswer`.  A
 *  workflow instance read answers the instance schema instead. */
export function declaredAnswer(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: string } | undefined {
  if (h.extern || !h.returnValue || !h.returnType) return undefined;
  const scalar = scalarWire(h.returnType, ctx);
  if (scalar) return scalar;
  if (returnedInstanceRead(h)) return undefined;
  let t: TypeIR = h.returnType;
  while (t.kind === "array" || t.kind === "optional") t = t.kind === "array" ? t.element : t.inner;
  return t.kind === "entity" ? recordAnswer(h.returnType, ctx) : undefined;
}

/** The aggregate a handler's return resolves to, and whether it is a collection.
 *  A declared `<Agg>Response` return is the entity it projects (a scaffolded read
 *  declares the response record; its body returns the domain entity), so the
 *  hand-written `: Order` and the scaffolded `: OrderResponse` answer alike.
 *  Undefined for an id, a scalar or no return. */
export function returnEntity(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { agg: string; isCollection: boolean; respName: string } | undefined {
  const norm = normalizeHandlerReturn(h.returnType, ctx);
  // An expected-failure union projects arm by arm (`entryHandlerBody`).
  if (!norm || norm.kind === "union") return undefined;
  const info = wireTypeInfo(norm, "response");
  if (info.refKind !== "entity") return undefined;
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning
    ? { agg: owning.name, isCollection: info.isCollection, respName: `${info.base}Response` }
    : undefined;
}

/** The part or aggregate entities a response-side type names, each with the
 *  aggregate that owns it: the `<Entity>Response` schemas `zodForResponseInner`
 *  spells for it (through nullables, collections and provenance carriers). */
export function responseEntityOwners(
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
): Array<{ agg: string; respName: string }> {
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return responseEntityOwners(peelNullable(t), ctx);
  if (info.isCollection) return responseEntityOwners(peelCollection(t), ctx);
  if (info.refKind === "provenanced") return responseEntityOwners(info.carried!, ctx);
  if (info.refKind !== "entity") return [];
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning ? [{ agg: owning.name, respName: `${info.base}Response` }] : [];
}

/** The `<Agg> paged` return of a paged handler whose carrier is an aggregate or
 *  part entity: the one shape whose `<Carrier>Paged` schema the api file can
 *  name (its items are the entity's `<Entity>Response`).  An event stream
 *  keeps the loose 200 body, and a history page names the audit module's. */
export function entityPagedReturn(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { arg: TypeIR; name: string } | undefined {
  const paged = h.returnType ? pagedReturn(h.returnType) : null;
  return paged && responseEntityOwners(paged.arg, ctx).length > 0 ? paged : undefined;
}

/** The declared non-2xx `responses:` lines of a routed route — the shared
 *  `routedErrorStatuses` set (415 exactly where the `requireJsonContentType`
 *  guard is emitted, 422 wherever a request part is zod-validated through the
 *  `defaultHook`), each a ProblemDetails body.  The not-found rung is titled
 *  as its runtime arm titles it. */
export function routedProblemResponseLines(
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const notFound = wireStatus("not-found", ctx.structuralErrorStatuses);
  return routedErrorStatuses(route, h, ctx).map((s) => {
    const description =
      s === notFound ? wireTitle("not-found", ctx.structuralErrorStatuses) : reasonPhrase(s);
    return `      ${s}: { description: ${JSON.stringify(description)}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`;
  });
}

/** The kit's reply writer of a plan (`platform/reply.ts`), and what it is told, as a
 *  literal.  `redirect`: the origins a Location may name, on a redirect. */
export interface ReplyWriter {
  readonly fn: "answerReply" | "answerReplyBody" | "answerReplyRedirect";
  readonly spec: string;
}

export function replyWriter(
  plan: RouteReplyPlan,
  redirect: readonly string[] | undefined,
): ReplyWriter {
  const laid = [
    `headers: [${plan.headers.map((hd) => `[${JSON.stringify(hd.field)}, ${JSON.stringify(hd.header.toLowerCase())}]`).join(", ")}]`,
    ...(plan.attachment ? [`attachment: ${JSON.stringify(plan.attachment)}`] : []),
  ];
  const spec = (own: readonly string[]): string => `{ ${[...own, ...laid].join(", ")} }`;
  if (redirect)
    return { fn: "answerReplyRedirect", spec: spec([`origins: ${JSON.stringify(redirect)}`]) };
  if (plan.rawBody) {
    const { field, mediaType, bytes } = plan.rawBody;
    return {
      fn: "answerReplyBody",
      spec: spec([
        `field: ${JSON.stringify(field)}`,
        `mediaType: ${JSON.stringify(mediaType)}`,
        `bytes: ${bytes}`,
      ]),
    };
  }
  return { fn: "answerReply", spec: spec([]) };
}

/** The success response a reply plan declares: the raw body's media type, or
 *  the JSON of the fields it leaves, and its headers. */
export function replyResponseZod(
  plan: RouteReplyPlan,
  status: number,
  ctx: EnrichedBoundedContextIR,
): string {
  const parts = [`description: ${JSON.stringify(successPhrase(status))}`];
  const headers = plan.headers.map(
    (hd) => `${JSON.stringify(hd.header)}: ${pathParamZod(hd.type, ctx)}`,
  );
  if (plan.attachment) headers.push(`"Content-Disposition": z.string()`);
  if (headers.length > 0) parts.push(`headers: z.object({ ${headers.join(", ")} })`);
  if (plan.rawBody)
    parts.push(
      `content: { ${JSON.stringify(plan.rawBody.mediaType)}: { schema: ${plan.rawBody.bytes ? `z.string().openapi({ format: "binary" })` : "z.string()"} } }`,
    );
  else if (plan.jsonFields.length > 0)
    parts.push(
      `content: { "application/json": { schema: z.object({ ${plan.jsonFields.map((f) => `${f.name}: ${zodForResponse(f.type, !!f.optional || f.type.kind === "optional")}`).join(", ")} }) } }`,
    );
  return `{ ${parts.join(", ")} }`;
}

/** Whether a route's 200/201 body is a JSON object (`wire_out` logs its keys;
 *  an array or a scalar has none worth logging). */
export function answersObject(h: Handler, body: string): boolean {
  if (body === "id-object") return true;
  const t = h.returnType?.kind === "optional" ? h.returnType.inner : h.returnType;
  return t?.kind === "entity";
}
