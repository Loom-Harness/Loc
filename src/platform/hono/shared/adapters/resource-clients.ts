// hono/shared ResourceAdapters — boot-time client modules for the
// non-persistence infrastructure kinds (objectStore / queue / api).
//
// Each adapter emits a self-contained `resources/<sourceType>.ts`
// module: imports at the top, then one exported client handle per
// resource the deployable wires.  No call-sites — domain logic reaches
// these clients through a workflow-level surface designed later
// (RFC §).  kind/sourceType compatibility is checked by
// `checkDataSource` against the sourceType registry (`util/source-types.ts`),
// the one source of truth.  These adapters carry no `supports()` mirror of it —
// see `generator/_adapters/persistence-surface.ts` for why.

import type { Lines, ResourceAdapter } from "../../../../generator/_adapters/index.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { PORT_CALL_TIMEOUT_MS } from "../../../../ir/plan/index.js";
import type { DataSourceIR, StorageIR } from "../../../../ir/types/loom-ir.js";
import {
  RESOURCE_HOST_ENV,
  resourceEnvBase,
  resourceEnvDirVar,
  resourceEnvEndpointVar,
  resourceSidecarUrl,
} from "../../../../util/resource-env.js";
import { JOIN_URL_TS } from "./join-url.js";

/** A verb helper whose body runs as a call on an outside system: 502 when it
 *  fails or runs past the limit.  A body that hands its client `signal` ends the
 *  call at the limit; any other is only no longer waited for. */
function verb(resource: string, op: string, signature: string, body: readonly string[]): string[] {
  const signal = body.some((l) => /\bsignal\b/.test(l)) ? "signal" : "";
  return outside(T.upstreamCall, resource, op, signature, signal, body);
}

/** A verb helper that moves a file's bytes, which take as long as the file is large.
 *  A client that speaks to a server bounds the silence instead (`SILENCE_LIMIT`). */
function bytesVerb(
  resource: string,
  op: string,
  signature: string,
  body: readonly string[],
): string[] {
  return outside(T.upstreamTransfer, resource, op, signature, "", body);
}

function outside(
  runner: string,
  resource: string,
  op: string,
  signature: string,
  runParam: string,
  body: readonly string[],
): string[] {
  return [
    `export async function ${resource}$${op}${signature} {`,
    `  return ${runner}(${JSON.stringify(resource)}, ${JSON.stringify(op)}, async (${runParam}) => {`,
    ...body.map((l) => `    ${l}`),
    `  });`,
    `}`,
    ``,
  ];
}

/** The S3 client's own limits: how long a server may take to accept the connection,
 *  and how long no byte may move in either direction. */
const SILENCE_LIMIT = `{ connectionTimeout: ${PORT_CALL_TIMEOUT_MS}, socketTimeout: ${PORT_CALL_TIMEOUT_MS} }`;

/** The emitted function that keeps the SDK from asking a silent store again.  The SDK
 *  repeats every `TimeoutError`, one behind a `cause` included, which would triple the wait. */
const GIVE_UP_ON_SILENCE = [
  `/** A store that stays silent is not asked again: the SDK repeats a call that fails`,
  ` *  as a \`TimeoutError\`. */`,
  `function giveUpOnSilence(client: S3Client): S3Client {`,
  `  client.middlewareStack.add(`,
  `    (next) => async (args) => {`,
  `      try {`,
  `        return await next(args);`,
  `      } catch (err) {`,
  `        if (err instanceof Error && err.name === "TimeoutError") throw new Error(err.message);`,
  `        throw err;`,
  `      }`,
  `    },`,
  `    { step: "deserialize", priority: "low", name: "giveUpOnSilence" },`,
  `  );`,
  `  return client;`,
  `}`,
];

/** Read a string `config` value from a storage by key. */
function cfg(store: StorageIR | undefined, key: string): string | undefined {
  const entry = store?.config?.find((c) => c.key === key);
  return entry && entry.value.kind === "string" ? entry.value.value : undefined;
}

/** `SALES_FILES`-style SCREAMING_SNAKE env-var base for a resource.
 *  Re-exported from the shared helper rather than re-derived: compose writes
 *  `<RESOURCE>_URL` through `resourceEnvUrlVar`, and a private copy of the rule
 *  here would drift from it silently (no compiler sees a string mismatch). */
const envBase = resourceEnvBase;

/** `SALES_FILES_URL`-style env var name for a resource's connection. */
function envVar(resourceName: string): string {
  return `${envBase(resourceName)}_URL`;
}

/** Resolve each resource to the physical store it `use:`s. */
function storeOf(resource: DataSourceIR, stores: readonly StorageIR[]): StorageIR | undefined {
  return stores.find((s) => s.name === resource.storageName);
}

/** The fallback connection URL for a sidecar-backed resource: the address
 *  compose gives the bound STORAGE's service (H-27 — the resource name is not
 *  a host). */
function sidecarUrl(r: DataSourceIR, type: "smtp" | "rabbitmq"): string {
  return resourceSidecarUrl(type, r.storageName) as string;
}

export const s3ResourceAdapter: ResourceAdapter = {
  name: "s3",
  emitProjectDeps: () => ({
    "@aws-sdk/client-s3": "3.1156.0",
    "@aws-sdk/s3-request-presigner": "3.1156.0",
  }),
  emitClientModule(resources, stores): Lines {
    const out: string[] = [
      `import {`,
      `  DeleteObjectCommand,`,
      `  GetObjectCommand,`,
      `  ListObjectsV2Command,`,
      `  PutObjectCommand,`,
      `  S3Client,`,
      `} from "@aws-sdk/client-s3";`,
      `import { getSignedUrl } from "@aws-sdk/s3-request-presigner";`,
      ``,
      ...GIVE_UP_ON_SILENCE,
      ``,
    ];
    for (const r of resources) {
      const store = storeOf(r, stores);
      const region = cfg(store, "region") ?? "us-east-1";
      const endpoint = cfg(store, "endpoint");
      const bucket = cfg(store, "bucket") ?? "";
      out.push(`// objectStore '${r.name}' → bucket ${JSON.stringify(bucket)}`);
      out.push(
        `export const ${r.name}Bucket = process.env.${envVar(r.name)}_BUCKET || ${JSON.stringify(bucket)};`,
      );
      // An S3-compatible endpoint (the dev MinIO sidecar, or the storage's
      // declared one) is addressed path-style; none set means AWS proper.
      out.push(
        `const ${r.name}Endpoint = process.env.${resourceEnvEndpointVar(r.name)} || ${endpoint ? JSON.stringify(endpoint) : "undefined"};`,
      );
      out.push(
        `// No answer and no byte for ${PORT_CALL_TIMEOUT_MS / 1000} seconds ends a call, however large its file is.`,
      );
      out.push(`export const ${r.name} = giveUpOnSilence(new S3Client({`);
      out.push(`  requestHandler: ${SILENCE_LIMIT},`);
      out.push(`  region: process.env.${envVar(r.name)}_REGION || ${JSON.stringify(region)},`);
      out.push(`  endpoint: ${r.name}Endpoint,`);
      out.push(`  forcePathStyle: ${r.name}Endpoint !== undefined,`);
      out.push(`}));`);
      out.push(``);
      // Verb helpers consumed by workflow bodies (`files.put`/`files.get`
      // → `<resource>$put`/`<resource>$get`).  These own the SDK mapping
      // so the call site stays vendor-neutral.  `body` is the `json`
      // payload (stored as a UTF-8 JSON string); `get` returns the
      // parsed json or `null` when the key is absent.
      const bucketKey = `Bucket: ${r.name}Bucket, Key: key`;
      out.push(
        ...verb(r.name, "put", "(key: string, body: unknown): Promise<void>", [
          `await ${r.name}.send(`,
          `  new PutObjectCommand({`,
          `    Bucket: ${r.name}Bucket,`,
          `    Key: key,`,
          `    Body: JSON.stringify(body),`,
          `    ContentType: "application/json",`,
          `  }),`,
          `  { abortSignal: signal },`,
          `);`,
        ]),
        ...verb(r.name, "get", "(key: string): Promise<unknown>", [
          `try {`,
          `  const res = await ${r.name}.send(new GetObjectCommand({ ${bucketKey} }), { abortSignal: signal });`,
          `  const text = await res.Body?.transformToString();`,
          `  return text ? JSON.parse(text) : null;`,
          `} catch (err) {`,
          `  if ((err as { name?: string }).name === "NoSuchKey") return null;`,
          `  throw err;`,
          `}`,
        ]),
        ...verb(r.name, "list", "(prefix: string): Promise<string[]>", [
          `const res = await ${r.name}.send(new ListObjectsV2Command({ Bucket: ${r.name}Bucket, Prefix: prefix }), { abortSignal: signal });`,
          `return (res.Contents ?? []).map((o) => o.Key ?? "").filter((k) => k.length > 0);`,
        ]),
        ...verb(r.name, "signedUrl", "(key: string): Promise<string>", [
          `return getSignedUrl(${r.name}, new GetObjectCommand({ ${bucketKey} }), { expiresIn: 3600 });`,
        ]),
        ...verb(r.name, "delete", "(key: string): Promise<void>", [
          `await ${r.name}.send(new DeleteObjectCommand({ ${bucketKey} }), { abortSignal: signal });`,
        ]),
        // Raw-bytes verbs consumed by the File upload/download endpoints.
        // Unlike `$put`/`$get` (which JSON-encode), these store the exact bytes
        // with their contentType, so a downloaded object streams back
        // byte-identical.
        ...bytesVerb(
          r.name,
          "putBytes",
          "(key: string, body: Uint8Array, contentType: string): Promise<void>",
          [
            `await ${r.name}.send(`,
            `  new PutObjectCommand({`,
            `    Bucket: ${r.name}Bucket,`,
            `    Key: key,`,
            `    Body: body,`,
            `    ContentType: contentType,`,
            `  }),`,
            `);`,
          ],
        ),
        ...bytesVerb(
          r.name,
          "getBytes",
          "(key: string): Promise<{ body: Uint8Array; contentType: string; size: number } | null>",
          [
            `try {`,
            `  const res = await ${r.name}.send(new GetObjectCommand({ ${bucketKey} }));`,
            `  const bytes = await res.Body?.transformToByteArray();`,
            `  if (!bytes) return null;`,
            `  return { body: bytes, contentType: res.ContentType ?? "application/octet-stream", size: bytes.byteLength };`,
            `} catch (err) {`,
            `  if ((err as { name?: string }).name === "NoSuchKey") return null;`,
            `  throw err;`,
            `}`,
          ],
        ),
      );
    }
    return out;
  },
};

/** localDisk — a dependency-free local-directory object store (M-T1.2).
 *  Stores each object's raw bytes under a data dir keyed by `key`, plus a
 *  sidecar `<key>.meta.json` carrying the contentType/size so a download
 *  round-trips its metadata.  Backs the File upload/download endpoints
 *  without any cloud SDK. */
export const localDiskResourceAdapter: ResourceAdapter = {
  name: "localDisk",
  emitProjectDeps: () => ({}),
  emitClientModule(resources): Lines {
    const out: string[] = [
      `import { promises as fs } from "node:fs";`,
      `import * as path from "node:path";`,
      ``,
    ];
    for (const r of resources) {
      out.push(`// objectStore '${r.name}' — local-directory store (raw bytes + sidecar meta).`);
      out.push(
        `export const ${r.name}Dir = process.env.${resourceEnvDirVar(r.name)} || path.join(process.cwd(), "data", ${JSON.stringify(r.name)});`,
      );
      out.push(``);
      out.push(`function ${r.name}$path(key: string): string {`);
      // Guard against path traversal: keys are minted server-side (uuids),
      // but a `GET /files/:key` param is caller-supplied, so keep the resolved
      // path inside the data dir.
      // The encoding is reversible (`%HH` per byte, `.` included so a key never
      // spells `..` or a sidecar name), which `$list` relies on to answer the
      // original keys.
      out.push(
        `  const safe = encodeURIComponent(key).replace(/[!'()*.]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());`,
      );
      out.push(`  return path.join(${r.name}Dir, safe);`);
      out.push(`}`);
      out.push(``);
      // Vendor-neutral JSON verbs (parity with s3's $put/$get) so workflow
      // bodies that reach the store keep working against localDisk.
      out.push(
        ...verb(r.name, "put", "(key: string, body: unknown): Promise<void>", [
          `await ${r.name}$putBytes(key, Buffer.from(JSON.stringify(body)), "application/json");`,
        ]),
        ...verb(r.name, "get", "(key: string): Promise<unknown>", [
          `const obj = await ${r.name}$getBytes(key);`,
          `return obj ? JSON.parse(Buffer.from(obj.body).toString("utf8")) : null;`,
        ]),
        ...verb(r.name, "list", "(prefix: string): Promise<string[]>", [
          `try {`,
          `  const names = await fs.readdir(${r.name}Dir);`,
          `  return names.filter((n) => !n.endsWith(".meta.json")).map((n) => decodeURIComponent(n)).filter((k) => k.startsWith(prefix)).sort();`,
          `} catch (err) {`,
          `  if ((err as { code?: string }).code === "ENOENT") return [];`,
          `  throw err;`,
          `}`,
        ]),
        ...verb(r.name, "delete", "(key: string): Promise<void>", [
          `await fs.rm(${r.name}$path(key), { force: true });`,
          `await fs.rm(${r.name}$path(key) + ".meta.json", { force: true });`,
        ]),
        // Raw-bytes verbs — the File endpoints' storage seam.
        ...bytesVerb(
          r.name,
          "putBytes",
          "(key: string, body: Uint8Array, contentType: string): Promise<void>",
          [
            `await fs.mkdir(${r.name}Dir, { recursive: true });`,
            `await fs.writeFile(${r.name}$path(key), body);`,
            `await fs.writeFile(${r.name}$path(key) + ".meta.json", JSON.stringify({ contentType, size: body.byteLength }));`,
          ],
        ),
        ...bytesVerb(
          r.name,
          "getBytes",
          "(key: string): Promise<{ body: Uint8Array; contentType: string; size: number } | null>",
          [
            `try {`,
            `  const body = await fs.readFile(${r.name}$path(key));`,
            `  let contentType = "application/octet-stream";`,
            `  try {`,
            `    const meta = JSON.parse(await fs.readFile(${r.name}$path(key) + ".meta.json", "utf8")) as { contentType?: string };`,
            `    if (meta.contentType) contentType = meta.contentType;`,
            `  } catch { /* no sidecar — fall back to octet-stream */ }`,
            `  return { body, contentType, size: body.byteLength };`,
            `} catch (err) {`,
            `  if ((err as { code?: string }).code === "ENOENT") return null;`,
            `  throw err;`,
            `}`,
          ],
        ),
      );
    }
    return out;
  },
};

export const rabbitmqResourceAdapter: ResourceAdapter = {
  name: "rabbitmq",
  // `amqplib` ships no bundled type declarations, so the queue client needs
  // `@types/amqplib` or the generated project fails strict tsc (TS7016).
  emitProjectDeps: () => ({ amqplib: "0.10.9", "@types/amqplib": "0.10.8" }),
  emitClientModule(resources): Lines {
    const out: string[] = [
      `import * as amqp from "amqplib";`,
      ``,
      `/** Resolves once the broker has confirmed the message \`send\` hands over.  A socket`,
      ` *  write is no proof: a broker that dies then loses the message without a word. */`,
      `function confirmed(send: (done: (err: unknown) => void) => unknown): Promise<void> {`,
      `  return new Promise((resolve, reject) => {`,
      `    send((err) => {`,
      `      if (err) reject(err instanceof Error ? err : new Error(String(err)));`,
      `      else resolve();`,
      `    });`,
      `  });`,
      `}`,
      ``,
    ];
    for (const r of resources) {
      out.push(`// queue '${r.name}' — channel opened by the first call and kept until it closes.`);
      out.push(
        `export const ${r.name}Url = process.env.${envVar(r.name)} || ${JSON.stringify(sidecarUrl(r, "rabbitmq"))};`,
      );
      out.push(`let ${r.name}Channel: Promise<amqp.ConfirmChannel> | undefined;`);
      out.push(`function ${r.name}$channel(): Promise<amqp.ConfirmChannel> {`);
      out.push(`  if (${r.name}Channel) return ${r.name}Channel;`);
      out.push(`  // The next call dials again.`);
      out.push(`  const forget = (): void => {`);
      out.push(`    if (${r.name}Channel === dialled) ${r.name}Channel = undefined;`);
      out.push(`  };`);
      out.push(`  const dialled = amqp.connect(${r.name}Url).then(async (conn) => {`);
      out.push(`    // An error nobody listens for would end the process.`);
      out.push(`    conn.on("error", () => undefined);`);
      out.push(`    conn.on("close", forget);`);
      out.push(`    const ch = await conn.createConfirmChannel();`);
      out.push(`    ch.on("error", () => undefined);`);
      out.push(`    ch.on("close", () => {`);
      out.push(`      forget();`);
      out.push(`      conn.close().catch(() => undefined);`);
      out.push(`    });`);
      out.push(`    return ch;`);
      out.push(`  });`);
      out.push(`  dialled.catch(forget);`);
      out.push(`  ${r.name}Channel = dialled;`);
      out.push(`  return dialled;`);
      out.push(`}`);
      out.push(``);
      // enqueue → default exchange, routing key = queue name (asserted).
      // stats → the queue's counters (`QueueStats`); asserting the queue
      // answers them and touches no message.  publish → named topic exchange.
      out.push(
        ...verb(r.name, "enqueue", "(message: unknown): Promise<void>", [
          `const ch = await ${r.name}$channel();`,
          `await ch.assertQueue("${r.name}", { durable: true });`,
          `await confirmed((done) => ch.sendToQueue("${r.name}", Buffer.from(JSON.stringify(message)), { persistent: true }, done));`,
        ]),
        ...verb(r.name, "stats", "(): Promise<{ depth: number; consumers: number }>", [
          `const ch = await ${r.name}$channel();`,
          `const q = await ch.assertQueue("${r.name}", { durable: true });`,
          `return { depth: q.messageCount, consumers: q.consumerCount };`,
        ]),
        ...verb(r.name, "publish", "(topic: string, message: unknown): Promise<void>", [
          `const ch = await ${r.name}$channel();`,
          `await ch.assertExchange("${r.name}", "topic", { durable: true });`,
          `await confirmed((done) => ch.publish("${r.name}", topic, Buffer.from(JSON.stringify(message)), { persistent: true }, done));`,
        ]),
      );
    }
    return out;
  },
};

export const restApiResourceAdapter: ResourceAdapter = {
  name: "restApi",
  emitProjectDeps: () => ({}),
  emitClientModule(resources, stores): Lines {
    const out: string[] = [...JOIN_URL_TS];
    for (const r of resources) {
      const baseUrl = cfg(storeOf(r, stores), "baseUrl") ?? "";
      out.push(`// api '${r.name}' — fetch-based client over the platform runtime.`);
      out.push(
        `export const ${r.name}BaseUrl = process.env.${envVar(r.name)} || ${JSON.stringify(baseUrl)};`,
      );
      out.push(``);
      out.push(
        ...verb(r.name, "get", "(path: string): Promise<unknown>", [
          `const res = await fetch(joinUrl(${r.name}BaseUrl, path), { signal });`,
          // A read is absent only when the thing is not there.
          `if (res.status === 404) return null;`,
          `if (!res.ok) throw new Error(\`${r.name} GET \${path} failed: \${res.status}\`);`,
          `return res.json();`,
        ]),
        ...verb(r.name, "post", "(path: string, body: unknown): Promise<unknown>", [
          `const res = await fetch(joinUrl(${r.name}BaseUrl, path), {`,
          `  method: "POST",`,
          `  headers: { "content-type": "application/json" },`,
          `  body: JSON.stringify(body),`,
          `  signal,`,
          `});`,
          `if (!res.ok) throw new Error(\`${r.name} POST \${path} failed: \${res.status}\`);`,
          `return res.json();`,
        ]),
      );
    }
    return out;
  },
};

/** The `from:` sender address for a mailer resource — env-overridable,
 *  defaulting to the `from` config on the bound storage. */
function mailFromLine(r: DataSourceIR, stores: readonly StorageIR[]): string {
  const from = cfg(storeOf(r, stores), "from") ?? "no-reply@example.test";
  return `export const ${r.name}From = process.env.${envBase(r.name)}_FROM || ${JSON.stringify(from)};`;
}

/** A mailer's `$send`.  A recipient the mailer refuses and a mail it cannot
 *  deliver fail as any other call on an outside system does. */
function mailSendFunction(r: DataSourceIR, send: readonly string[]): Lines {
  return verb(r.name, "send", "(to: string, subject: string, body: string): Promise<void>", send);
}

export const smtpResourceAdapter: ResourceAdapter = {
  name: "smtp",
  // nodemailer ships no bundled type declarations.
  emitProjectDeps: () => ({ nodemailer: "6.10.1", "@types/nodemailer": "6.4.24" }),
  emitClientModule(resources, stores): Lines {
    const out: string[] = [`import nodemailer from "nodemailer";`, ``];
    for (const r of resources) {
      out.push(`// mailer '${r.name}' — SMTP transport (dev: Mailpit on :1025).`);
      out.push(mailFromLine(r, stores));
      out.push(
        `export const ${r.name}Transport = nodemailer.createTransport(process.env.${envVar(r.name)} || ${JSON.stringify(sidecarUrl(r, "smtp"))});`,
      );
      out.push(``);
      out.push(
        ...mailSendFunction(r, [
          `await ${r.name}Transport.sendMail({ from: ${r.name}From, to, subject, text: body });`,
        ]),
      );
    }
    return out;
  },
};

export const sesResourceAdapter: ResourceAdapter = {
  name: "ses",
  emitProjectDeps: () => ({ "@aws-sdk/client-ses": "3.1156.0" }),
  emitClientModule(resources, stores): Lines {
    const out: string[] = [
      `import { SendEmailCommand, SESClient } from "@aws-sdk/client-ses";`,
      ``,
    ];
    for (const r of resources) {
      const region = cfg(storeOf(r, stores), "region") ?? "us-east-1";
      out.push(`// mailer '${r.name}' — Amazon SES.`);
      out.push(mailFromLine(r, stores));
      out.push(
        `export const ${r.name}Client = new SESClient({`,
        `  region: process.env.${envBase(r.name)}_REGION || ${JSON.stringify(region)},`,
        `  endpoint: process.env.${RESOURCE_HOST_ENV.ses(r.name)} || undefined,`,
        `});`,
      );
      out.push(``);
      out.push(
        ...mailSendFunction(r, [
          `await ${r.name}Client.send(`,
          `  new SendEmailCommand({`,
          `    Source: ${r.name}From,`,
          `    Destination: { ToAddresses: [to] },`,
          `    Message: { Subject: { Data: subject }, Body: { Text: { Data: body } } },`,
          `  }),`,
          `  { abortSignal: signal },`,
          `);`,
        ]),
      );
    }
    return out;
  },
};

export const sendgridResourceAdapter: ResourceAdapter = {
  name: "sendgrid",
  emitProjectDeps: () => ({ "@sendgrid/client": "8.1.6", "@sendgrid/mail": "8.1.6" }),
  emitClientModule(resources, stores): Lines {
    const out: string[] = [
      `import { Client } from "@sendgrid/client";`,
      `import { MailService } from "@sendgrid/mail";`,
      ``,
    ];
    for (const r of resources) {
      out.push(`// mailer '${r.name}' — SendGrid.`);
      out.push(mailFromLine(r, stores));
      // `setApiKey` resets the base URL to SendGrid's, so the endpoint
      // override is applied after it.
      out.push(`const ${r.name}Client = new Client();`);
      out.push(`${r.name}Client.setApiKey(process.env.SENDGRID_API_KEY ?? "");`);
      out.push(`const ${r.name}Endpoint = process.env.${RESOURCE_HOST_ENV.sendgrid(r.name)};`);
      out.push(
        `if (${r.name}Endpoint) ${r.name}Client.setDefaultRequest("baseUrl", ${r.name}Endpoint);`,
      );
      out.push(`const ${r.name}Mail = new MailService();`);
      out.push(`${r.name}Mail.setClient(${r.name}Client);`);
      out.push(``);
      out.push(
        ...mailSendFunction(r, [
          `await ${r.name}Mail.send({ to, from: ${r.name}From, subject, text: body });`,
        ]),
      );
    }
    return out;
  },
};

const ADAPTERS: readonly ResourceAdapter[] = [
  s3ResourceAdapter,
  localDiskResourceAdapter,
  rabbitmqResourceAdapter,
  restApiResourceAdapter,
  smtpResourceAdapter,
  sesResourceAdapter,
  sendgridResourceAdapter,
];

/** The hono ResourceAdapter realizing a given sourceType, if any. */
export function resourceAdapterFor(sourceType: string): ResourceAdapter | undefined {
  return ADAPTERS.find((a) => a.name === sourceType);
}
