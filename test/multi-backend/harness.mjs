// The multi-backend harness's booted half: generate ONE member's variant of a
// fixture (`topology.mjs variantFor`), boot the GENERATED docker-compose stack
// as emitted — its own compose project, its own database, its own redis — and
// drive the same request script against it over HTTP, SQL and redis.
//
// Nothing here knows a backend's language.  Every backend is a compose service
// built from its own generated Dockerfile; the harness talks to the published
// api port, the postgres and the redis — the same wiring a user boots.
//
// `runScript` returns what the member answered and what it got wrong on its own:
//   * wire     — every step's status, `x-cache-status` and normalised body (and
//                the stored cache entry's key and fingerprint), for the caller
//                to hold to the golden — the same script on every member, so
//                equal recordings mean the members are interchangeable behind
//                the api;
//   * database — the null-consistency CHECK refuses a half-absent optional
//                value object, and rows written straight to the table read
//                back with the absence rule;
//   * cache    — a read after a flush goes to the database and the next one is
//                a hit; a stored entry answers its stored body after the row
//                changed under it, replaying the stored etag; each of the six
//                unreadable entry shapes is a miss and then, once the miss
//                replaced it, a hit.

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

export const CACHE_STATUS_HEADER = "x-cache-status";

const PG_PORT = Number(process.env.LOOM_MB_PG_PORT ?? 55432);
const REDIS_PORT = Number(process.env.LOOM_MB_REDIS_PORT ?? 56379);

// --------------------------------------------------------------------------
// The stack.

/** The emitted compose file's facts the harness needs: the host port the
 *  deployable's api is published on, and the database its DATABASE_URL names. */
export function composeFacts(composeText, service) {
  const at = composeText.indexOf(`\n  ${service}:\n`);
  if (at < 0) throw new Error(`multi-backend: no compose service ${service}`);
  const rest = composeText.slice(at + service.length + 5);
  const end = rest.search(/\n {2}\S/);
  const block = end < 0 ? rest : rest.slice(0, end);
  const port = /-\s*"(\d+):\d+"/.exec(block)?.[1];
  // Every backend names its database in its own env shape — a URL ending in
  // `:5432/<db>` (node, python, java, elixir) or `Database=<db>` (.NET).
  const database = /(?::5432\/|Database=)(\w+)/.exec(block)?.[1];
  if (!port || !database)
    throw new Error(`multi-backend: compose service ${service} publishes no port or names no database`);
  return { port: Number(port), database };
}

/** Publish the store's two ports for the harness, beside the emitted file. */
function writeOverride(out) {
  const file = join(out, "docker-compose.multi-backend.yml");
  writeFileSync(
    file,
    [
      "services:",
      "  db:",
      `    ports: ["${PG_PORT}:5432"]`,
      "  hot:",
      `    ports: ["${REDIS_PORT}:6379"]`,
      "",
    ].join("\n"),
  );
  return file;
}

/** Behind an HTTPS proxy, Gradle in the build stage needs the proxy as JVM
 *  properties (it ignores HTTPS_PROXY), and LOOM_E2E_GRADLE_INIT=<init script>
 *  resolves Maven Central through a mirror (a proxy that rate-limits
 *  repo.maven.apache.org answers 429) — the same adaptation the lifecycle leg
 *  makes.  Inert without a proxy, so a plain runner builds the Dockerfile as
 *  emitted.  Returns the extra `docker build` arguments. */
function adaptGradleForProxy(dir) {
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const dockerfile = join(dir, "Dockerfile");
  if (!proxy || !existsSync(dockerfile)) return [];
  let text = readFileSync(dockerfile, "utf8");
  if (!text.includes("gradle --no-daemon")) return [];
  const init = process.env.LOOM_E2E_GRADLE_INIT;
  if (init && !text.includes("mirror.init.gradle.kts")) {
    mkdirSync(join(dir, "certs"), { recursive: true });
    copyFileSync(init, join(dir, "certs", "mirror.init.gradle.kts"));
    text = text.replaceAll("gradle --no-daemon", "gradle --no-daemon -I /tmp/extra-certs/mirror.init.gradle.kts");
  }
  if (!text.includes("ARG JAVA_TOOL_OPTIONS")) text = text.replace(/^(FROM .* AS build)$/m, "$1\nARG JAVA_TOOL_OPTIONS");
  writeFileSync(dockerfile, text);
  const url = new URL(proxy);
  return ["--build-arg", `JAVA_TOOL_OPTIONS=-Dhttps.proxyHost=${url.hostname} -Dhttps.proxyPort=${url.port}`];
}

/** One member's stack: `out` is the generated tree, `service` its one backend
 *  deployable. */
export function makeStack({ project, out, service }) {
  const override = writeOverride(out);
  const facts = composeFacts(readFileSync(join(out, "docker-compose.yml"), "utf8"), service);
  const compose = (args, opts = {}) =>
    execSync(`docker compose -p ${project} -f docker-compose.yml -f ${override} ${args}`, {
      cwd: out,
      stdio: "pipe",
      encoding: "utf8",
      timeout: 900_000,
      ...opts,
    });
  return {
    service,
    base: `http://localhost:${facts.port}`,
    compose,
    /** Build the member's image under the tag compose looks for, so `up` needs
     *  no build.  Host networking and the caller's proxy reach the package
     *  registries from a sandbox; on a plain runner both are inert.  Returns
     *  the build's seconds. */
    build() {
      const proxy = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].flatMap((k) =>
        process.env[k] ? ["--build-arg", `${k}=${process.env[k]}`] : [],
      );
      const caDir = process.env.LOOM_E2E_CA_DIR;
      const dir = join(out, service);
      if (caDir && existsSync(caDir)) {
        mkdirSync(join(dir, "certs"), { recursive: true });
        for (const crt of readdirSync(caDir).filter((f) => f.endsWith(".crt")))
          copyFileSync(join(caDir, crt), join(dir, "certs", crt));
      }
      const javaArgs = adaptGradleForProxy(dir);
      const t0 = Date.now();
      execFileSync(
        "docker",
        [
          "build",
          "--network",
          "host",
          ...proxy,
          ...(proxy.length > 0 ? ["--build-arg", "NO_PROXY=localhost", "--build-arg", "no_proxy=localhost"] : []),
          ...javaArgs,
          "-t",
          `${project}-${service}`,
          dir,
        ],
        { stdio: process.env.LOOM_MB_QUIET_BUILD === "1" ? "pipe" : "inherit", timeout: 1_800_000 },
      );
      return Math.round((Date.now() - t0) / 1000);
    },
    up() {
      compose("up -d --no-build");
    },
    down() {
      try {
        compose("down -v --remove-orphans");
      } catch {
        /* best effort */
      }
    },
    diagnostics() {
      try {
        return `${compose("ps -a")}\n${compose("logs --tail=120")}`;
      } catch (e) {
        return String(e);
      }
    },
    /** One SQL statement through the db container's psql; rows as text. */
    sql(statement) {
      return compose(
        `exec -T db psql -U postgres -d ${facts.database} -At -v ON_ERROR_STOP=1 -c ${JSON.stringify(statement)}`,
      ).trim();
    },
  };
}

/** Wait until compose reports the member healthy — by the healthcheck the
 *  generated compose file declares. */
export async function waitUp(stack, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let health = "absent";
  while (Date.now() < deadline) {
    const lines = stack.compose("ps --all --format json").trim().split("\n").filter(Boolean);
    const c = lines.map((l) => JSON.parse(l)).find((x) => x.Service === stack.service);
    health = c ? c.Health || c.State : "absent";
    if (health === "healthy") return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`${stack.service} not healthy (${health})`);
}

// --------------------------------------------------------------------------
// Redis — a minimal RESP client, so the harness needs no client library.

function encode(args) {
  return `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join("")}`;
}

/** Parse one RESP reply at `buf[i]`; `[value, next]`, or null when incomplete. */
function parse(buf, i = 0) {
  const nl = buf.indexOf("\r\n", i);
  if (nl < 0) return null;
  const type = String.fromCharCode(buf[i]);
  const head = buf.toString("utf8", i + 1, nl);
  if (type === "+") return [head, nl + 2];
  if (type === "-") return [new Error(head), nl + 2];
  if (type === ":") return [Number(head), nl + 2];
  if (type === "$") {
    const n = Number(head);
    if (n < 0) return [null, nl + 2];
    if (buf.length < nl + 2 + n + 2) return null;
    return [buf.toString("utf8", nl + 2, nl + 2 + n), nl + 2 + n + 2];
  }
  if (type === "*") {
    const n = Number(head);
    const items = [];
    let at = nl + 2;
    for (let k = 0; k < n; k++) {
      const r = parse(buf, at);
      if (!r) return null;
      items.push(r[0]);
      at = r[1];
    }
    return [items, at];
  }
  throw new Error(`redis: unexpected reply type ${type}`);
}

export function redis(...args) {
  return new Promise((resolve, reject) => {
    const sock = createConnection({ host: "127.0.0.1", port: REDIS_PORT });
    let buf = Buffer.alloc(0);
    sock.setTimeout(10_000, () => sock.destroy(new Error("redis: timeout")));
    sock.on("error", reject);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const r = parse(buf);
      if (!r) return;
      sock.end();
      if (r[0] instanceof Error) reject(r[0]);
      else resolve(r[0]);
    });
    sock.on("connect", () => sock.write(encode(args)));
  });
}

// --------------------------------------------------------------------------
// HTTP.

export async function call(stack, method, path, body) {
  const r = await fetch(`${stack.base}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: r.status, json, text, headers: r.headers };
}

// --------------------------------------------------------------------------
// Comparing answers.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A body with what legitimately differs between two runs taken out: every
 *  `id` value and every uuid-shaped string becomes `<id>`. */
export function normaliseBody(value, key) {
  if (Array.isArray(value)) return value.map((v) => normaliseBody(v));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normaliseBody(v, k)]));
  if (typeof value === "string" && (key === "id" || UUID.test(value))) return "<id>";
  return value;
}

/** The recorded form of one answer. */
function observe(step, res) {
  return {
    step,
    status: res.status,
    cache: res.headers.get(CACHE_STATUS_HEADER),
    body: res.json === undefined ? res.text : normaliseBody(res.json),
  };
}

/** Deep difference between two JSON values, as `path: a ≠ b` lines. */
export function jsonDiff(a, b, path = "$") {
  if (Array.isArray(a) && Array.isArray(b)) {
    const lines = a.length !== b.length ? [`${path}.length: ${a.length} ≠ ${b.length}`] : [];
    for (let i = 0; i < Math.min(a.length, b.length); i++) lines.push(...jsonDiff(a[i], b[i], `${path}[${i}]`));
    return lines;
  }
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => {
      if (!(k in a)) return [`${path}.${k}: absent ≠ ${JSON.stringify(b[k])}`];
      if (!(k in b)) return [`${path}.${k}: ${JSON.stringify(a[k])} ≠ absent`];
      return jsonDiff(a[k], b[k], `${path}.${k}`);
    });
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [`${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`];
}

/** Every difference between a member's recording and the golden, as
 *  `{name, error}` failures named `<member>: <step>` — the shape the
 *  behavioural tier's `settle` judges. */
export function compareWire(key, golden, observed) {
  const failures = [];
  const byStep = new Map(observed.map((o) => [o.step, o]));
  for (const g of golden) {
    const o = byStep.get(g.step);
    if (!o) {
      failures.push({ name: `${key}: ${g.step}`, error: "step missing from the recording" });
      continue;
    }
    const diff = jsonDiff(g, o);
    if (diff.length > 0) failures.push({ name: `${key}: ${g.step}`, error: `differs from the golden: ${diff.join("; ")}` });
  }
  const known = new Set(golden.map((g) => g.step));
  for (const o of observed)
    if (!known.has(o.step)) failures.push({ name: `${key}: ${o.step}`, error: "step absent from the golden" });
  return failures;
}

// --------------------------------------------------------------------------
// The script.

/** The two orders the script creates: one with the optional value object and
 *  a contained part, one with neither. */
const ORDERS = [
  { shape: "full", create: { code: "F-1", total: { amount: 40, currency: "EUR" }, lead: { days: 3 } }, line: { sku: "S-1", qty: 2 } },
  { shape: "bare", create: { code: "B-1", total: { amount: 5, currency: "USD" } } },
];

/** Rows of the optional `lead` value object written straight to the table,
 *  each with what every member must read it as. */
const ABSENCE_ROWS = [
  {
    shape: "required leaf set, optional leaf NULL",
    set: "lead_days = 3, lead_note = NULL",
    reads: (lead) => lead?.days === 3 && (lead?.note ?? null) === null,
  },
  {
    shape: "every leaf NULL",
    set: "lead_days = NULL, lead_note = NULL",
    reads: (lead) => lead === null || lead === undefined,
  },
];

/** The six entry shapes a member must read as a miss (CACHE_ENTRY,
 *  `src/ir/plan/cache.ts`): `fp` is the scope fingerprint the stored entry
 *  used, `body` a valid answer's body text. */
export const UNREADABLE = [
  ["not JSON", () => "{not json"],
  ["an array", () => "[]"],
  ["a string answer", (fp) => JSON.stringify({ [fp]: "answer" })],
  ["a non-string body", (fp, body) => JSON.stringify({ [fp]: { body: JSON.parse(body), etag: null } })],
  ["a numeric etag", (fp, body) => JSON.stringify({ [fp]: { body, etag: 7 } })],
  ["a non-JSON body text", (fp) => JSON.stringify({ [fp]: { body: "{oops", etag: null } })],
];

/** The order table, schema-qualified — wherever the member's migrations put it. */
function orderTable(stack) {
  const t = stack.sql(
    "SELECT table_schema || '.' || table_name FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'code' AND table_schema NOT IN ('pg_catalog', 'information_schema')",
  );
  if (!t || t.includes("\n")) throw new Error(`expected one orders table, found ${JSON.stringify(t)}`);
  return t;
}

/** The one entry key the redis holds for `id`. */
async function entryKeyOf(id) {
  const keys = (await redis("KEYS", `*${id}`)) ?? [];
  if (keys.length !== 1) throw new Error(`expected one cache entry for ${id}, found ${JSON.stringify(keys)}`);
  return keys[0];
}

/**
 * Drive the request script against one member's stack.  Returns the recording
 * the caller holds to the golden, and the member's own `database` and `cache`
 * failures.  `expectEtag` — the member is documented to send an ETag on
 * `GET /{id}` (node, docs/resources.md), so its replay cells must observe one.
 */
export async function runScript(stack, { expectEtag = false } = {}) {
  const wire = [];
  const failures = { database: [], cache: [] };
  const cells = { database: 0, cache: 0 };
  const fail = (check, name, error) => failures[check].push({ name, error });
  const record = (step, res) => {
    wire.push(observe(step, res));
    return res;
  };

  // Writes and reads, recorded for the golden; the read after a flush must go
  // to the database and the next one must be a hit.
  const written = [];
  for (const o of ORDERS) {
    const created = record(`${o.shape}: create`, await call(stack, "POST", "/api/orders", o.create));
    const id = created.json?.id;
    if (created.status !== 201 || typeof id !== "string") continue;
    if (o.line) record(`${o.shape}: add_line`, await call(stack, "POST", `/api/orders/${id}/add_line`, o.line));
    await redis("FLUSHALL");
    const first = record(`${o.shape}: read after a flush`, await call(stack, "GET", `/api/orders/${id}`));
    const again = record(`${o.shape}: read again`, await call(stack, "GET", `/api/orders/${id}`));
    cells.cache++;
    if (first.headers.get(CACHE_STATUS_HEADER) !== "miss")
      fail("cache", `${o.shape}: read after a flush`, `${CACHE_STATUS_HEADER}: ${first.headers.get(CACHE_STATUS_HEADER)} (expected miss)`);
    else if (again.headers.get(CACHE_STATUS_HEADER) !== "hit")
      fail("cache", `${o.shape}: read again`, `${CACHE_STATUS_HEADER}: ${again.headers.get(CACHE_STATUS_HEADER)} (expected hit)`);
    written.push({ shape: o.shape, id });
  }

  const table = orderTable(stack);

  // An optional value object stored as columns is absent exactly when its
  // required leaves are NULL, and the CHECK refuses a row whose required
  // leaves are NULL while an optional one is set.
  const seeded = written[0];
  if (seeded) {
    cells.database++;
    try {
      stack.sql(`UPDATE ${table} SET lead_days = NULL, lead_note = 'orphan' WHERE id = '${seeded.id}'`);
      fail("database", "absence: required leaf NULL, optional leaf set", "the database accepted the row");
    } catch {
      // refused by the null-consistency CHECK, as it must be
    }
    for (const row of ABSENCE_ROWS) {
      cells.database++;
      stack.sql(`UPDATE ${table} SET ${row.set} WHERE id = '${seeded.id}'`);
      await redis("FLUSHALL");
      const read = record(`absence: ${row.shape}`, await call(stack, "GET", `/api/orders/${seeded.id}`));
      if (read.status !== 200) fail("database", `absence: ${row.shape}`, `GET → ${read.status} ${read.text.slice(0, 200)}`);
      else if (!row.reads(read.json?.lead))
        fail("database", `absence: ${row.shape}`, `lead read as ${JSON.stringify(read.json?.lead)}`);
    }
  }

  // A stored entry answers its stored body after the row changed under it,
  // replaying the stored etag.  The entry's key and fingerprint are recorded,
  // so every member stores the same entry for the same read.
  {
    cells.cache++;
    const name = "stored entry answers after the row changed";
    const created = await call(stack, "POST", "/api/orders", { code: "C-1", total: { amount: 1, currency: "EUR" } });
    const id = created.json?.id;
    if (created.status !== 201 || typeof id !== "string") fail("cache", name, `create → ${created.status}`);
    else {
      await redis("FLUSHALL");
      const stored = await call(stack, "GET", `/api/orders/${id}`);
      const key = await entryKeyOf(id).catch((e) => e);
      if (key instanceof Error) fail("cache", name, key.message);
      else {
        let fp;
        try {
          [fp] = Object.keys(JSON.parse(await redis("GET", key)));
        } catch (e) {
          fail("cache", name, `the miss stored an unreadable entry: ${e.message}`);
        }
        wire.push({ step: "cache entry", key: key.replaceAll(id, "<id>"), fingerprint: fp?.replaceAll(id, "<id>") ?? null });
      }
      stack.sql(`UPDATE ${table} SET code = 'under-the-cache' WHERE id = '${id}'`);
      const hit = await call(stack, "GET", `/api/orders/${id}`);
      if (hit.status !== 200 || hit.headers.get(CACHE_STATUS_HEADER) !== "hit")
        fail("cache", name, `answered ${hit.status} ${CACHE_STATUS_HEADER}: ${hit.headers.get(CACHE_STATUS_HEADER)}`);
      else {
        const diff = jsonDiff(stored.json, hit.json);
        if (diff.length > 0) fail("cache", name, `hit body differs from the stored one: ${diff.join("; ")}`);
        const etag = stored.headers.get("etag");
        if (etag !== null && hit.headers.get("etag") !== etag)
          fail("cache", name, `stored etag ${etag} not replayed (got ${hit.headers.get("etag")})`);
        if (etag === null && expectEtag)
          fail("cache", "etag replay", "the read carried no etag, so no hit was checked for replaying one");
      }
    }
  }

  // Unreadable entries: each shape is a miss, and the miss replaces it, so the
  // next read is a hit.
  for (const [shape, make] of UNREADABLE) {
    cells.cache++;
    const name = `unreadable ${shape}`;
    const created = await call(stack, "POST", "/api/orders", { code: "U-1", total: { amount: 2, currency: "EUR" } });
    const id = created.json?.id;
    await redis("FLUSHALL");
    const first = await call(stack, "GET", `/api/orders/${id}`);
    const key = await entryKeyOf(id).catch((e) => e);
    if (key instanceof Error) {
      fail("cache", name, key.message);
      continue;
    }
    // The fingerprint is whatever key the member's own miss stored its answer
    // under; the shapes are built around the body text it answered.
    let fp;
    try {
      [fp] = Object.keys(JSON.parse(await redis("GET", key)));
    } catch (e) {
      fail("cache", name, `the miss stored an unreadable entry: ${e.message}`);
      continue;
    }
    await redis("SET", key, make(fp, first.text));
    const miss = await call(stack, "GET", `/api/orders/${id}`);
    if (miss.status !== 200 || miss.headers.get(CACHE_STATUS_HEADER) !== "miss") {
      fail("cache", name, `answered ${miss.status} ${CACHE_STATUS_HEADER}: ${miss.headers.get(CACHE_STATUS_HEADER)} (expected 200 miss)`);
      continue;
    }
    const diff = jsonDiff(first.json, miss.json);
    if (diff.length > 0) fail("cache", name, `the miss answered another body: ${diff.join("; ")}`);
    const again = await call(stack, "GET", `/api/orders/${id}`);
    if (again.headers.get(CACHE_STATUS_HEADER) !== "hit")
      fail("cache", name, `the miss did not replace the entry: next read ${CACHE_STATUS_HEADER}: ${again.headers.get(CACHE_STATUS_HEADER)}`);
  }

  return { wire, failures, cells };
}
