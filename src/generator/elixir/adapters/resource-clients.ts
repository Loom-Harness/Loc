// Phoenix ResourceAdapter — Elixir helper modules for the non-persistence
// infrastructure kinds (objectStore / queue / api).  Sibling of the hono
// and .NET resource-clients adapters; emits one module per sourceType at
// `lib/<app>/resources/<source_type>.ex`, with one function per
// (resource, verb) the deployable's workflows use.  render-expr's
// resource-op case calls `<Module>.<resource>_<verb>(args)`.
//
// 4c-Phoenix parity: same closed verb vocabulary, vendor-neutral source
// → Elixir emission.  S3 via :ex_aws_s3, queue via :amqp, api via :req.

import type { ResourceIR, StorageIR } from "../../../ir/types/loom-ir.js";
import { emissionSink } from "../../../util/emission-sink.js";
import { elixirString, snake, upperFirst } from "../../../util/naming.js";
import {
  RESOURCE_HOST_ENV,
  resourceEnvBase,
  resourceEnvDirVar,
  resourceEnvEndpointVar,
  resourceEnvUrlVar,
  resourceSidecarUrl,
  SENDGRID_SEND_PATH,
} from "../../../util/resource-env.js";
import { hostAreaFile } from "../layout.js";

export interface PhoenixResourceAdapter {
  readonly name: string;
  /** Hex deps (name → `mix.exs` version string) merged into `deps/0`. */
  hexDeps(): Record<string, string>;
  /** A full Elixir helper module for the resources of this kind. */
  emitClientModule(
    resources: readonly ResourceIR[],
    stores: readonly StorageIR[],
    appModule: string,
  ): string;
}

function cfg(store: StorageIR | undefined, key: string): string | undefined {
  const entry = store?.config?.find((c) => c.key === key);
  return entry && entry.value.kind === "string" ? entry.value.value : undefined;
}

/** Compose injects this name; a private copy of the rule would drift from it
 *  silently, so both sides read one helper. */
const envVar = resourceEnvUrlVar;

function storeOf(resource: ResourceIR, stores: readonly StorageIR[]): StorageIR | undefined {
  return stores.find((s) => s.name === resource.storageName);
}

/** Fully-qualified Elixir module for a sourceType's helpers, e.g.
 *  `MyApp.Resources.S3`. */
export function resourceModuleName(appModule: string, sourceType: string): string {
  return `${appModule}.Resources.${upperFirst(sourceType)}`;
}

const s3PhoenixAdapter: PhoenixResourceAdapter = {
  name: "s3",
  hexDeps: () => ({ ex_aws: '"2.6.1"', ex_aws_s3: '"2.5.9"', hackney: '"1.25.0"' }),
  emitClientModule(resources, stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "s3")} do`,
      "  # An S3-compatible endpoint (the dev MinIO sidecar, or the storage's",
      "  # declared one) overrides ExAws' host per request; ExAws addresses S3",
      "  # path-style.  None set means AWS proper.",
      "  defp s3_config(nil), do: []",
      '  defp s3_config(""), do: []',
      "",
      "  defp s3_config(endpoint) do",
      "    uri = URI.parse(endpoint)",
      '    [scheme: "#{uri.scheme}://", host: uri.host, port: uri.port]',
      "  end",
      "",
    ];
    for (const r of resources) {
      const bucket = cfg(storeOf(r, stores), "bucket") ?? "";
      const fn = snake(r.name);
      const endpoint = cfg(storeOf(r, stores), "endpoint");
      lines.push(
        `  defp ${fn}_config do`,
        `    s3_config(System.get_env("${resourceEnvEndpointVar(r.name)}")${endpoint ? ` || ${elixirString(endpoint)}` : ""})`,
        "  end",
        "",
        `  defp ${fn}_bucket do`,
        `    System.get_env("${resourceEnvBase(r.name)}_BUCKET") || ${elixirString(bucket)}`,
        "  end",
        "",
        `  def ${fn}_put(key, body) do`,
        `    ExAws.S3.put_object(${fn}_bucket(), key, body, content_type: "application/json")`,
        `    |> ExAws.request!(${fn}_config())`,
        "    :ok",
        "  end",
        "",
        `  def ${fn}_get(key) do`,
        `    case ExAws.S3.get_object(${fn}_bucket(), key) |> ExAws.request(${fn}_config()) do`,
        "      {:ok, %{body: body}} -> body",
        "      {:error, _} -> nil",
        "    end",
        "  end",
        "",
        `  def ${fn}_list(prefix) do`,
        `    ExAws.S3.list_objects_v2(${fn}_bucket(), prefix: prefix)`,
        `    |> ExAws.request!(${fn}_config())`,
        "    |> get_in([:body, :contents])",
        "    |> Enum.map(& &1.key)",
        "  end",
        "",
        `  def ${fn}_signed_url(key) do`,
        "    {:ok, url} =",
        `      ExAws.Config.new(:s3, ${fn}_config())`,
        `      |> ExAws.S3.presigned_url(:get, ${fn}_bucket(), key, expires_in: 3600)`,
        "    url",
        "  end",
        "",
        `  def ${fn}_delete(key) do`,
        `    ExAws.S3.delete_object(${fn}_bucket(), key) |> ExAws.request!(${fn}_config())`,
        "    :ok",
        "  end",
        "",
        `  # Raw-bytes verbs — the File upload/download endpoints' storage seam.`,
        `  # Unlike put/get (JSON), these store the exact bytes with`,
        `  # their content-type so a download streams back byte-identical.`,
        `  def ${fn}_put_bytes(key, body, content_type) do`,
        `    ExAws.S3.put_object(${fn}_bucket(), key, body, content_type: content_type)`,
        `    |> ExAws.request!(${fn}_config())`,
        "    :ok",
        "  end",
        "",
        `  def ${fn}_get_bytes(key) do`,
        `    case ExAws.S3.get_object(${fn}_bucket(), key) |> ExAws.request(${fn}_config()) do`,
        "      {:ok, %{body: body, headers: headers}} ->",
        `        content_type =`,
        `          Enum.find_value(headers, "application/octet-stream", fn {k, v} ->`,
        `            if String.downcase(k) == "content-type", do: v`,
        "          end)",
        "        {body, content_type}",
        "",
        "      {:error, _} ->",
        "        nil",
        "    end",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

const rabbitmqPhoenixAdapter: PhoenixResourceAdapter = {
  name: "rabbitmq",
  hexDeps: () => ({ amqp: '"4.3.0"' }),
  emitClientModule(resources, _stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "rabbitmq")} do`,
    ];
    for (const r of resources) {
      const fn = snake(r.name);
      lines.push(
        `  defp ${fn}_url do`,
        `    System.get_env("${envVar(r.name)}") || ${elixirString(resourceSidecarUrl("rabbitmq", r.storageName) as string)}`,
        "  end",
        "",
        `  defp ${fn}_channel do`,
        `    {:ok, conn} = AMQP.Connection.open(${fn}_url())`,
        "    {:ok, chan} = AMQP.Channel.open(conn)",
        "    chan",
        "  end",
        "",
        `  def ${fn}_enqueue(message) do`,
        `    chan = ${fn}_channel()`,
        `    AMQP.Queue.declare(chan, "${r.name}", durable: true)`,
        `    AMQP.Basic.publish(chan, "", "${r.name}", message, persistent: true)`,
        "    :ok",
        "  end",
        "",
        `  def ${fn}_publish(topic, message) do`,
        `    chan = ${fn}_channel()`,
        `    AMQP.Exchange.declare(chan, "${r.name}", :topic, durable: true)`,
        `    AMQP.Basic.publish(chan, "${r.name}", topic, message, persistent: true)`,
        "    :ok",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

const restApiPhoenixAdapter: PhoenixResourceAdapter = {
  name: "restApi",
  hexDeps: () => ({ req: '"0.7.5"' }),
  emitClientModule(resources, stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "restApi")} do`,
    ];
    for (const r of resources) {
      const baseUrl = cfg(storeOf(r, stores), "baseUrl") ?? "";
      const fn = snake(r.name);
      lines.push(
        `  defp ${fn}_base_url do`,
        `    System.get_env("${envVar(r.name)}") || ${elixirString(baseUrl)}`,
        "  end",
        "",
        `  def ${fn}_get(path) do`,
        `    Req.get!(${fn}_base_url() <> path).body`,
        "  end",
        "",
        `  def ${fn}_post(path, body) do`,
        `    Req.post!(${fn}_base_url() <> path, json: body).body`,
        "  end",
        "",
      );
    }
    lines.push("end", "");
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

/** Shared prelude for a Swoosh mailer module: `import Swoosh.Email` and,
 *  per resource, the `@<fn>_from` attribute + a `<fn>_email/3` builder. */
function mailerEmailBuilders(
  resources: readonly ResourceIR[],
  stores: readonly StorageIR[],
): string[] {
  return resources.flatMap((r) => {
    const fn = snake(r.name);
    return [
      `  defp ${fn}_from do`,
      `    System.get_env("${envStem(r.name)}_FROM") || ${elixirString(mailFrom(r, stores))}`,
      "  end",
      "",
      `  defp ${fn}_email(to, subject, body) do`,
      "    Swoosh.Email.new()",
      `    |> Swoosh.Email.from(${fn}_from())`,
      "    |> Swoosh.Email.to(to)",
      "    |> Swoosh.Email.subject(subject)",
      "    |> Swoosh.Email.text_body(body)",
      "  end",
      "",
    ];
  });
}

const smtpPhoenixAdapter: PhoenixResourceAdapter = {
  name: "smtp",
  hexDeps: () => ({ swoosh: '"1.29.0"', gen_smtp: '"1.3.0"' }),
  emitClientModule(resources, stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "smtp")} do`,
      ...mailerEmailBuilders(resources, stores),
    ];
    for (const r of resources) {
      const fn = snake(r.name);
      lines.push(
        `  def ${fn}_send(to, subject, body) do`,
        `    # Read MAIL_URL at RUNTIME (not a compile-time @attribute): the URL`,
        `    # carries per-environment credentials that aren't set when the module`,
        `    # is compiled.`,
        `    uri = URI.parse(System.get_env("${envVar(r.name)}") || ${elixirString(resourceSidecarUrl("smtp", r.storageName) as string)})`,
        "    base = [relay: uri.host, port: uri.port || 25]",
        "",
        "    opts =",
        "      case uri.userinfo do",
        "        nil ->",
        "          base ++ [auth: :never]",
        "",
        "        info ->",
        "          # Credentials in the connection URL (user:pass@host) → authenticate.",
        "          {user, pass} =",
        '            case String.split(info, ":", parts: 2) do',
        "              [u, p] -> {URI.decode_www_form(u), URI.decode_www_form(p)}",
        '              [u] -> {URI.decode_www_form(u), ""}',
        "            end",
        "",
        "          base ++",
        "            [",
        "              username: user,",
        "              password: pass,",
        "              auth: :always,",
        '              ssl: uri.scheme == "smtps",',
        '              tls: if(uri.scheme == "smtps", do: :never, else: :if_available)',
        "            ]",
        "      end",
        "",
        `    Swoosh.Adapters.SMTP.deliver(${fn}_email(to, subject, body), opts)`,
        "",
        "    :ok",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

const sesPhoenixAdapter: PhoenixResourceAdapter = {
  name: "ses",
  hexDeps: () => ({ swoosh: '"1.29.0"', hackney: '"1.25.0"' }),
  emitClientModule(resources, stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "ses")} do`,
      ...mailerEmailBuilders(resources, stores),
    ];
    for (const r of resources) {
      const fn = snake(r.name);
      const region = cfg(storeOf(r, stores), "region") ?? "us-east-1";
      lines.push(
        // Swoosh posts to `host` as given; unset keeps its AWS host.
        `  defp ${fn}_endpoint do`,
        `    case System.get_env("${RESOURCE_HOST_ENV.ses(r.name)}") do`,
        `      url when url in [nil, ""] -> []`,
        `      url -> [host: url]`,
        "    end",
        "  end",
        "",
        `  defp ${fn}_region do`,
        `    System.get_env("${envStem(r.name)}_REGION") || ${elixirString(region)}`,
        "  end",
        "",
        `  def ${fn}_send(to, subject, body) do`,
        `    Swoosh.Adapters.AmazonSES.deliver(`,
        `      ${fn}_email(to, subject, body),`,
        "      [",
        `        region: ${fn}_region(),`,
        '        access_key: System.get_env("AWS_ACCESS_KEY_ID"),',
        '        secret: System.get_env("AWS_SECRET_ACCESS_KEY")',
        `      ] ++ ${fn}_endpoint()`,
        "    )",
        "",
        "    :ok",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

const sendgridPhoenixAdapter: PhoenixResourceAdapter = {
  name: "sendgrid",
  hexDeps: () => ({ swoosh: '"1.29.0"', hackney: '"1.25.0"' }),
  emitClientModule(resources, stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "sendgrid")} do`,
      ...mailerEmailBuilders(resources, stores),
    ];
    for (const r of resources) {
      const fn = snake(r.name);
      lines.push(
        // Swoosh's `base_url` is the API root it appends `/mail/send` to.
        `  defp ${fn}_endpoint do`,
        `    case System.get_env("${RESOURCE_HOST_ENV.sendgrid(r.name)}") do`,
        `      url when url in [nil, ""] -> []`,
        `      url -> [base_url: String.trim_trailing(url, "/") <> ${elixirString(SENDGRID_SEND_PATH.replace(/\/mail\/send$/, ""))}]`,
        "    end",
        "  end",
        "",
        `  def ${fn}_send(to, subject, body) do`,
        `    Swoosh.Adapters.Sendgrid.deliver(`,
        `      ${fn}_email(to, subject, body),`,
        `      [api_key: System.get_env("SENDGRID_API_KEY")] ++ ${fn}_endpoint()`,
        "    )",
        "",
        "    :ok",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

/** localDisk — a dependency-free local-directory object store (M-T1.2), the
 *  Elixir twin of Hono's / Python's / .NET's / Java's localDisk adapter.  Stores
 *  each object's raw bytes under a data dir keyed by `key`, plus a `<key>.meta`
 *  sidecar carrying the content-type so a download round-trips its metadata.
 *  Backs the File upload/download endpoints with no external hex dep (`File`). */
const localDiskPhoenixAdapter: PhoenixResourceAdapter = {
  name: "localDisk",
  hexDeps: () => ({}),
  emitClientModule(resources, _stores, appModule): string {
    const lines: string[] = [
      "# Auto-generated.",
      `defmodule ${resourceModuleName(appModule, "localDisk")} do`,
    ];
    for (const r of resources) {
      const fn = snake(r.name);
      lines.push(
        `  defp ${fn}_dir do`,
        `    System.get_env("${resourceEnvDirVar(r.name)}") || "data/${r.name}"`,
        "  end",
        "",
        // Guard against path traversal: minted keys are UUIDs, but a
        // GET /files/:key param is caller-supplied, so keep it inside the dir.
        `  defp ${fn}_path(key) do`,
        `    safe = String.replace(key, ~r/[^A-Za-z0-9._-]/, "_")`,
        `    Path.join(${fn}_dir(), safe)`,
        "  end",
        "",
        // Raw-bytes verbs — the File endpoints' storage seam.
        `  def ${fn}_put_bytes(key, body, content_type) do`,
        `    File.mkdir_p!(${fn}_dir())`,
        `    path = ${fn}_path(key)`,
        "    File.write!(path, body)",
        '    File.write!(path <> ".meta", content_type)',
        "    :ok",
        "  end",
        "",
        `  def ${fn}_get_bytes(key) do`,
        `    path = ${fn}_path(key)`,
        "",
        "    if File.exists?(path) do",
        "      content_type =",
        '        case File.read(path <> ".meta") do',
        "          {:ok, ct} -> ct",
        '          _ -> "application/octet-stream"',
        "        end",
        "",
        "      {File.read!(path), content_type}",
        "    else",
        "      nil",
        "    end",
        "  end",
        "",
        // Vendor-neutral JSON verbs (parity with s3's put/get/list/delete) so
        // workflow bodies reaching the store keep working against localDisk.
        `  def ${fn}_put(key, body) do`,
        `    ${fn}_put_bytes(key, Jason.encode!(body), "application/json")`,
        "  end",
        "",
        `  def ${fn}_get(key) do`,
        `    case ${fn}_get_bytes(key) do`,
        "      {body, _} -> Jason.decode!(body)",
        "      nil -> nil",
        "    end",
        "  end",
        "",
        `  def ${fn}_list(prefix) do`,
        `    if File.dir?(${fn}_dir()) do`,
        `      ${fn}_dir()`,
        "      |> File.ls!()",
        '      |> Enum.filter(fn name -> not String.ends_with?(name, ".meta") and String.starts_with?(name, prefix) end)',
        "    else",
        "      []",
        "    end",
        "  end",
        "",
        `  def ${fn}_delete(key) do`,
        `    path = ${fn}_path(key)`,
        "    File.rm(path)",
        '    File.rm(path <> ".meta")',
        "    :ok",
        "  end",
        "",
      );
    }
    lines.push("end", "");
    return lines.join("\n");
  },
};

const ADAPTERS: readonly PhoenixResourceAdapter[] = [
  s3PhoenixAdapter,
  localDiskPhoenixAdapter,
  rabbitmqPhoenixAdapter,
  restApiPhoenixAdapter,
  smtpPhoenixAdapter,
  sesPhoenixAdapter,
  sendgridPhoenixAdapter,
];

export function phoenixResourceAdapterFor(sourceType: string): PhoenixResourceAdapter | undefined {
  return ADAPTERS.find((a) => a.name === sourceType);
}

/** Emit `lib/<app>/resources/<source_type>.ex` modules + the union of
 *  Hex deps for every consumable resource in the system.  Empty when the
 *  deployable wires none. */
export function emitPhoenixResourceFiles(
  sys: { resources: readonly ResourceIR[]; storages: readonly StorageIR[] } | undefined,
  appName: string,
  appModule: string,
): { files: Map<string, string>; hexDeps: Record<string, string> } {
  const files = emissionSink("generator/elixir/adapters/resource-clients");
  const hexDeps: Record<string, string> = {};
  if (!sys) return { files, hexDeps };
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const bySourceType = new Map<string, ResourceIR[]>();
  for (const r of sys.resources) {
    if (r.kind !== "objectStore" && r.kind !== "queue" && r.kind !== "api" && r.kind !== "mailer")
      continue;
    const st = storeType.get(r.storageName);
    if (!st || !phoenixResourceAdapterFor(st)) continue;
    const group = bySourceType.get(st);
    if (group) group.push(r);
    else bySourceType.set(st, [r]);
  }
  for (const [sourceType, group] of bySourceType) {
    const adapter = phoenixResourceAdapterFor(sourceType)!;
    files.set(
      hostAreaFile(appName, "resources", `${snake(sourceType)}.ex`),
      adapter.emitClientModule(group, sys.storages, appModule),
    );
    Object.assign(hexDeps, adapter.hexDeps());
  }
  return { files, hexDeps };
}

/** resourceName → fully-qualified helper module, for routing resource-op
 *  call sites in workflow bodies. */
export function buildPhoenixResourceModules(
  sys: { resources: readonly ResourceIR[]; storages: readonly StorageIR[] } | undefined,
  appModule: string,
): Map<string, string> {
  const out = emissionSink("generator/elixir/adapters/resource-clients");
  if (!sys) return out;
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  for (const r of sys.resources) {
    const st = storeType.get(r.storageName);
    if (st && phoenixResourceAdapterFor(st)) {
      out.set(r.name, resourceModuleName(appModule, st));
    }
  }
  return out;
}
