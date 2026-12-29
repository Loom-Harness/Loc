// Skeleton form C on node: the typed shell (docs/skeleton.md § Form C).
//
// Form C is the form A bundle plus a node project at the bundle's root that
// starts, answers `/ready`, creates the tables by running the bundle's
// `schema/` SQL in manifest order, verifies the caller's token and builds
// `currentUser` from its claims, validates every request against the
// contract's types and mounts every route of the contract with a body that
// answers 501.  The bodies, the database access and every rule (tenant
// filters, `requires`, invariants, masks) are the agent's; `ddd conform
// --suite` judges them.
//
// The shell reads the reference OpenAPI document and the briefs, never the
// model's routes: what is mounted is exactly what the contract declares, so a
// change in how routes are written cannot reach it.  The only model facts read
// here are the principal's claims (`claimShapes`, the rule the node verifier
// applies) and the deployable's port.

import { tokenAudienceLines } from "../../../../generator/_auth/audience.js";
import { claimShapes, UUID_PATTERN } from "../../../../generator/_auth/claim-decode.js";
import { kitFile } from "../../../../generator/_kit/kit.js";
import { NODE_FILES } from "../../../../generator/typescript/layout.js";
import { referencedDeleteAnswer } from "../../../../ir/plan/referenced-delete.js";
import { inMatchOrder } from "../../../../ir/plan/route-order.js";
import type { TypeIR } from "../../../../ir/types/loom-ir.js";
import { RAW_BODY_TOO_LARGE, RAW_BODY_TOO_LARGE_CODE } from "../../../../ir/util/routed-handler.js";
import {
  fieldCode,
  fieldSentenceSuffix,
  reasonPhrase,
  type WireRejectionClass,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../../ir/util/wire-policy.js";
import { type AccessTokenShape, AUDIENCE_CLAIM } from "../../../../util/auth-providers.js";
import { indent, type LinesPart, lines } from "../../../../util/code-builder.js";
import { emissionSink } from "../../../../util/emission-sink.js";
import { serviceSlug } from "../../../../util/service-slug.js";
import type { SkeletonShell, SkeletonShellInput, SkeletonShellRefusal } from "../../../surface.js";
import type { BackendPins } from "../emit.js";
import { JOSE_VERSION } from "../emit.js";
import {
  answerShapes,
  type SchemaSource,
  ShellSchemaError,
  schemaConst,
  zodOf,
} from "./zod-schema.js";

export { ShellSchemaError };

type Json = Record<string, unknown>;
interface OpenApiDoc {
  paths?: Record<string, Record<string, Json>>;
  components?: { schemas?: Record<string, unknown> };
}

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

/** The files the shell owns, and the one the agent writes. */
export const SHELL_FILES = {
  packageJson: "package.json",
  tsconfig: "tsconfig.json",
  config: "src/config.ts",
  server: "src/server.ts",
  auth: "src/auth.ts",
  db: "src/db.ts",
  http: "src/http.ts",
  knownInput: "src/known-input.ts",
  contract: "src/contract.ts",
  routes: "src/routes.ts",
} as const;

/** The node shell around the form A bundle: path (from the bundle's root) →
 *  content.  A contract schema it cannot render refuses the shell. */
export function renderNodeShell(
  input: SkeletonShellInput,
  pins: BackendPins,
): SkeletonShell | SkeletonShellRefusal {
  try {
    return shellOf(input, pins);
  } catch (err) {
    if (err instanceof ShellSchemaError) return { refusal: err.message };
    throw err;
  }
}

function shellOf(input: SkeletonShellInput, pins: BackendPins): SkeletonShell {
  const doc = JSON.parse(input.openapi) as OpenApiDoc;
  // `src/routes.ts` mounts them in this order, and the first that fits answers.
  const declared = inMatchOrder(operationsOf(doc), (o) => o);
  const shapes = answerShapes(
    doc.components?.schemas ?? {},
    declared.flatMap((o) => [
      o.body,
      ...[...o.params, ...o.query, ...o.headers].map((p) => p.schema),
    ]),
    declared.flatMap((o) => o.responses.map((r) => r.schema)),
  );
  const ops = declared.map((o) => ({
    ...o,
    responses: o.responses.map((r) => ({ ...r, schema: shapes.answer(r.schema) })),
  }));
  const out = emissionSink("node skeleton shell");
  out.set(SHELL_FILES.packageJson, packageJson(input, pins));
  out.set(SHELL_FILES.tsconfig, TSCONFIG);
  out.set(SHELL_FILES.config, configTs(input));
  out.set(SHELL_FILES.server, SERVER_TS);
  out.set(SHELL_FILES.auth, authTs(input));
  out.set(SHELL_FILES.db, dbTs(input.schemaManifest));
  out.set(SHELL_FILES.http, httpTs());
  out.set(SHELL_FILES.knownInput, kitFile("node", NODE_FILES.knownInput));
  out.set(SHELL_FILES.contract, contractTs(shapes.records, ops));
  out.set(SHELL_FILES.routes, routesTs(input, ops));
  return { files: out, agentFiles: [SHELL_FILES.routes] };
}

// ── The contract's operations ───────────────────────────────────────────────

interface ParamSpec {
  readonly name: string;
  readonly required: boolean;
  readonly schema: unknown;
}

/** How a request carries its body, by the content type the contract names. */
const BODY_KINDS = {
  "application/json": "json",
  "application/x-www-form-urlencoded": "form",
  "multipart/form-data": "form",
  "application/octet-stream": "bytes",
} as const;

type BodyKind = (typeof BODY_KINDS)[keyof typeof BODY_KINDS] | "none";

interface OperationSpec {
  readonly id: string;
  readonly method: (typeof METHODS)[number];
  readonly path: string;
  readonly signIn: boolean;
  readonly params: ParamSpec[];
  readonly query: ParamSpec[];
  /** Named in lower case, as a server reads them. */
  readonly headers: ParamSpec[];
  readonly body: unknown;
  readonly bodyKind: BodyKind;
  /** Success statuses, each with its body schema (undefined: no body). */
  readonly responses: { status: number; schema: unknown }[];
  /** The answers no record of the contract shapes: a redirect, or a body that
   *  is not JSON, each as `<status> <content type>`. */
  readonly raw: string[];
  readonly rules: unknown;
}

function operationsOf(doc: OpenApiDoc): OperationSpec[] {
  const out: OperationSpec[] = [];
  const seen = new Map<string, number>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const id = op.operationId;
      if (typeof id !== "string") throw new ShellSchemaError(`${method} ${path}: no operationId`);
      const params = (op.parameters ?? []) as Json[];
      const pick = (where: string): ParamSpec[] =>
        params
          .filter((p) => p.in === where)
          .map((p) => ({
            name: String(p.name),
            required: p.required === true,
            schema: p.schema,
          }));
      const content = (op.requestBody as Json | undefined)?.content as Json | undefined;
      const sent = Object.entries(BODY_KINDS).find(([type]) => content?.[type] !== undefined);
      if (content && !sent) {
        throw new ShellSchemaError(`${id}: a request body of ${Object.keys(content).join(", ")}`);
      }
      const body = sent && (content?.[sent[0]] as Json);
      const responses: OperationSpec["responses"] = [];
      const raw: string[] = [];
      for (const [s, r] of Object.entries((op.responses ?? {}) as Record<string, Json>)) {
        const status = Number(s);
        if (!(status >= 200 && status < 400)) continue;
        const answers = (r.content ?? {}) as Record<string, Json>;
        const json = answers["application/json"];
        const others = Object.keys(answers).filter((k) => k !== "application/json");
        if (status >= 300) raw.push(`${status} redirect`);
        else if (json || others.length === 0) responses.push({ status, schema: json?.schema });
        raw.push(...others.map((k) => `${status} ${k}`));
      }
      // Two routes to one handler can share an operationId; each is mounted,
      // so the later ones are keyed apart.
      const n = (seen.get(id) ?? 0) + 1;
      seen.set(id, n);
      out.push({
        id: n === 1 ? id : `${id}_${n}`,
        method,
        path,
        signIn: Array.isArray(op.security) && op.security.length > 0,
        params: pick("path"),
        query: pick("query"),
        headers: pick("header").map((h) => ({ ...h, name: h.name.toLowerCase() })),
        body: body ? (body.schema ?? {}) : undefined,
        bodyKind: sent?.[1] ?? "none",
        responses,
        raw,
        rules: op["x-rules"],
      });
    }
  }
  return out;
}

/** A whole file: its lines, newline-terminated. */
const file = (...parts: LinesPart[]): string => `${lines(...parts)}\n`;

const honoPath = (p: string): string => p.replace(/\{([^}]+)\}/g, ":$1");

function paramsZod(ps: readonly ParamSpec[], source: SchemaSource, at: string): string {
  if (ps.length === 0) return "z.object({})";
  const fields = ps.map((p) => {
    const z = zodOf(p.schema, source, `${at}.${p.name}`);
    const hasDefault = (p.schema as Json | undefined)?.default !== undefined;
    return `${JSON.stringify(p.name)}: ${z}${p.required || hasDefault ? "" : ".optional()"}`;
  });
  return `z.object({ ${fields.join(", ")} })`;
}

/** The type a body schema is spelled by in a comment: its record's name. */
function typeLabel(schema: unknown): string {
  const ref = (schema as Json | undefined)?.$ref;
  return typeof ref === "string" ? ref.replace(/^#\/components\/schemas\//, "") : "inline";
}

// ── package.json, tsconfig, config ──────────────────────────────────────────

function packageJson(input: SkeletonShellInput, pins: BackendPins): string {
  const dep = (name: string): [string, string] => [name, pinOf(pins.dependencies, name)];
  const dev = (name: string): [string, string] => [name, pinOf(pins.devDependencies, name)];
  return `${JSON.stringify(
    {
      name: `${serviceSlug(input.deployable.name)}-skeleton`,
      version: "0.0.0",
      private: true,
      type: "module",
      scripts: { start: "tsx src/server.ts", typecheck: "tsc --noEmit" },
      dependencies: Object.fromEntries([
        dep("@hono/node-server"),
        dep("hono"),
        ["jose", JOSE_VERSION],
        dep("pg"),
        dep("zod"),
      ]),
      devDependencies: Object.fromEntries([dev("@types/pg"), dev("tsx"), dev("typescript")]),
    },
    null,
    2,
  )}\n`;
}

/** The pin `name` has in a registered package's set. */
function pinOf(set: Record<string, string>, name: string): string {
  const v = set[name];
  if (v === undefined) throw new Error(`node shell: the backend pins carry no ${name}`);
  return v;
}

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["src/**/*.ts"],
  },
  null,
  2,
)}\n`;

function configTs(input: SkeletonShellInput): string {
  return file(
    "// Generated (skeleton form C).  The settings the harness passes.",
    "export const config = {",
    `  port: Number(process.env.PORT ?? "${input.deployable.port ?? 3000}"),`,
    `  databaseUrl: process.env.DATABASE_URL ?? "",`,
    "  oidc: {",
    `    issuer: process.env.OIDC_ISSUER ?? "",`,
    `    clientId: process.env.OIDC_CLIENT_ID ?? "",`,
    `    audience: process.env.OIDC_AUDIENCE ?? "",`,
    "  },",
    "};",
  );
}

// ── server ──────────────────────────────────────────────────────────────────

const SERVER_TS = `// Generated (skeleton form C).  Starts the server: creates the
// tables, mounts the routes (src/routes.ts, yours) and answers /ready.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { config } from "./config.js";
import { applySchema } from "./db.js";
import { noRoute } from "./http.js";
import { routes } from "./routes.js";

const app = new Hono();
app.get("/ready", (c) => c.json({ status: "ok" }));
routes(app);
app.notFound(noRoute);

await applySchema();
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(\`listening on :\${info.port}\`);
});
`;

// ── sign-in ─────────────────────────────────────────────────────────────────

/** The TypeScript type of a claim. */
function claimType(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      if (["int", "decimal", "money"].includes(t.name)) return "number";
      if (t.name === "bool") return "boolean";
      return "string";
    case "id":
    case "enum":
      return "string";
    case "array":
      return `${claimType(t.element)}[]`;
    case "optional":
      return claimType(t.inner);
    default:
      return "unknown";
  }
}

/** Whether a claim is a 64-bit integer. */
const isLong = (t: TypeIR): boolean => t.kind === "primitive" && t.name === "long";

/** The check a claim value of type `t` passes, over the expression `v`. */
function claimCheck(t: TypeIR, uuid: boolean, v: string): string {
  // The number form is accepted while a double still holds it exactly.
  if (isLong(t))
    return `(typeof ${v} === "string" ? /^-?[0-9]+$/.test(${v}) : Number.isSafeInteger(${v}))`;
  const ts = claimType(t);
  if (uuid) return `(typeof ${v} === "string" && UUID.test(${v}))`;
  if (ts === "unknown") return `${v} !== undefined`;
  return `typeof ${v} === "${ts}"`;
}

function authTs(input: SkeletonShellInput): string {
  const fields = input.sys.user?.fields ?? [];
  const shapes = claimShapes(fields, { claims: input.sys.auth?.claims ?? [] });
  const idShape = shapes.some((s) => s.field.name === "id");
  const token: AccessTokenShape = input.sys.auth?.oidc ?? { audienceClaim: AUDIENCE_CLAIM };
  const iface = [
    ...(idShape ? [] : ["  id: string;"]),
    ...shapes.map((s) => {
      const bare = s.field.type.kind === "optional" ? s.field.type.inner : s.field.type;
      return `  ${s.field.name}: ${claimType(bare)}${s.optional && !s.list ? " | null" : ""};`;
    }),
  ];
  const reads: string[] = [];
  if (!idShape) {
    reads.push(`  const id = claimAt(p, "sub");`, `  if (typeof id !== "string") return null;`);
  }
  for (const s of shapes) {
    const raw = `${s.field.name}Claim`;
    const bare = s.field.type.kind === "optional" ? s.field.type.inner : s.field.type;
    const element = bare.kind === "array" ? bare.element : bare;
    const uuid = s.format === "uuid";
    // A 64-bit integer is held as its decimal digits, the form the wire has, and an id
    // in lower case, the spelling the database answers.
    const held = isLong(element) ? `String(${raw})` : uuid ? `${raw}.toLowerCase()` : raw;
    reads.push(`  const ${raw} = claimAt(p, ${JSON.stringify(s.path)});`);
    if (s.list) {
      reads.push(
        `  const ${s.field.name} = Array.isArray(${raw}) ? ${raw}.filter((x: unknown) => ${claimCheck(element, uuid, "x")})${isLong(element) ? ".map(String)" : uuid ? ".map((x: string) => x.toLowerCase())" : ""} : [];`,
      );
    } else if (s.optional) {
      reads.push(`  const ${s.field.name} = ${claimCheck(element, uuid, raw)} ? ${held} : null;`);
    } else {
      reads.push(
        `  if (!(${claimCheck(element, uuid, raw)})) return null;`,
        `  const ${s.field.name} = ${held};`,
      );
    }
  }
  const names = [...(idShape ? [] : ["id"]), ...shapes.map((s) => s.field.name)];
  return file(
    "// Generated (skeleton form C).  Sign-in: the bearer token is",
    "// verified against the issuer OIDC_ISSUER names (RS256; `iss`, `exp`, and",
    `// \`${token.audienceClaim}\` against OIDC_AUDIENCE), and \`currentUser\` is built from its`,
    "// claims alone: `id` from `sub`, every other field from the claim the",
    "// model's `auth { claims: … }` maps it to, else the claim named like it.  A",
    "// token missing a required claim, or carrying one of the wrong type, is",
    "// refused; an optional one is null.",
    `import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";`,
    `import { config } from "./config.js";`,
    "",
    "/** The caller, from the verified token's claims. */",
    "export interface CurrentUser {",
    ...iface,
    "}",
    "",
    `const UUID = new RegExp(${JSON.stringify(UUID_PATTERN)});`,
    "",
    "let issuer: { iss: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;",
    "",
    "/** The issuer's keys, from its discovery document (fetched once). */",
    "async function trusted(): Promise<NonNullable<typeof issuer>> {",
    "  if (issuer) return issuer;",
    `  const base = config.oidc.issuer.replace(/\\/+$/, "");`,
    "  const res = await fetch(`${base}/.well-known/openid-configuration`);",
    "  if (!res.ok) throw new Error(`issuer discovery answered ${res.status}`);",
    "  const meta = (await res.json()) as { issuer: string; jwks_uri: string };",
    "  issuer = { iss: meta.issuer, keys: createRemoteJWKSet(new URL(meta.jwks_uri)) };",
    "  return issuer;",
    "}",
    "",
    "function claimAt(p: JWTPayload, path: string): unknown {",
    "  let node: unknown = p;",
    `  for (const key of path.split(".")) {`,
    `    if (node === null || typeof node !== "object") return undefined;`,
    "    node = (node as Record<string, unknown>)[key];",
    "  }",
    "  return node;",
    "}",
    "",
    "/** The caller a token names, or null when it does not verify. */",
    "export async function verifyToken(token: string): Promise<CurrentUser | null> {",
    "  // An empty audience would skip its check and admit a token minted",
    "  // for another client of the same issuer.",
    "  if (!config.oidc.issuer || !config.oidc.audience) return null;",
    "  try {",
    "    const { iss, keys } = await trusted();",
    "    const { payload } = await jwtVerify(token, keys, {",
    "      issuer: iss,",
    `      algorithms: ["RS256"],`,
    ...(token.audienceClaim === AUDIENCE_CLAIM ? ["      audience: config.oidc.audience,"] : []),
    "    });",
    ...tokenAudienceLines(token, "config.oidc.audience").map((l) => `    ${l}`),
    "    return userOf(payload);",
    "  } catch {",
    "    return null;",
    "  }",
    "}",
    "",
    "function userOf(p: JWTPayload): CurrentUser | null {",
    ...reads,
    `  return { ${names.join(", ")} } as CurrentUser;`,
    "}",
  );
}

// ── database ────────────────────────────────────────────────────────────────

function dbTs(manifest: string | undefined): string {
  const apply = manifest
    ? `/** Creates the tables: runs the bundle's \`${manifest}\` chains in order,
 *  each file once (recorded in \`skeleton_schema_history\` in the chain's
 *  schema), under an advisory lock so two starts do not race. */
export async function applySchema(): Promise<void> {
  const root = new URL("../schema/", import.meta.url);
  const plan = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8")) as {
    chains: { schema: string; files: { file: string; transaction: boolean }[] }[];
  };
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(${SCHEMA_LOCK})");
    for (const chain of plan.chains) {
      const history = \`"\${chain.schema}"."skeleton_schema_history"\`;
      await client.query(\`CREATE SCHEMA IF NOT EXISTS "\${chain.schema}"\`);
      await client.query(
        \`CREATE TABLE IF NOT EXISTS \${history} (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())\`,
      );
      for (const f of chain.files) {
        const seen = await client.query(\`SELECT 1 FROM \${history} WHERE file = $1\`, [f.file]);
        if (seen.rowCount) continue;
        const sql = readFileSync(new URL(f.file, root), "utf8");
        if (f.transaction) {
          await client.query("BEGIN");
          try {
            await client.query(sql);
            await client.query(\`INSERT INTO \${history} (file) VALUES ($1)\`, [f.file]);
            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK");
            throw err;
          }
        } else {
          for (const statement of sql.split(/;\\n\\n/)) {
            if (statement.trim()) await client.query(statement);
          }
          await client.query(\`INSERT INTO \${history} (file) VALUES ($1)\`, [f.file]);
        }
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(${SCHEMA_LOCK})").catch(() => {});
    client.release();
  }
}
`
    : `/** The deployable has no tables: \`schema/\` is empty. */
export async function applySchema(): Promise<void> {
  void readFileSync;
}
`;
  return `// Generated (skeleton form C).  The database: the pool your code
// queries through, and the start-up step that creates the tables.
import { readFileSync } from "node:fs";
import pg from "pg";
import { config } from "./config.js";

/** The pool for DATABASE_URL. */
export const pool = new pg.Pool({ connectionString: config.databaseUrl });

${apply}`;
}

/** The advisory-lock key the schema step holds. */
const SCHEMA_LOCK = 7_316_687;

// ── http: mounting, validation, refusals ────────────────────────────────────

/** The refusals the agent answers with, by the contract's codes. */
const REFUSALS: readonly WireRejectionClass[] = [
  "unauthenticated",
  "forbidden",
  "not-found",
  "field-invalid",
  "malformed-body",
  "malformed-if-match",
  "version-conflict",
  "unique-conflict",
  "dangling-reference",
  "state-gate",
  "domain-floor",
  "not-implemented",
  "no-route",
];

/** The key a 500 for an answer the contract does not declare is answered by. */
const ANSWER_MISMATCH = "answer-mismatch";

/** The key the still-referenced delete refusal is answered by. */
const REFERENCED_IN_USE = "referenced";

/** The key a body over its declared maximum is refused by. */
const TOO_LARGE = "content-too-large";

function httpTs(): string {
  const row = (key: string, r: { status: number; code: string; title: string }) =>
    `  ${JSON.stringify(key)}: { status: ${r.status}, code: ${JSON.stringify(r.code)}, title: ${JSON.stringify(r.title)} },`;
  // A delete of a row other rows still reference answers the plan's refusal.
  const referenced = referencedDeleteAnswer();
  const table = [
    ...REFUSALS.map((r) =>
      row(r, { status: wireStatus(r), code: wireCode(r), title: wireTitle(r) }),
    ),
    row(REFERENCED_IN_USE, referenced),
    row(TOO_LARGE, {
      status: RAW_BODY_TOO_LARGE,
      code: RAW_BODY_TOO_LARGE_CODE,
      title: reasonPhrase(RAW_BODY_TOO_LARGE),
    }),
    // A body whose answer does not match the contract: the agent's bug, a 500.
    row(ANSWER_MISMATCH, {
      status: wireStatus("internal"),
      code: wireCode("internal"),
      title: wireTitle("internal"),
    }),
  ];
  const fieldInvalid = wireFixedDetail("field-invalid");
  return `// Generated (skeleton form C).  Mounting a contract operation:
// sign-in, request validation and the answer's shape.  Your code is in
// src/routes.ts; this file is regenerated.
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { type CurrentUser, verifyToken } from "./auth.js";
import { type InputSchema, sentQuery, unknownKeys } from "./known-input.js";

/** One operation of the contract (src/contract.ts). */
export interface Operation {
  readonly method: "get" | "post" | "put" | "patch" | "delete";
  readonly path: string;
  /** The operation requires a signed-in caller. */
  readonly signIn: boolean;
  readonly params: z.ZodType;
  readonly query: z.ZodType;
  readonly headers: z.ZodType;
  readonly body: z.ZodType | null;
  /** How the request carries its body: JSON, form fields (URL-encoded or
   *  multipart), or the body's bytes as they are. */
  readonly bodyKind: "json" | "form" | "bytes" | "none";
  /** Each success status with its body's type (null: no body). */
  readonly responses: Readonly<Record<number, z.ZodType | null>>;
  /** The operation also answers a redirect or a body that is not JSON, which
   *  no type of the contract shapes. */
  readonly raw: boolean;
}

/** What a body receives: the request, its caller and its validated inputs. */
export interface Request<O extends Operation> {
  readonly c: Context;
  /** The caller; null on an operation that does not require sign-in when the
   *  request carries no token. */
  readonly user: O["signIn"] extends true ? CurrentUser : CurrentUser | null;
  readonly params: z.output<O["params"]>;
  readonly query: z.output<O["query"]>;
  /** The headers the contract names, in lower case. */
  readonly headers: z.output<O["headers"]>;
  readonly body: O["body"] extends z.ZodType ? z.output<O["body"]> : undefined;
}

/** A success answer: a status, its body and any headers (an \`ETag\`, say). */
export class Answer<S extends number, B> {
  // Named apart from a \`Response\`'s \`status\` / \`body\` / \`headers\`, so a
  // body returning either infers its answer's type from \`reply\` alone.
  constructor(
    readonly answerStatus: S,
    readonly answerBody: B,
    readonly answerHeaders: Record<string, string> = {},
  ) {}
}

/** The success answers an operation declares. */
export type Reply<O extends Operation> = {
  [S in keyof O["responses"] & number]: Answer<
    S,
    O["responses"][S] extends z.ZodType ? z.input<O["responses"][S]> : undefined
  >;
}[keyof O["responses"] & number];

/** A success answer: \`reply(201, { id })\`, \`reply(204)\`,
 *  \`reply(200, row, { ETag: '"3"' })\`. */
export function reply<const S extends number, const B = undefined>(
  status: S,
  body?: B,
  headers?: Record<string, string>,
): Answer<S, B> {
  return new Answer(status, body as B, headers);
}

/** A refusal: what \`problem\`, \`declaredError\` and \`notImplemented\` answer. */
export class Refused {
  constructor(readonly refusal: Response) {}
}

/** What a body may answer: a success the operation declares, or a refusal.  A
 *  \`Response\` of your own (\`c.json(row)\`) carries whatever is in it past the
 *  contract's types, so only an operation that answers a redirect or a body
 *  that is not JSON takes one. */
export type Answers<O extends Operation> =
  | Reply<O>
  | Refused
  | (O["raw"] extends true ? Response : never);

/** The refusals of the contract: status, \`code\` and \`title\` of each. */
export const REFUSALS = {
${table.join("\n")}
} as const;

export type Refusal = keyof typeof REFUSALS;

/** An \`application/problem+json\` refusal, in the contract's shape. */
export function problem(
  c: Context,
  refusal: Refusal,
  detail: string,
  extra: Record<string, unknown> = {},
): Refused {
  const r = REFUSALS[refusal];
  return refused(c, r.status, { type: "about:blank", title: r.title, detail, code: r.code, ...extra });
}

/** An error the model declares, at the status the contract gives it: its
 *  \`type\`, \`title\`, \`code\` and \`detail\`, and the error's own fields. */
export function declaredError(
  c: Context,
  status: number,
  error: { type: string; title: string; code: string; detail: string; [field: string]: unknown },
): Refused {
  if (status < 400) throw new Error(\`a declared error answers 400 or above, not \${status}\`);
  return refused(c, status, error);
}

function refused(c: Context, status: number, body: Record<string, unknown>): Refused {
  return new Refused(
    c.body(
      JSON.stringify({ instance: c.req.path, ...body, status }),
      status as ContentfulStatusCode,
      { "content-type": "application/problem+json" },
    ),
  );
}

/** The stub answer of a body nobody has written yet. */
export function notImplemented(c: Context): Refused {
  return problem(c, "not-implemented", \`\${c.req.method} \${c.req.path} is not implemented\`);
}

/** The answer to a path the contract does not declare. */
export function noRoute(c: Context): Response {
  return problem(c, "no-route", \`no route \${c.req.method} \${c.req.path}\`).refusal;
}

function pointerOf(path: ReadonlyArray<PropertyKey>): string {
  return path.map((s) => \`/\${String(s).replace(/~/g, "~0").replace(/\\//g, "~1")}\`).join("");
}

function hasKey(input: unknown, path: ReadonlyArray<PropertyKey>): boolean {
  let node: unknown = input;
  for (const seg of path) {
    if (node === null || typeof node !== "object" || !(seg in node)) return false;
    node = (node as Record<PropertyKey, unknown>)[seg];
  }
  return node !== null;
}

/** The 422 a request that does not match the contract's types answers. */
function invalid(c: Context, input: unknown, issues: readonly z.core.$ZodIssue[], unknown: ReturnType<typeof unknownKeys> = []): Response {
  const errors: object[] = issues.map((issue) => {
    const path = issue.path;
    return hasKey(input, issue.path) || issue.path.length === 0
      ? { pointer: pointerOf(path), message: issue.message, code: ${JSON.stringify(fieldCode("type-mismatch"))} }
      : { pointer: pointerOf(path), message: \`\${String(issue.path[issue.path.length - 1])} ${fieldSentenceSuffix("missing")}\`, code: ${JSON.stringify(fieldCode("missing"))} };
  });
  for (const { path, message, params } of unknown)
    errors.push({ pointer: pointerOf(path), message, code: params.code, params: params.values });
  return problem(c, "field-invalid", ${JSON.stringify(fieldInvalid)}, { errors }).refusal;
}

/** Mounts \`op\`: signs the caller in, validates the path, query and body,
 *  runs \`body\`, and shapes its answer by the contract's type for the status. */
export function mount<O extends Operation>(
  app: Hono,
  op: O,
  body: (req: Request<O>) => Promise<Answers<O>>,
): void {
  app.on(op.method.toUpperCase(), op.path, async (c) => {
    const header = c.req.header("authorization");
    let user: CurrentUser | null = null;
    if (header !== undefined) {
      const token = /^Bearer\\s+(.+)$/i.exec(header)?.[1];
      user = token ? await verifyToken(token) : null;
      if (!user) return problem(c, "unauthenticated", "the bearer token does not verify").refusal;
    } else if (op.signIn) {
      return problem(c, "unauthenticated", "sign-in required").refusal;
    }
    const params = op.params.safeParse(c.req.param());
    if (!params.success) return invalid(c, c.req.param(), params.error.issues);
    const asked = Object.fromEntries(
      Object.entries(c.req.queries()).map(([k, v]) => [k, v.length === 1 ? v[0] : v]),
    );
    const query = op.query.safeParse(asked);
    // What the contract does not declare is refused by name, not dropped.
    const strayQuery = unknownKeys(op.query as unknown as InputSchema, sentQuery(c.req.url));
    if (!query.success || strayQuery.length > 0)
      return invalid(c, asked, query.error?.issues ?? [], strayQuery);
    const headers = op.headers.safeParse(c.req.header());
    if (!headers.success) return invalid(c, c.req.header(), headers.error.issues);
    let input: unknown;
    if (op.body) {
      try {
        if (op.bodyKind === "form") input = await c.req.parseBody({ all: true });
        else if (op.bodyKind === "bytes") input = new Uint8Array(await c.req.arrayBuffer());
        else input = JSON.parse(await c.req.text());
      } catch {
        return problem(c, "malformed-body", ${JSON.stringify(wireFixedDetail("malformed-body"))}).refusal;
      }
      const parsed = op.body.safeParse(input);
      const stray = op.bodyKind === "json" ? unknownKeys(op.body as unknown as InputSchema, input) : [];
      if (!parsed.success || stray.length > 0)
        return invalid(c, input, parsed.error?.issues ?? [], stray);
      input = parsed.data;
    }
    const answer: Answer<number, unknown> | Refused | Response = await body({
      c,
      user,
      params: params.data,
      query: query.data,
      headers: headers.data,
      body: input,
    } as Request<O>);
    if (answer instanceof Refused) return answer.refusal;
    const mismatch = (why: unknown): Response => {
      console.error(\`\${c.req.method} \${c.req.path}: the answer does not match the contract\`, why);
      return problem(c, ${JSON.stringify(ANSWER_MISMATCH)}, "the answer does not match the contract").refusal;
    };
    if (answer instanceof Response) {
      return op.raw ? answer : mismatch("a body answers with \`reply\` or \`problem\`, not with a \`Response\`");
    }
    for (const [name, value] of Object.entries(answer.answerHeaders)) c.header(name, value);
    const type = op.responses[answer.answerStatus];
    if (!type) return c.body(null, answer.answerStatus as 204);
    // The answer is shaped by the contract's type: a field the type does not
    // declare is dropped, and a body that does not match it is your bug.
    const shaped = type.safeParse(answer.answerBody);
    if (!shaped.success) return mismatch(shaped.error.issues);
    return c.json(shaped.data as object, answer.answerStatus as 200);
  });
}
`;
}

// ── contract.ts ─────────────────────────────────────────────────────────────

/** An operation's body schema: a record of the contract by its const (every
 *  record is declared above the operations), else its zod expression. */
function opSchema(s: unknown, at: string): string {
  const j = s as Json;
  if (typeof j.$ref === "string" && Object.keys(j).length === 1) return typeLabel(j);
  return zodOf(s, "json", at);
}

/** The type of an operation's body as the shell reads it off the request. */
function bodyZod(o: OperationSpec): string {
  switch (o.bodyKind) {
    case "none":
      return "null";
    case "json":
      return opSchema(o.body, `${o.id}.body`);
    case "form":
      return zodOf(o.body, "text", `${o.id}.body`);
    case "bytes":
      return "z.instanceof(Uint8Array)";
    default: {
      const never: never = o.bodyKind;
      return never;
    }
  }
}

function contractTs(
  records: readonly (readonly [string, unknown])[],
  ops: readonly OperationSpec[],
): string {
  const decls = records.flatMap(([name, s]) => {
    const c = schemaConst(name);
    return [
      `export const ${c} = ${zodOf(s, "json", name)};`,
      `export type ${c} = z.output<typeof ${c}>;`,
      "",
    ];
  });
  const opDecls = ops.flatMap((o) => [
    `  ${o.id}: {`,
    `    method: ${JSON.stringify(o.method)},`,
    `    path: ${JSON.stringify(honoPath(o.path))},`,
    `    signIn: ${o.signIn},`,
    `    params: ${paramsZod(o.params, "text", `${o.id}.params`)},`,
    `    query: ${paramsZod(o.query, "text", `${o.id}.query`)},`,
    `    headers: ${paramsZod(o.headers, "text", `${o.id}.headers`)},`,
    `    body: ${bodyZod(o)},`,
    `    bodyKind: ${JSON.stringify(o.bodyKind)},`,
    `    responses: { ${o.responses
      .map(
        (r) =>
          `${r.status}: ${r.schema === undefined ? "null" : opSchema(r.schema, `${o.id}.${r.status}`)}`,
      )
      .join(", ")} },`,
    `    raw: ${o.raw.length > 0},`,
    "  },",
  ]);
  return file(
    "// Generated (skeleton form C) from contract/openapi.json.  Do not",
    "// edit: regenerate the skeleton.  One zod type per record of the contract",
    "// (and a `…Answer` beside a record whose request takes a member no answer",
    "// carries), and each operation's method, path, inputs and success answers.",
    `import { z } from "zod";`,
    "",
    ...decls,
    "export const operations = {",
    ...opDecls,
    "} as const;",
  );
}

// ── routes.ts: the agent's file ─────────────────────────────────────────────

function routesTs(input: SkeletonShellInput, ops: readonly OperationSpec[]): string {
  const briefs = new Map(input.briefs.map((b) => [`${b.route.method} ${b.route.path}`, b]));
  const blocks = ops.flatMap((o) => {
    const brief = briefs.get(`${o.method} ${o.path}`);
    const head = brief
      ? [`// brief: ${brief.file}`, ...brief.outline.map((l) => `// ${l}`)]
      : [
          `// ${o.method.toUpperCase()} ${o.path} — a read, no brief.`,
          ...(o.rules ? [`// x-rules: ${JSON.stringify(o.rules)}`] : []),
        ];
    const answers = [
      ...o.responses.map((r) =>
        r.schema === undefined ? `${r.status}` : `${r.status} ${typeLabel(r.schema)}`,
      ),
      ...o.raw.map((r) => `${r} (a \`Response\` of your own)`),
    ].join(" | ");
    const inputs = [
      "c",
      "user",
      ...(o.params.length > 0 ? ["params"] : []),
      ...(o.query.length > 0 ? ["query"] : []),
      ...(o.headers.some((h) => h.name !== "if-match") ? ["headers"] : []),
      ...(o.body !== undefined ? ["body"] : []),
    ];
    return [
      ...head,
      `mount(app, operations.${o.id}, async ({ ${inputs.join(", ")} }) => {`,
      `  // answers ${answers}${o.body !== undefined ? `; body: ${o.bodyKind === "bytes" ? "its bytes" : typeLabel(o.body)}` : ""}`,
      "  return notImplemented(c);",
      "});",
      "",
    ];
  });
  blocks.pop();
  return file(
    `// Your code: every operation of ${input.deployable.name}'s contract, mounted.`,
    "// Each body answers 501 until you write it.  Sign-in and the request's",
    "// types are checked before a body runs; the rules are yours: database",
    "// access (`pool` in ./db.js), tenant filters, `requires` checks,",
    "// invariants and masks, in the order each brief gives.  Answer a success",
    "// with `reply(status, body)`, a refusal with `problem(c, …)` and an error",
    "// the model declares with `declaredError(c, status, …)`.  A field the",
    "// contract does not declare is dropped on the way out; a masked one is",
    "// declared, so blanking it is yours.",
    "//",
    "// The judge: `ddd conform` with `--suite tests/e2e` (see README.md).",
    `import type { Hono } from "hono";`,
    `import { operations } from "./contract.js";`,
    `import { declaredError, mount, notImplemented, problem, reply } from "./http.js";`,
    "",
    "export function routes(app: Hono): void {",
    ...indent(2, blocks),
    "}",
  );
}
