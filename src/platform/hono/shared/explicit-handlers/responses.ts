// What a route declares and answers: the response schemas of a handler's result,
// the reply table and the success answer.

import { authModule } from "../../../../generator/typescript/layout.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type { EnrichedBoundedContextIR, RouteIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../../../../ir/types/wire-types.js";
import { normalizeHandlerReturn } from "../../../../ir/util/handler-contracts.js";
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

/** The workflow instance read a handler returns, if it returns one. */
export function returnedInstanceRead(
  h: Handler,
): Extract<Handler["statements"][number], { kind: "instance-let" }> | undefined {
  return h.statements.find(
    (st): st is Extract<typeof st, { kind: "instance-let" }> =>
      st.kind === "instance-let" && h.returnValue?.kind === "ref" && h.returnValue.name === st.name,
  );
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

/** The `replyWith` spec of a reply plan, as a literal. */
export function replySpecLiteral(
  plan: RouteReplyPlan,
  redirect: readonly string[] | undefined,
): string {
  const parts: string[] = [];
  if (plan.rawBody)
    parts.push(
      `raw: { field: ${JSON.stringify(plan.rawBody.field)}, mediaType: ${JSON.stringify(plan.rawBody.mediaType)}, bytes: ${plan.rawBody.bytes} }`,
    );
  parts.push(
    `headers: [${plan.headers.map((hd) => `[${JSON.stringify(hd.field)}, ${JSON.stringify(hd.header.toLowerCase())}]`).join(", ")}]`,
  );
  if (plan.attachment) parts.push(`attachment: ${JSON.stringify(plan.attachment)}`);
  if (redirect) parts.push(`redirect: { origins: ${JSON.stringify(redirect)} }`);
  return `{ ${parts.join(", ")} }`;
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
