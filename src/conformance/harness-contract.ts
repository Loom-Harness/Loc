// The harness contract: everything the conformance gate needs from a server
// under test beyond the model's own HTTP surface.
//
// The gate judges a server against a model.  The model already says what the
// server answers (the reference OpenAPI document with its `x-rules`); this
// contract says the little more the gate needs to drive it: where it listens,
// which issuer's tokens it trusts and how a token's claims become the model's
// `currentUser`, and what an id looks like.  It names nothing Loom-internal: no
// runtime environment variable, no Loom header, no database, no migration
// runner.  A server written in any stack meets it with an ordinary OIDC
// verifier.
//
// Credentials come only from the gate's own mock OIDC issuer: the server
// trusts that issuer through its issuer setting and receives ordinary signed
// tokens.  There is no bypass header.
//
// The contract is versioned.  `HARNESS_CONTRACT_VERSION` changes whenever a
// requirement is added, removed or reworded, and `harnessContractDigest`
// pins the text per version (`test/conformance/harness-contract.test.ts`), so
// a server built against version N is never judged against a different text
// under the same number.  The published forms are `docs/harness-contract.md`
// (for people) and `docs/harness-contract.json` (rendered by
// `harnessContractDocument`, for tools).
//
// Pure and browser-safe: the `loom_*` tool catalog serves it.

import { RUNTIME_HEADERS, RUNTIME_ROUTES } from "../util/runtime-wire-names.js";

/** The contract version a harness config names in `harnessContract`. */
export const HARNESS_CONTRACT_VERSION = 6;

/** The versions a config may name.  One that only adds an optional requirement
 *  joins the list; one that asks more of every server starts it anew, as 5 does
 *  (a server always checks the audience).  6 asks more only for a model that
 *  names the audience's claim, so a server built against 5 is still judged. */
const HARNESS_ACCEPTED_VERSIONS: readonly number[] = [5, HARNESS_CONTRACT_VERSION];

export interface HarnessRequirement {
  /** Stable id, cited by a verdict that a requirement was not met. */
  readonly id: string;
  readonly title: string;
  /** `required`: the gate cannot judge a server that does not meet it.
   *  `optional`: the gate uses it when the config names it. */
  readonly level: "required" | "optional";
  /** What the server must do. */
  readonly statement: string;
  /** Why the gate cannot do without it (for an optional one: what it buys). */
  readonly why: string;
  /** The harness-config keys this requirement reads. */
  readonly config: readonly string[];
}

/** The requirements, in the order the published document lists them. */
export const HARNESS_REQUIREMENTS: readonly HarnessRequirement[] = [
  {
    id: "H1-base-url",
    title: "One base URL",
    level: "required",
    statement:
      "The server answers every operation of the deployable's reference OpenAPI document at `<baseUrl><path>`, with the paths, methods, bodies and statuses the document names.",
    why: "The gate speaks only HTTP. It reads the operations it calls from the reference document, so it needs nothing else to find them.",
    config: ["baseUrl"],
  },
  {
    id: "H2-issuer-trust",
    title: "Trust the gate's issuer",
    level: "required",
    statement:
      "The server accepts a bearer access token (`Authorization: Bearer <jwt>`) signed with RS256 by the issuer its issuer setting names: it reads the issuer's discovery document (`<issuer>/.well-known/openid-configuration`), takes the keys from its `jwks_uri`, and checks the signature, `iss`, `exp` and `aud` (or the claim the model's `audienceClaim:` names), which must carry `issuer.audience` (default: `issuer.clientId`). Any other token, and a request without one, is refused with 401. The server must reach the issuer URL, and must not reuse keys fetched in an earlier run: the gate's issuer makes a new key each run, so a server that caches keys is started after the gate's issuer (the gate starts it when the config names `server.command`).",
    why: "The probes present callers of several tenants and roles, and a caller with a forged, expired, foreign-issuer or other-audience token. An ordinary OIDC verifier is the only way to present them without a bypass the server would have to ship: the gate runs its own issuer, and there is no test-auth header.",
    config: ["issuer.port", "issuer.host", "issuer.clientId", "issuer.audience"],
  },
  {
    id: "H3-claims",
    title: "The principal is the token's claims",
    level: "required",
    statement:
      "The server takes `currentUser` from the verified token alone: the `user` field `id` from `sub`, and every other field from the claim the model's `auth { claims: … }` maps it to, or else the claim named like the field. A claim the token does not carry is the field's null; a token missing a required claim is refused with 401. A tenant is named only by its claim value: the server does not require a tenant, user or role to exist before a token names it.",
    why: "The model's gates and tenancy read `currentUser.<field>`. The gate mints every tenant, role and user it needs by choosing claim values, fresh for each run, so it never depends on accounts that exist on the server.",
    config: [],
  },
  {
    id: "H4-ids",
    title: "Server-generated UUID ids",
    level: "required",
    statement:
      "The server generates every aggregate id itself, as a UUID string (`format: uuid` in the reference document), and never stores an id a request chose. A well-formed UUID the server never issued names no row.",
    why: "The gate names a missing row with a fresh UUID. That is how it proves a row outside the caller's scope answers exactly like a missing one, and that a gate is checked before the row is loaded.",
    config: [],
  },
  {
    id: "H5-reset",
    title: "Reset entry",
    level: "optional",
    statement: `\`POST <baseUrl>${RUNTIME_ROUTES.testReset}\` with header \`${RUNTIME_HEADERS.testResetToken}: <token>\` returns the server to its just-deployed state (every row the gate wrote is gone) and answers 2xx; a wrong token answers 403. Served only when the operator enables it, never in production.`,
    why: "Not needed by the probes: each run writes its rows under tenant claims nobody else uses and asserts only on those rows. A reset lets one server be judged many times without the rows of earlier runs accumulating in aggregates every tenant shares (`crossTenant`, the tenant registry); when the config names `reset.token`, the gate calls it once before the run.",
    config: ["reset.token", "reset.path"],
  },
  {
    id: "H6-clock",
    title: "Test clock entry",
    level: "optional",
    statement: `\`POST <baseUrl>${RUNTIME_ROUTES.testClock}\` with header \`${RUNTIME_HEADERS.testResetToken}: <token>\`: the body \`{ "ms": n }\` moves the server's clock forward by n milliseconds and answers 2xx once what came due has run (each timer whose boundary fell inside fires once); \`{ "reset": true }\` puts the clock back on the wall clock. Token expiry stays on the wall clock. A wrong token answers 403. Served only when the operator enables it, never in production.`,
    why: "Needed only by a model whose `test e2e` suite writes `advance` (run with `--suite`): without it those blocks fail. The probes never move time.",
    config: ["reset.token"],
  },
  {
    id: "H7-delivery",
    title: "Delivery test entries",
    level: "optional",
    statement: `With header \`${RUNTIME_HEADERS.testResetToken}: <token>\`: \`POST <baseUrl>${RUNTIME_ROUTES.testSettle}\` with \`{}\` answers once no listener is still owed a delivery, as \`{ "settled": true, "parked": [{ "type", "destination", "error" }] }\` listing what parked since the last answer (\`settled: false\` when it gave up waiting; \`{ "forget": true }\` reports nothing and forgets what parked); \`POST <baseUrl>${RUNTIME_ROUTES.testFailSend}\` makes the workflow sends named in \`{ "records": ["<Context>.<Record>"] }\` fail until \`{ "clear": true }\`. A wrong token answers 403. Served only when the operator enables it, never in production.`,
    why: "Needed only by a model whose `test e2e` suite writes `settle`, `toPark` or `fail send` (run with `--suite`): without them those blocks fail. The probes use neither.",
    config: ["reset.token"],
  },
  {
    id: "H8-member",
    title: "Test member entry",
    level: "optional",
    statement: `\`POST <baseUrl>${RUNTIME_ROUTES.testMember}\` with header \`${RUNTIME_HEADERS.testResetToken}: <token>\`: the body \`{ "user", "tenant", "role", "email" }\` (\`email\` may be null) gives that person one active membership in that tenant with that role, replacing the role of the one they hold, and answers 2xx. A wrong token answers 403. Served only when the operator enables it, never in production.`,
    why: "Needed only by a model that binds a membership and whose `test e2e` suite names a role (`as { role: … }`, run with `--suite`): without it those blocks fail. The probes seat their members through the model's own invite.",
    config: ["reset.token"],
  },
];

/** What the gate deliberately does NOT need, each with the reason. */
export const HARNESS_NOT_REQUIRED: readonly { readonly item: string; readonly why: string }[] = [
  {
    item: "A database URL, a migration runner, a schema in a given place",
    why: "The gate reaches the server only through its HTTP surface; how the server stores rows is its own business.",
  },
  {
    item: "A test-auth header or a built-in principal",
    why: "Callers are presented as signed tokens from the gate's issuer (H2).",
  },
  {
    item: "Seed data, or a seed entry",
    why: "The gate creates every row it reads through the model's own create operations, as the principal that owns it. An aggregate no operation creates is reported as not probed, never failed.",
  },
  {
    item: "Port, process or environment-variable names",
    why: "The config names the base URL; when the gate starts the server (`server.command`) it passes the issuer settings under the variable names the config gives.",
  },
  {
    item: "Loom's runtime, Node.js, or any generated code",
    why: "The gate is a client. It runs next to the server, not inside it.",
  },
];

/** A harness config: what a team writes to point the gate at its server. */
export interface HarnessConfig {
  /** The contract version the server implements. */
  readonly harnessContract: number;
  readonly baseUrl: string;
  /** The backend deployable the server implements; optional when the model
   *  has one backend deployable. */
  readonly deployable?: string;
  readonly issuer?: {
    /** Bind address of the gate's issuer (default `127.0.0.1`). */
    readonly host?: string;
    /** Port of the gate's issuer; fixed so a server started beforehand can
     *  name it (default: any free port, which needs `server.command`). */
    readonly port?: number;
    /** The `azp` of every token, and the client id a server's verifier may
     *  require (default `loom-conformance`). */
    readonly clientId?: string;
    /** The `aud` of every token (default: none). */
    readonly audience?: string;
  };
  readonly reset?: { readonly token: string; readonly path?: string };
  /** Let the gate start the server after its issuer is up, and stop it after
   *  the run.  `{issuer}`, `{clientId}`, `{audience}` and `{port}` in `env`
   *  values and `command` are replaced with the run's values. */
  readonly server?: {
    readonly command: string;
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
    /** A path that answers 2xx once the server is up (default `/ready`). */
    readonly readyPath?: string;
    /** Milliseconds to wait for it (default 60000). */
    readonly readyTimeoutMs?: number;
  };
}

/** One problem with a harness config, with the key it is about. */
export interface HarnessConfigProblem {
  readonly key: string;
  readonly message: string;
}

/** Check a parsed harness config against the contract; answers the problems,
 *  empty when it is usable. */
export function checkHarnessConfig(raw: unknown): HarnessConfigProblem[] {
  const out: HarnessConfigProblem[] = [];
  if (!isObject(raw)) return [{ key: "", message: "the config is not a JSON object" }];
  const known = new Set(["harnessContract", "baseUrl", "deployable", "issuer", "reset", "server"]);
  for (const k of Object.keys(raw)) {
    if (!known.has(k) && !k.startsWith("//")) out.push({ key: k, message: "unknown key" });
  }
  if (!HARNESS_ACCEPTED_VERSIONS.includes(raw.harnessContract as number)) {
    out.push({
      key: "harnessContract",
      message: `this gate implements harness contract version ${HARNESS_CONTRACT_VERSION}; the config names ${JSON.stringify(raw.harnessContract)}`,
    });
  }
  if (typeof raw.baseUrl !== "string" || !/^https?:\/\/[^/]/.test(raw.baseUrl)) {
    out.push({ key: "baseUrl", message: "an absolute http(s) URL is required" });
  }
  if (raw.deployable !== undefined && typeof raw.deployable !== "string") {
    out.push({ key: "deployable", message: "a deployable name is a string" });
  }
  if (raw.issuer !== undefined) {
    if (!isObject(raw.issuer)) out.push({ key: "issuer", message: "an object is required" });
    else {
      const { port, host, clientId, audience } = raw.issuer;
      if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0)) {
        out.push({ key: "issuer.port", message: "a TCP port number is required" });
      }
      for (const [k, v] of [
        ["host", host],
        ["clientId", clientId],
        ["audience", audience],
      ] as const) {
        if (v !== undefined && typeof v !== "string") {
          out.push({ key: `issuer.${k}`, message: "a string is required" });
        }
      }
    }
  }
  if (raw.reset !== undefined) {
    if (!isObject(raw.reset) || typeof raw.reset.token !== "string" || raw.reset.token === "") {
      out.push({ key: "reset.token", message: "a non-empty token is required" });
    } else if (raw.reset.path !== undefined && typeof raw.reset.path !== "string") {
      out.push({ key: "reset.path", message: "a path string is required" });
    }
  }
  if (raw.server !== undefined) {
    if (!isObject(raw.server) || typeof raw.server.command !== "string") {
      out.push({ key: "server.command", message: "a command string is required" });
    } else if (raw.server.env !== undefined) {
      const env = raw.server.env;
      if (!isObject(env) || Object.values(env).some((v) => typeof v !== "string")) {
        out.push({ key: "server.env", message: "an object of string values is required" });
      }
    }
  }
  const issuerPort = isObject(raw.issuer) ? raw.issuer.port : undefined;
  if (out.length === 0 && raw.server === undefined && issuerPort === undefined) {
    out.push({
      key: "issuer.port",
      message:
        "a server the gate does not start must already trust the gate's issuer: name `issuer.port` (or let the gate start the server with `server.command`)",
    });
  }
  return out;
}

/** A usable harness config, or the problems that make it unusable. */
export function parseHarnessConfig(
  raw: unknown,
): { readonly config: HarnessConfig } | { readonly problems: HarnessConfigProblem[] } {
  const problems = checkHarnessConfig(raw);
  return problems.length > 0 ? { problems } : { config: raw as HarnessConfig };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The machine-readable contract: what `docs/harness-contract.json` holds. */
export function harnessContractDocument(): Record<string, unknown> {
  return {
    harnessContract: HARNESS_CONTRACT_VERSION,
    requirements: HARNESS_REQUIREMENTS.map((r) => ({ ...r, config: [...r.config] })),
    notRequired: HARNESS_NOT_REQUIRED.map((n) => ({ ...n })),
    tokens: {
      alg: "RS256",
      discovery: "<issuer>/.well-known/openid-configuration",
      claims: {
        iss: "the issuer URL",
        sub: "the caller's `user.id`, a fresh UUID per principal",
        azp: "issuer.clientId",
        aud: "issuer.audience, else issuer.clientId; under the claim the model's `audienceClaim:` names, when it names one",
        token_use:
          "`access`, only for a model whose provider sets it (`provider: cognito`); any other value is refused",
        "<field>":
          "one claim per other `user` field, under the name `auth { claims: … }` maps it to, else the field name",
      },
    },
    configSchema: HARNESS_CONFIG_SCHEMA,
  };
}

/** JSON Schema of a harness config. */
const HARNESS_CONFIG_SCHEMA: Record<string, unknown> = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Loom conformance harness config",
  type: "object",
  required: ["harnessContract", "baseUrl"],
  additionalProperties: false,
  patternProperties: { "^//": {} },
  properties: {
    harnessContract: { enum: [...HARNESS_ACCEPTED_VERSIONS] },
    baseUrl: { type: "string", format: "uri" },
    deployable: { type: "string" },
    issuer: {
      type: "object",
      additionalProperties: false,
      properties: {
        host: { type: "string" },
        port: { type: "integer", minimum: 1 },
        clientId: { type: "string" },
        audience: { type: "string" },
      },
    },
    reset: {
      type: "object",
      required: ["token"],
      additionalProperties: false,
      properties: { token: { type: "string", minLength: 1 }, path: { type: "string" } },
    },
    server: {
      type: "object",
      required: ["command"],
      additionalProperties: false,
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
        readyPath: { type: "string" },
        readyTimeoutMs: { type: "integer", minimum: 1 },
      },
    },
  },
};

/** A stable digest of the contract's text: a change to it without a version
 *  bump fails `test/conformance/harness-contract.test.ts`. */
export function harnessContractDigest(): string {
  const text = JSON.stringify([HARNESS_REQUIREMENTS, HARNESS_NOT_REQUIRED, HARNESS_CONFIG_SCHEMA]);
  // FNV-1a, 32-bit: enough to notice an edit; not a security property.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
