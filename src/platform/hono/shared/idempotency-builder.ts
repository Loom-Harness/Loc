// The callee half of an api-call step (`src/ir/plan/effect-key.ts`): the
// idempotency-key store of a deployable another deployable calls.
//
// One middleware, mounted after the auth middleware so the caller's principal
// is known.  A mutating request with a key claims `(scope, key)` before it
// runs; the claim stores the request's hash.  The handler's answer is stored
// with the claim; a server failure (5xx) releases it, so a retry runs again.
// A repeated key replays the stored answer for the same request, answers 422
// for a different one, 403 to another caller, and 409 while the first is still
// running.  The running request renews its claim, so however long it takes a
// repeat waits; a claim nobody renews (its process died) is taken over once it
// expires.
//
// Two modules: the store (`platform/idempotency.store.ts`) holds every statement
// over the claims, and the middleware (`host/idempotency.ts`) decides the answer.
// The claims are platform rows: they name a caller only by digest, and no tenant
// owns them.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  EFFECT_KEY_HEADER,
  IDEMPOTENCY_CLAIM_MS,
  IDEMPOTENCY_IN_FLIGHT_STATUS,
  IDEMPOTENCY_KEY_TTL_HOURS,
  IDEMPOTENCY_MISMATCH_STATUS,
  IDEMPOTENCY_OTHER_CALLER_STATUS,
  IDEMPOTENCY_PURGE_MS,
  IDEMPOTENCY_RENEW_MS,
  idempotentMethod,
} from "../../../ir/plan/effect-key.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";

/** A query: literal SQL chunks and the parameters between them. */
type Query = readonly (string | { readonly p: string })[];

/** `platform/idempotency.store.ts`: the claims, for the deployable's persistence. */
export function renderIdempotencyStore(
  persistence: "drizzle" | "mikroorm",
  tables: SystemTables,
): string {
  const t = tables.ref("idempotencyKey");
  const mikro = persistence === "mikroorm";
  const store = (name: string): string => ref(tsNamed(NODE_MODULES.store, name));
  const storeType = (name: string): string => refType(tsNamed(NODE_MODULES.store, name));
  // drizzle binds through its `sql` template; MikroORM's connection takes `?`
  // placeholders and a parameter list.
  const rows = (parts: Query): string =>
    mikro
      ? `(await conn.getConnection().execute(${JSON.stringify(parts.map((x) => (typeof x === "string" ? x : "?")).join(""))}, [${parts
          .filter((x): x is { p: string } => typeof x !== "string")
          .map((x) => x.p)
          .join(", ")}], "all", conn.getTransactionContext())) as unknown[]`
      : `(await conn.execute(sql\`${parts.map((x) => (typeof x === "string" ? x : `\${${x.p}}`)).join("")}\`)).rows as unknown[]`;
  // A statement: the query run for its effect only.
  const run = (parts: Query): string =>
    rows(parts).replace(/^\((await .*)\)(?:\.rows)? as unknown\[\]$/s, "$1");
  const own: Query = [` where scope = `, { p: "scope" }, ` and key = `, { p: "key" }];
  return [
    `// The request keys: one row per claimed key, naming its caller by digest.  Keys`,
    `// are kept ${IDEMPOTENCY_KEY_TTL_HOURS} hours.`,
    ...(mikro ? [] : [`import { sql } from "drizzle-orm";`]),
    ``,
    `interface Row {`,
    `  request_hash: string;`,
    `  status: number | null;`,
    `  content_type: string | null;`,
    `  body: string | null;`,
    `}`,
    ``,
    `export function openRequestKeys(db: ${storeType("Db")}, _within: ${storeType("SystemScope")}) {`,
    `  const conn = ${store("sqlOf")}<${mikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    `  return {`,
    `    /** Drop every key past its time. */`,
    `    async expire(): Promise<void> {`,
    `      ${run([`delete from ${t} where created_at < now() - interval '${IDEMPOTENCY_KEY_TTL_HOURS} hours'`])};`,
    `    },`,
    `    /** Another caller holds \`key\`. */`,
    `    async heldByAnother(scope: string, key: string): Promise<boolean> {`,
    `      const taken = ${rows([`select 1 from ${t} where key = `, { p: "key" }, ` and scope <> `, { p: "scope" }, ` limit 1`])};`,
    `      return taken.length > 0;`,
    `    },`,
    `    /** Take \`key\` for this request, or take over a claim whose request died.`,
    `     *  Answers the claim's token, the time it was taken, or nothing. */`,
    `    async claim(scope: string, key: string, requestHash: string): Promise<string | undefined> {`,
    `      const claimed = ${rows([
      `insert into ${t} (scope, key, request_hash, locked_until) values (`,
      { p: "scope" },
      `, `,
      { p: "key" },
      `, `,
      { p: "requestHash" },
      `, now() + interval '${IDEMPOTENCY_CLAIM_MS} milliseconds') on conflict (scope, key) do update set locked_until = excluded.locked_until, created_at = excluded.created_at where ${t}.status is null and ${t}.locked_until < now() and ${t}.request_hash = excluded.request_hash returning created_at::text as token`,
    ])};`,
    `      return (claimed[0] as { token: string } | undefined)?.token;`,
    `    },`,
    `    /** Hold the claim for as long as its request runs. */`,
    `    async renew(scope: string, key: string, token: string): Promise<void> {`,
    `      ${run([`update ${t} set locked_until = now() + interval '${IDEMPOTENCY_CLAIM_MS} milliseconds'`, ...own, ` and status is null and created_at = `, { p: "token" }, `::timestamptz`])};`,
    `    },`,
    `    /** The claim or answer under \`key\`: \`answer\` once the request has finished. */`,
    `    async find(scope: string, key: string): Promise<{ request_hash: string; answer: ${refType(tsNamed(NODE_MODULES.wire, "StoredAnswer"))} | undefined } | undefined> {`,
    `      const found = ${rows([`select request_hash, status, content_type, body from ${t}`, ...own])};`,
    `      const row = found[0] as Row | undefined;`,
    `      return row && { request_hash: row.request_hash, answer: row.status === null ? undefined : ${ref(tsNamed(NODE_MODULES.wire, "storedAnswer"))}({ ...row, status: row.status }) };`,
    `    },`,
    `    /** Give up a claim that has no answer, so a retry runs again. */`,
    `    async release(scope: string, key: string, token: string): Promise<void> {`,
    `      ${run([`delete from ${t}`, ...own, ` and status is null and created_at = `, { p: "token" }, `::timestamptz`])};`,
    `    },`,
    `    /** Store the answer, unless the claim was taken over: then nothing changes`,
    `     *  and this answers false. */`,
    `    async answer(scope: string, key: string, token: string, status: number, contentType: string | null, body: string | null): Promise<boolean> {`,
    `      const answered = ${rows([`update ${t} set status = `, { p: "status" }, `, content_type = `, { p: "contentType" }, `, body = `, { p: "body" }, `, locked_until = null`, ...own, ` and status is null and created_at = `, { p: "token" }, `::timestamptz returning key`])};`,
    `      return answered.length > 0;`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ].join("\n");
}

/** `host/idempotency.ts`: the middleware that answers a repeated request. */
export function renderIdempotencyModule(persistence: "drizzle" | "mikroorm"): string {
  // The call that opens a transaction, and a savepoint inside one.
  const tx = persistence === "mikroorm" ? "transactional" : "transaction";
  const levelType =
    persistence === "mikroorm"
      ? refType(tsNamed("@mikro-orm/postgresql", "IsolationLevel"))
      : '"read uncommitted" | "read committed" | "repeatable read" | "serializable"';
  const levelOption = `level === undefined ? undefined : { isolationLevel: level as ${levelType} }`;
  const store = (name: string): string => ref(tsNamed(NODE_MODULES.store, name));
  const methods = ["POST", "PUT", "PATCH", "DELETE"].filter(idempotentMethod);
  const dbType =
    persistence === "mikroorm" ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  return [
    `// The request-key store: a request that carries an \`${EFFECT_KEY_HEADER}\``,
    `// header answers exactly once.  A repeat of the same request replays the first`,
    `// answer; the same key with a different request answers ${IDEMPOTENCY_MISMATCH_STATUS}, another`,
    `// caller's ${IDEMPOTENCY_OTHER_CALLER_STATUS}, and ${IDEMPOTENCY_IN_FLIGHT_STATUS} while the first request still runs.  Keys are kept`,
    `// ${IDEMPOTENCY_KEY_TTL_HOURS} hours.`,
    `//`,
    `// The request runs in one transaction that also stores its answer, so a`,
    `// process that dies leaves both the effect and the answer, or neither.`,
    `import { createHash } from "node:crypto";`,
    `import type { Context } from "hono";`,
    `import { createMiddleware } from "hono/factory";`,
    `import { matchedRoutes } from "hono/route";`,
    `import { findTargetHandler } from "hono/utils/handler";`,
    `import type { ContentfulStatusCode } from "hono/utils/http-status";`,
    `import { frameworkProblemFields } from "${NODE_MODULES.problemDetails}";`,
    `import { answerProblem, answerReplay } from "${NODE_MODULES.wire}";`,
    ``,
    `const MUTATING = new ${jsGlobal("Set")}(${JSON.stringify(methods)});`,
    ``,
    `function problem(c: Context, status: ContentfulStatusCode, detail: string): Response {`,
    `  return answerProblem(c, status, frameworkProblemFields(status, detail));`,
    `}`,
    ``,
    `export function idempotencyKeys(db: ${dbType}, request: ${refType(tsNamed(NODE_MODULES.requestTransaction, "RequestTransaction"))}) {`,
    `  const keys = ${ref(tsNamed(NODE_MODULES.idempotencyStore, "openRequestKeys"))}(db, ${store("systemScope")}("request keys"));`,
    `  let purgeAt = 0;`,
    `  return createMiddleware(async (c, next) => {`,
    `    const key = c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)});`,
    `    if (!key || !MUTATING.has(c.req.method)) return next();`,
    `    const scope = ${T.callerDigest}(c);`,
    `    const url = new URL(c.req.url);`,
    `    const requestHash = createHash("sha256")`,
    `      .update(c.req.method + " " + url.pathname + url.search + "\\n")`,
    `      .update(Buffer.from(await c.req.raw.clone().arrayBuffer()))`,
    `      .digest("hex");`,
    `    if (Date.now() >= purgeAt) {`,
    `      purgeAt = Date.now() + ${IDEMPOTENCY_PURGE_MS};`,
    `      await keys.expire();`,
    `    }`,
    `    if (await keys.heldByAnother(scope, key))`,
    `      return problem(c, ${IDEMPOTENCY_OTHER_CALLER_STATUS}, "the ${EFFECT_KEY_HEADER} belongs to another caller");`,
    `    const token = await keys.claim(scope, key, requestHash);`,
    `    if (token === undefined) {`,
    `      const row = await keys.find(scope, key);`,
    `      if (row !== undefined && row.request_hash !== requestHash)`,
    `        return problem(c, ${IDEMPOTENCY_MISMATCH_STATUS}, "the ${EFFECT_KEY_HEADER} was used with a different request");`,
    `      if (row?.answer === undefined)`,
    `        return problem(c, ${IDEMPOTENCY_IN_FLIGHT_STATUS}, "a request with this ${EFFECT_KEY_HEADER} is still running");`,
    `      return answerReplay(row.answer);`,
    `    }`,
    `    // Thrown to roll the request's transaction back.`,
    `    const undo = new Error("request rolled back");`,
    `    let takenOver = false;`,
    `    let flush = async (): Promise<void> => {};`,
    `    // False once the route's savepoint rolled back: its events go with it.`,
    `    let raised = true;`,
    `    // The level the route declares: the request's transaction runs at it, as the`,
    `    // handler's own would have.`,
    `    const level = ${ref(tsNamed(NODE_MODULES.requestTransaction, "declaredIsolation"))}(matchedRoutes(c).map((r) => findTargetHandler(r.handler)));`,
    `    // A renewal that fails is retried by the next one.  A request whose snapshot`,
    `    // is fixed does not renew: the row it answers on would have changed under it.`,
    `    const renewal = level === "repeatable read" || level === "serializable"`,
    `      ? undefined`,
    `      : setInterval(() => void keys.renew(scope, key, token).catch(() => undefined), ${IDEMPOTENCY_RENEW_MS});`,
    `    const countsFirst = ${ref(tsNamed(NODE_MODULES.requestTransaction, "declaresCount"))}(matchedRoutes(c).map((r) => findTargetHandler(r.handler)));`,
    `    let ran = false;`,
    `    const route = async (): Promise<void> => {`,
    `      await next();`,
    `      ran = true;`,
    `    };`,
    `    try {`,
    `      // A route that counts its caller starts before the transaction: it`,
    `      // opens once the count is taken.`,
    `      ({ flush } = await request.run(`,
    `        (routed) =>`,
    `          db.${tx}(async (tx) => {`,
    `            try {`,
    `              // A savepoint: a route that answers 4xx after a failed statement`,
    `              // leaves only it unusable, and the answer is still stored.`,
    `              await tx.${tx}(async (savepoint) => routed(savepoint));`,
    `            } catch (err) {`,
    `              if (!ran) throw err;`,
    `              raised = false;`,
    `            }`,
    `            const res = c.res;`,
    `            if (res.status >= 500 || ${T.wasRefused}(c)) throw undo;`,
    `            const body = res.body === null ? null : await res.clone().text();`,
    `            const contentType = res.headers.get("content-type");`,
    `            const own = ${ref(tsNamed(NODE_MODULES.idempotencyStore, "openRequestKeys"))}(tx, ${store("systemScope")}("request keys"));`,
    `            takenOver = !(await own.answer(scope, key, token, res.status, contentType, body));`,
    `            if (takenOver) throw undo;`,
    `          }, ${levelOption}),`,
    `        route,`,
    `        { level, countsFirst },`,
    `      ));`,
    `    } catch (err) {`,
    `      await keys.release(scope, key, token);`,
    `      if (err !== undo) throw err;`,
    `      if (takenOver) c.res = problem(c, ${IDEMPOTENCY_IN_FLIGHT_STATUS}, "a request with this ${EFFECT_KEY_HEADER} is still running");`,
    `      return;`,
    `    } finally {`,
    `      clearInterval(renewal);`,
    `    }`,
    `    // Events raised by the request go out once it has committed.`,
    `    if (raised) await flush();`,
    `  });`,
    `}`,
    ``,
  ].join("\n");
}
