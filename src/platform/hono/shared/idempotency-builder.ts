// The callee half of an api-call step (`src/ir/plan/effect-key.ts`): the
// idempotency-key store of a deployable another deployable calls.
//
// One middleware, mounted after the auth middleware so the caller's principal
// is known.  A mutating request with a key claims `(scope, key)` before it
// runs; the claim stores the request's hash.  The handler's answer is stored
// with the claim; a server failure (5xx) releases it, so a retry runs again.
// A repeated key replays the stored answer for the same request, answers 422
// for a different one, 403 to another caller, and 409 while the first is still
// running.  A claim
// whose request never answered (its process died) is taken over once it
// expires.

import { jsGlobal } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import {
  EFFECT_KEY_HEADER,
  IDEMPOTENCY_CLAIM_MS,
  IDEMPOTENCY_IN_FLIGHT_STATUS,
  IDEMPOTENCY_KEY_TTL_HOURS,
  IDEMPOTENCY_MISMATCH_STATUS,
  IDEMPOTENCY_OTHER_CALLER_STATUS,
  idempotentMethod,
} from "../../../ir/plan/effect-key.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";

/** A query: literal SQL chunks and the parameters between them. */
type Query = readonly (string | { readonly p: string })[];

/** The middleware module for the deployable's persistence. */
export function renderIdempotencyModule(
  persistence: "drizzle" | "mikroorm",
  tables: SystemTables,
): string {
  const t = tables.ref("idempotencyKey");
  const mikro = persistence === "mikroorm";
  // drizzle binds through its `sql` template; MikroORM's connection takes `?`
  // placeholders and a parameter list.
  const q = (parts: Query): string =>
    mikro
      ? `await db.getConnection().execute(${JSON.stringify(parts.map((x) => (typeof x === "string" ? x : "?")).join(""))}, [${parts
          .filter((x): x is { p: string } => typeof x !== "string")
          .map((x) => x.p)
          .join(", ")}])`
      : `(await db.execute(sql\`${parts.map((x) => (typeof x === "string" ? x : `\${${x.p}}`)).join("")}\`)).rows`;
  // A statement: the query run for its effect only.
  const x = (parts: Query): string =>
    mikro ? q(parts) : q(parts).replace(/^\(await (.*)\)\.rows$/s, "await $1");
  const methods = ["POST", "PUT", "PATCH", "DELETE"].filter(idempotentMethod);
  return [
    `// The request-key store: a request that carries an \`${EFFECT_KEY_HEADER}\``,
    `// header answers exactly once.  A repeat of the same request replays the first`,
    `// answer; the same key with a different request answers ${IDEMPOTENCY_MISMATCH_STATUS}, another`,
    `// caller's ${IDEMPOTENCY_OTHER_CALLER_STATUS}, and ${IDEMPOTENCY_IN_FLIGHT_STATUS} while the first request still runs.  Keys are kept`,
    `// ${IDEMPOTENCY_KEY_TTL_HOURS} hours.`,
    `import { createHash } from "node:crypto";`,
    `import type { Context } from "hono";`,
    `import { createMiddleware } from "hono/factory";`,
    ...(mikro ? [] : [`import { sql } from "drizzle-orm";`]),
    `import { frameworkProblemBody } from "${NODE_MODULES.problemDetails}";`,
    ``,
    `type Row = { request_hash: string; status: number | null; content_type: string | null; body: string | null };`,
    ``,
    `const MUTATING = new ${jsGlobal("Set")}(${JSON.stringify(methods)});`,
    ``,
    `function digest(text: string): string {`,
    `  return createHash("sha256").update(text).digest("hex");`,
    `}`,
    ``,
    `function problem(c: Context, status: number, detail: string): Response {`,
    `  return new Response(frameworkProblemBody(status, detail, c.req.path), { status, headers: { "content-type": "application/problem+json" } });`,
    `}`,
    ``,
    `// biome-ignore lint/suspicious/noExplicitAny: the database handle of either persistence`,
    `export function idempotencyKeys(db: any) {`,
    `  return createMiddleware(async (c, next) => {`,
    `    const key = c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)});`,
    `    if (!key || !MUTATING.has(c.req.method)) return next();`,
    `    const principal = (c as unknown as { get(k: "currentUser"): unknown }).get("currentUser") ?? null;`,
    `    const scope = digest(JSON.stringify(principal));`,
    `    const url = new URL(c.req.url);`,
    `    const requestHash = createHash("sha256")`,
    `      .update(c.req.method + " " + url.pathname + url.search + "\\n")`,
    `      .update(Buffer.from(await c.req.raw.clone().arrayBuffer()))`,
    `      .digest("hex");`,
    `    ${x([`delete from ${t} where created_at < now() - interval '${IDEMPOTENCY_KEY_TTL_HOURS} hours'`])};`,
    `    const taken = (${q([`select 1 from ${t} where key = `, { p: "key" }, ` and scope <> `, { p: "scope" }, ` limit 1`])}) as unknown[];`,
    `    if (taken.length > 0)`,
    `      return problem(c, ${IDEMPOTENCY_OTHER_CALLER_STATUS}, "the ${EFFECT_KEY_HEADER} belongs to another caller");`,
    `    const claimed = (${q([
      `insert into ${t} (scope, key, request_hash, locked_until) values (`,
      { p: "scope" },
      `, `,
      { p: "key" },
      `, `,
      { p: "requestHash" },
      `, now() + interval '${IDEMPOTENCY_CLAIM_MS} milliseconds') on conflict (scope, key) do update set locked_until = excluded.locked_until where ${t}.status is null and ${t}.locked_until < now() and ${t}.request_hash = excluded.request_hash returning key`,
    ])}) as unknown[];`,
    `    if (claimed.length === 0) {`,
    `      const [row] = (${q([`select request_hash, status, content_type, body from ${t} where scope = `, { p: "scope" }, ` and key = `, { p: "key" }])}) as Row[];`,
    `      if (row !== undefined && row.request_hash !== requestHash)`,
    `        return problem(c, ${IDEMPOTENCY_MISMATCH_STATUS}, "the ${EFFECT_KEY_HEADER} was used with a different request");`,
    `      if (row === undefined || row.status === null)`,
    `        return problem(c, ${IDEMPOTENCY_IN_FLIGHT_STATUS}, "a request with this ${EFFECT_KEY_HEADER} is still running");`,
    `      return new Response(row.body, { status: row.status, headers: row.content_type ? { "content-type": row.content_type } : {} });`,
    `    }`,
    `    const release = async (): Promise<void> => {`,
    `      ${x([`delete from ${t} where scope = `, { p: "scope" }, ` and key = `, { p: "key" }, ` and status is null`])};`,
    `    };`,
    `    try {`,
    `      await next();`,
    `    } catch (err) {`,
    `      await release();`,
    `      throw err;`,
    `    }`,
    `    const res = c.res;`,
    `    if (res.status >= 500) return release();`,
    `    const body = res.body === null ? null : await res.clone().text();`,
    `    const contentType = res.headers.get("content-type");`,
    `    const status = res.status;`,
    `    ${x([`update ${t} set status = `, { p: "status" }, `, content_type = `, { p: "contentType" }, `, body = `, { p: "body" }, `, locked_until = null where scope = `, { p: "scope" }, ` and key = `, { p: "key" }])};`,
    `  });`,
    `}`,
    ``,
  ].join("\n");
}
