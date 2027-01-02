// .NET ResourceAdapter — C# client classes for the non-persistence
// infrastructure kinds (objectStore / queue / api).  Sibling of the
// hono `resource-clients.ts`; emits one static class per sourceType
// under `Resources/<SourceType>.cs`, with one async method per
// (resource, verb) the deployable's workflows use.  The render layer
// (`render-expr.ts` resource-op case) calls `<Resource>Resources.<Verb>`.
//
// 4c is hono-parity: same closed verb vocabulary, vendor-neutral source
// → C# emission.  `supports()` delegates to the sourceType registry.

import type { ResourceIR, StorageIR } from "../../../ir/types/loom-ir.js";
import { emissionSink } from "../../../util/emission-sink.js";
import { upperFirst } from "../../../util/naming.js";
import {
  RESOURCE_HOST_ENV,
  resourceEnvBase,
  resourceEnvDirVar,
  resourceEnvEndpointVar,
  resourceEnvUrlVar,
  resourceSidecarUrl,
  SENDGRID_API_BASE,
} from "../../../util/resource-env.js";
import { CS_NAME } from "../cs-symbols.js";

export interface DotnetResourceAdapter {
  readonly name: string;
  /** NuGet `<PackageReference>` lines (id → version) merged into the csproj. */
  nugetDeps(): Record<string, string>;
  /** A C# static helper class (full file body) for the resources of this
   *  kind the deployable wires.  `ns` is the project root namespace. */
  emitClientClass(
    resources: readonly ResourceIR[],
    stores: readonly StorageIR[],
    ns: string,
  ): string;
}

function cfg(store: StorageIR | undefined, key: string): string | undefined {
  const entry = store?.config?.find((c) => c.key === key);
  return entry && entry.value.kind === "string" ? entry.value.value : undefined;
}

/** Compose injects this name; a private copy of the rule would drift from it
 *  silently, so both sides read one helper. */
/** The `put(key, json)` serializer both object-store adapters emit.
 *
 *  `docs/resources.md` types the second argument as a JSON VALUE — a record
 *  literal (`{ a: x, b: y }`) reaches the call site as an anonymous object
 *  (`new { A = …, B = … }`).  A `string` parameter made every such call a
 *  CS1503, on a model that validated `0 error(s)` — so the parameter is
 *  `object` and the helper serializes, matching node (`JSON.stringify`) and
 *  python (`json.dumps`).  A string body passes through unquoted so a caller
 *  that already rendered its own JSON is unaffected. */
const csJsonHelper: readonly string[] = [
  "    private static string ToJson(object body) =>",
  "        body as string ?? JsonSerializer.Serialize(body);",
  "",
];

const envVar = resourceEnvUrlVar;

function storeOf(resource: ResourceIR, stores: readonly StorageIR[]): StorageIR | undefined {
  return stores.find((s) => s.name === resource.storageName);
}

/** Class name for a sourceType's resource helpers, e.g. `S3Resources`. */
export function resourceClassName(sourceType: string): string {
  return `${upperFirst(sourceType)}Resources`;
}

const s3DotnetAdapter: DotnetResourceAdapter = {
  name: "s3",
  nugetDeps: () => ({ "AWSSDK.S3": "3.7.405.4" }),
  emitClientClass(resources, stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.IO;",
      "using System.Collections.Generic;",
      "using System.Text.Json;",
      "using System.Threading.Tasks;",
      "using Amazon.S3;",
      "using Amazon.S3.Model;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class S3Resources",
      "{",
      ...csJsonHelper,
      "",
      "    // An S3-compatible endpoint (the dev MinIO sidecar, or the storage's",
      "    // declared one) is addressed path-style; none set means AWS proper.",
      "    private static AmazonS3Client S3ClientFor(string? endpoint) =>",
      "        string.IsNullOrEmpty(endpoint)",
      "            ? new AmazonS3Client()",
      "            : new AmazonS3Client(new AmazonS3Config { ServiceURL = endpoint, ForcePathStyle = true });",
    ];
    for (const r of resources) {
      const store = storeOf(r, stores);
      const bucket = cfg(store, "bucket") ?? "";
      const endpoint = cfg(store, "endpoint");
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}Bucket =`,
        `        Environment.GetEnvironmentVariable("${resourceEnvBase(r.name)}_BUCKET") ?? ${JSON.stringify(bucket)};`,
        `    private static readonly string? ${cls}Endpoint =`,
        `        Environment.GetEnvironmentVariable("${resourceEnvEndpointVar(r.name)}")${endpoint ? ` ?? ${JSON.stringify(endpoint)}` : ""};`,
        `    private static readonly AmazonS3Client ${cls}Client = S3ClientFor(${cls}Endpoint);`,
        "",
        `    public static async Task ${cls}_Put(string key, object body)`,
        "    {",
        `        await ${cls}Client.PutObjectAsync(new PutObjectRequest`,
        "        {",
        `            BucketName = ${cls}Bucket,`,
        "            Key = key,",
        "            ContentBody = ToJson(body),",
        '            ContentType = "application/json",',
        "        });",
        "    }",
        "",
        `    public static async Task<string?> ${cls}_Get(string key)`,
        "    {",
        "        try",
        "        {",
        `            using var res = await ${cls}Client.GetObjectAsync(${cls}Bucket, key);`,
        "            using var reader = new StreamReader(res.ResponseStream);",
        "            return await reader.ReadToEndAsync();",
        "        }",
        "        catch (AmazonS3Exception ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)",
        "        {",
        "            return null;",
        "        }",
        "    }",
        "",
        `    public static async Task<IReadOnlyList<string>> ${cls}_List(string prefix)`,
        "    {",
        `        var res = await ${cls}Client.ListObjectsV2Async(new ListObjectsV2Request { BucketName = ${cls}Bucket, Prefix = prefix });`,
        "        var keys = new List<string>();",
        "        foreach (var o in res.S3Objects) keys.Add(o.Key);",
        "        return keys;",
        "    }",
        "",
        `    public static Task<string> ${cls}_SignedUrl(string key)`,
        "    {",
        `        var url = ${cls}Client.GetPreSignedURL(new GetPreSignedUrlRequest`,
        "        {",
        `            BucketName = ${cls}Bucket,`,
        "            Key = key,",
        `            Expires = ${CS_NAME.DateTime}.UtcNow.AddHours(1),`,
        `            Protocol = ${cls}Endpoint?.StartsWith("http://", StringComparison.Ordinal) == true ? Protocol.HTTP : Protocol.HTTPS,`,
        "        });",
        "        return Task.FromResult(url);",
        "    }",
        "",
        `    public static async Task ${cls}_Delete(string key)`,
        "    {",
        `        await ${cls}Client.DeleteObjectAsync(${cls}Bucket, key);`,
        "    }",
        "",
        // Raw-bytes verbs — the File upload/download endpoints' storage seam
        // (M-T1.2).  Unlike _Put/_Get (JSON strings), these store the exact
        // bytes with their contentType so a download streams back byte-identical.
        `    public static async Task ${cls}_PutBytes(string key, byte[] body, string contentType)`,
        "    {",
        "        using var stream = new MemoryStream(body);",
        `        await ${cls}Client.PutObjectAsync(new PutObjectRequest`,
        "        {",
        `            BucketName = ${cls}Bucket,`,
        "            Key = key,",
        "            InputStream = stream,",
        "            ContentType = contentType,",
        "        });",
        "    }",
        "",
        `    public static async Task<(byte[] Bytes, string ContentType)?> ${cls}_GetBytes(string key)`,
        "    {",
        "        try",
        "        {",
        `            using var res = await ${cls}Client.GetObjectAsync(${cls}Bucket, key);`,
        "            using var ms = new MemoryStream();",
        "            await res.ResponseStream.CopyToAsync(ms);",
        '            return (ms.ToArray(), res.Headers.ContentType ?? "application/octet-stream");',
        "        }",
        "        catch (AmazonS3Exception ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)",
        "        {",
        "            return null;",
        "        }",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

/** localDisk — a dependency-free local-directory object store (M-T1.2), the
 *  .NET twin of Hono's / Python's localDisk adapter.  Stores each object's raw
 *  bytes under a data dir keyed by `key`, plus a `<key>.meta.json` sidecar
 *  carrying the contentType so a download round-trips its metadata.  Backs the
 *  File upload/download endpoints with no cloud SDK (BCL `System.IO`). */
const localDiskDotnetAdapter: DotnetResourceAdapter = {
  name: "localDisk",
  nugetDeps: () => ({}),
  emitClientClass(resources, _stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Collections.Generic;",
      "using System.IO;",
      "using System.Text;",
      "using System.Text.Json;",
      "using System.Threading.Tasks;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class LocalDiskResources",
      "{",
      ...csJsonHelper,
    ];
    for (const r of resources) {
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}Dir =`,
        `        Environment.GetEnvironmentVariable("${resourceEnvDirVar(r.name)}") ?? Path.Combine("data", ${JSON.stringify(r.name)});`,
        "",
        // Guard against path traversal: minted keys are GUIDs, but a
        // GET /files/{key} param is caller-supplied, so keep it inside the dir.
        `    private static string ${cls}Path(string key)`,
        "    {",
        `        var safe = new string(${CS_NAME.Array}.ConvertAll(`,
        "            key.ToCharArray(),",
        "            c => char.IsLetterOrDigit(c) || c == '.' || c == '_' || c == '-' ? c : '_'));",
        `        return Path.Combine(${cls}Dir, safe);`,
        "    }",
        "",
        // Raw-bytes verbs — the File endpoints' storage seam.
        `    public static async Task ${cls}_PutBytes(string key, byte[] body, string contentType)`,
        "    {",
        `        Directory.CreateDirectory(${cls}Dir);`,
        `        var path = ${cls}Path(key);`,
        "        await File.WriteAllBytesAsync(path, body);",
        "        await File.WriteAllTextAsync(",
        '            path + ".meta.json",',
        "            JsonSerializer.Serialize(new { contentType, size = body.Length }));",
        "    }",
        "",
        `    public static async Task<(byte[] Bytes, string ContentType)?> ${cls}_GetBytes(string key)`,
        "    {",
        `        var path = ${cls}Path(key);`,
        "        if (!File.Exists(path)) return null;",
        "        var body = await File.ReadAllBytesAsync(path);",
        '        var contentType = "application/octet-stream";',
        '        var meta = path + ".meta.json";',
        "        if (File.Exists(meta))",
        "        {",
        "            using var doc = JsonDocument.Parse(await File.ReadAllTextAsync(meta));",
        '            if (doc.RootElement.TryGetProperty("contentType", out var ct) && ct.ValueKind == JsonValueKind.String)',
        "                contentType = ct.GetString() ?? contentType;",
        "        }",
        "        return (body, contentType);",
        "    }",
        "",
        // Vendor-neutral JSON verbs (parity with s3's Put/Get/List/Delete) so
        // workflow bodies reaching the store keep working against localDisk.
        `    public static async Task ${cls}_Put(string key, object body)`,
        "    {",
        `        await ${cls}_PutBytes(key, Encoding.UTF8.GetBytes(ToJson(body)), "application/json");`,
        "    }",
        "",
        `    public static async Task<string?> ${cls}_Get(string key)`,
        "    {",
        `        var obj = await ${cls}_GetBytes(key);`,
        "        return obj is null ? null : Encoding.UTF8.GetString(obj.Value.Bytes);",
        "    }",
        "",
        `    public static Task<IReadOnlyList<string>> ${cls}_List(string prefix)`,
        "    {",
        `        if (!Directory.Exists(${cls}Dir))`,
        `            return Task.FromResult<IReadOnlyList<string>>(${CS_NAME.Array}.Empty<string>());`,
        "        var keys = new List<string>();",
        `        foreach (var f in Directory.GetFiles(${cls}Dir))`,
        "        {",
        "            var name = Path.GetFileName(f);",
        '            if (!name.EndsWith(".meta.json", StringComparison.Ordinal)',
        "                && name.StartsWith(prefix, StringComparison.Ordinal)) keys.Add(name);",
        "        }",
        "        return Task.FromResult<IReadOnlyList<string>>(keys);",
        "    }",
        "",
        `    public static Task ${cls}_Delete(string key)`,
        "    {",
        `        var path = ${cls}Path(key);`,
        "        if (File.Exists(path)) File.Delete(path);",
        '        var meta = path + ".meta.json";',
        "        if (File.Exists(meta)) File.Delete(meta);",
        "        return Task.CompletedTask;",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

const rabbitmqDotnetAdapter: DotnetResourceAdapter = {
  name: "rabbitmq",
  nugetDeps: () => ({ "RabbitMQ.Client": "7.0.0" }),
  emitClientClass(resources, _stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Text;",
      "using System.Text.Json;",
      "using System.Threading.Tasks;",
      "using RabbitMQ.Client;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class RabbitmqResources",
      "{",
      ...csJsonHelper,
    ];
    for (const r of resources) {
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}Url =`,
        `        Environment.GetEnvironmentVariable("${envVar(r.name)}") ?? ${JSON.stringify(resourceSidecarUrl("rabbitmq", r.storageName))};`,
        `    private static IConnection? _${cls}Conn;`,
        `    private static IChannel? _${cls}Channel;`,
        "",
        `    private static async Task<IChannel> ${cls}_Channel()`,
        "    {",
        `        if (_${cls}Channel is { IsOpen: true }) return _${cls}Channel;`,
        `        var factory = new ConnectionFactory { Uri = new Uri(${cls}Url) };`,
        `        _${cls}Conn = await factory.CreateConnectionAsync();`,
        `        _${cls}Channel = await _${cls}Conn.CreateChannelAsync();`,
        `        return _${cls}Channel;`,
        "    }",
        "",
        `    public static async Task ${cls}_Enqueue(object message)`,
        "    {",
        `        var ch = await ${cls}_Channel();`,
        `        await ch.QueueDeclareAsync(queue: "${r.name}", durable: true, exclusive: false, autoDelete: false, arguments: null);`,
        "        var props = new BasicProperties { Persistent = true };",
        `        await ch.BasicPublishAsync(exchange: "", routingKey: "${r.name}", mandatory: false, basicProperties: props, body: Encoding.UTF8.GetBytes(ToJson(message)));`,
        "    }",
        "",
        `    public static async Task ${cls}_Publish(string topic, object message)`,
        "    {",
        `        var ch = await ${cls}_Channel();`,
        `        await ch.ExchangeDeclareAsync(exchange: "${r.name}", type: "topic", durable: true);`,
        "        var props = new BasicProperties { Persistent = true };",
        `        await ch.BasicPublishAsync(exchange: "${r.name}", routingKey: topic, mandatory: false, basicProperties: props, body: Encoding.UTF8.GetBytes(ToJson(message)));`,
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

const restApiDotnetAdapter: DotnetResourceAdapter = {
  name: "restApi",
  nugetDeps: () => ({}),
  emitClientClass(resources, stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Net.Http;",
      "using System.Text;",
      "using System.Text.Json;",
      "using System.Threading.Tasks;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class RestApiResources",
      "{",
      ...csJsonHelper,
      "    private static readonly HttpClient Http = new HttpClient();",
      "",
    ];
    for (const r of resources) {
      const baseUrl = cfg(storeOf(r, stores), "baseUrl") ?? "";
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}BaseUrl =`,
        `        Environment.GetEnvironmentVariable("${envVar(r.name)}") ?? ${JSON.stringify(baseUrl)};`,
        "",
        `    public static async Task<string> ${cls}_Get(string path)`,
        "    {",
        `        var res = await Http.GetAsync(new Uri(new Uri(${cls}BaseUrl), path));`,
        "        res.EnsureSuccessStatusCode();",
        "        return await res.Content.ReadAsStringAsync();",
        "    }",
        "",
        `    public static async Task<string> ${cls}_Post(string path, object body)`,
        "    {",
        '        var content = new StringContent(ToJson(body), Encoding.UTF8, "application/json");',
        `        var res = await Http.PostAsync(new Uri(new Uri(${cls}BaseUrl), path), content);`,
        "        res.EnsureSuccessStatusCode();",
        "        return await res.Content.ReadAsStringAsync();",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

function mailFrom(r: ResourceIR, stores: readonly StorageIR[]): string {
  return cfg(storeOf(r, stores), "from") ?? "no-reply@example.test";
}

/** SCREAMING_SNAKE env stem without the `_URL` suffix. */
function envStem(resourceName: string): string {
  return envVar(resourceName).replace(/_URL$/, "");
}

const smtpDotnetAdapter: DotnetResourceAdapter = {
  name: "smtp",
  // MailKit → MimeKit pulls System.Security.Cryptography.Pkcs 8.0.0 on
  // net10.0, flagged by GHSA-2fmv-rv2c-59x7 (moderate) + GHSA-846f-f764-76mx
  // (high) — NU1902/NU1903 under `/warnaserror`.  Every MailKit release still
  // depends on a vulnerable Pkcs, so pin the lowest patched one directly (the
  // Newtonsoft-over-Hangfire pattern in renderCsproj) rather than suppressing
  // an advisory that has a fix.  The pin flows to the xUnit project through
  // its ProjectReference.
  nugetDeps: () => ({ MailKit: "4.8.0", "System.Security.Cryptography.Pkcs": "8.0.2" }),
  emitClientClass(resources, stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Threading.Tasks;",
      "using MailKit.Net.Smtp;",
      "using MailKit.Security;",
      "using MimeKit;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class SmtpResources",
      "{",
    ];
    for (const r of resources) {
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}Url =`,
        `        Environment.GetEnvironmentVariable("${envVar(r.name)}") ?? ${JSON.stringify(resourceSidecarUrl("smtp", r.storageName))};`,
        `    private static readonly string ${cls}From =`,
        `        Environment.GetEnvironmentVariable("${envStem(r.name)}_FROM") ?? ${JSON.stringify(mailFrom(r, stores))};`,
        "",
        `    public static async Task ${cls}_Send(string to, string subject, string body)`,
        "    {",
        `        var uri = new Uri(${cls}Url);`,
        "        var message = new MimeMessage();",
        `        message.From.Add(MailboxAddress.Parse(${cls}From));`,
        "        message.To.Add(MailboxAddress.Parse(to));",
        "        message.Subject = subject;",
        '        message.Body = new TextPart("plain") { Text = body };',
        "        using var client = new SmtpClient();",
        '        var tls = uri.Scheme == "smtps"',
        "            ? SecureSocketOptions.SslOnConnect",
        "            : (string.IsNullOrEmpty(uri.UserInfo) ? SecureSocketOptions.None : SecureSocketOptions.StartTlsWhenAvailable);",
        "        await client.ConnectAsync(uri.Host, uri.Port < 0 ? 25 : uri.Port, tls);",
        "        if (!string.IsNullOrEmpty(uri.UserInfo))",
        "        {",
        "            // Credentials in the connection URL (user:pass@host) → authenticate.",
        "            var creds = uri.UserInfo.Split(':', 2);",
        '            await client.AuthenticateAsync(Uri.UnescapeDataString(creds[0]), creds.Length > 1 ? Uri.UnescapeDataString(creds[1]) : "");',
        "        }",
        "        await client.SendAsync(message);",
        "        await client.DisconnectAsync(true);",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

const sesDotnetAdapter: DotnetResourceAdapter = {
  name: "ses",
  nugetDeps: () => ({ "AWSSDK.SimpleEmail": "3.7.401" }),
  emitClientClass(resources, stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Threading.Tasks;",
      "using Amazon.SimpleEmail;",
      "using Amazon.SimpleEmail.Model;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class SesResources",
      "{",
    ];
    for (const r of resources) {
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly AmazonSimpleEmailServiceClient ${cls}Client =`,
        `        Environment.GetEnvironmentVariable("${RESOURCE_HOST_ENV.ses(r.name)}") is { Length: > 0 } ${cls.toLowerCase()}Endpoint`,
        `            ? new AmazonSimpleEmailServiceClient(new AmazonSimpleEmailServiceConfig { ServiceURL = ${cls.toLowerCase()}Endpoint })`,
        "            : new AmazonSimpleEmailServiceClient();",
        `    private static readonly string ${cls}From =`,
        `        Environment.GetEnvironmentVariable("${envStem(r.name)}_FROM") ?? ${JSON.stringify(mailFrom(r, stores))};`,
        "",
        `    public static async Task ${cls}_Send(string to, string subject, string body)`,
        "    {",
        `        await ${cls}Client.SendEmailAsync(new SendEmailRequest`,
        "        {",
        `            Source = ${cls}From,`,
        "            Destination = new Destination { ToAddresses = new List<string> { to } },",
        "            Message = new Message",
        "            {",
        "                Subject = new Content(subject),",
        "                Body = new Body { Text = new Content(body) },",
        "            },",
        "        });",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

const sendgridDotnetAdapter: DotnetResourceAdapter = {
  name: "sendgrid",
  nugetDeps: () => ({ SendGrid: "9.29.3" }),
  emitClientClass(resources, stores, ns): string {
    const lines: string[] = [
      "// Auto-generated.",
      "using System;",
      "using System.Threading.Tasks;",
      "using SendGrid;",
      "using SendGrid.Helpers.Mail;",
      "",
      `namespace ${ns}.Resources;`,
      "",
      "public static class SendgridResources",
      "{",
    ];
    for (const r of resources) {
      const cls = upperFirst(r.name);
      lines.push(
        `    private static readonly string ${cls}From =`,
        `        Environment.GetEnvironmentVariable("${envStem(r.name)}_FROM") ?? ${JSON.stringify(mailFrom(r, stores))};`,
        "",
        `    public static async Task ${cls}_Send(string to, string subject, string body)`,
        "    {",
        "        var client = new SendGridClient(new SendGridClientOptions",
        "        {",
        '            ApiKey = Environment.GetEnvironmentVariable("SENDGRID_API_KEY") ?? "",',
        `            Host = Environment.GetEnvironmentVariable("${RESOURCE_HOST_ENV.sendgrid(r.name)}") is { Length: > 0 } endpoint ? endpoint : ${JSON.stringify(SENDGRID_API_BASE)},`,
        "        });",
        `        var msg = MailHelper.CreateSingleEmail(new EmailAddress(${cls}From), new EmailAddress(to), subject, body, body);`,
        "        await client.SendEmailAsync(msg);",
        "    }",
        "",
      );
    }
    lines.push("}", "");
    return lines.join("\n");
  },
};

const ADAPTERS: readonly DotnetResourceAdapter[] = [
  s3DotnetAdapter,
  localDiskDotnetAdapter,
  rabbitmqDotnetAdapter,
  restApiDotnetAdapter,
  smtpDotnetAdapter,
  sesDotnetAdapter,
  sendgridDotnetAdapter,
];

/** The .NET ResourceAdapter realizing a sourceType, if any, and only
 *  when the registry agrees it supports the kind. */
export function dotnetResourceAdapterFor(sourceType: string): DotnetResourceAdapter | undefined {
  return ADAPTERS.find((a) => a.name === sourceType);
}

/** Emit `Resources/<SourceType>.cs` helper classes for every consumable
 *  resource in the system, grouped by sourceType, plus the union of
 *  NuGet deps they need (id → version).  Only the new infra kinds
 *  (objectStore / queue / api) are emitted; persistence resources are
 *  ignored here.  Returns empty when the system wires none. */
export function emitDotnetResourceFiles(
  sys: { resources: readonly ResourceIR[]; storages: readonly StorageIR[] } | undefined,
  ns: string,
): { files: Map<string, string>; nugetDeps: Record<string, string> } {
  const files = emissionSink("generator/dotnet/adapters/resource-clients");
  const nugetDeps: Record<string, string> = {};
  if (!sys) return { files, nugetDeps };
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const bySourceType = new Map<string, ResourceIR[]>();
  for (const r of sys.resources) {
    if (r.kind !== "objectStore" && r.kind !== "queue" && r.kind !== "api" && r.kind !== "mailer")
      continue;
    const st = storeType.get(r.storageName);
    if (!st || !dotnetResourceAdapterFor(st)) continue;
    const group = bySourceType.get(st);
    if (group) group.push(r);
    else bySourceType.set(st, [r]);
  }
  for (const [sourceType, group] of bySourceType) {
    const adapter = dotnetResourceAdapterFor(sourceType)!;
    files.set(
      `Resources/${resourceClassName(sourceType)}.cs`,
      adapter.emitClientClass(group, sys.storages, ns),
    );
    Object.assign(nugetDeps, adapter.nugetDeps());
  }
  return { files, nugetDeps };
}
