// Reading a generated Elixir project by what a file IS, not where it lives.
//
// The output is laid out context-first (src/generator/elixir/layout.ts): the
// platform and kernel modules sit in their own folders, a controller and its
// schemas in the api unit serving their context, the probe and error modules
// in the web platform, the OpenAPI document module at the web host.  A test
// that names a file by its old flat path asks `exPath` where it is now.

const PLATFORM = new Set(["telemetry", "request_context", "log_formatter", "post_commit"]);
const KERNEL = new Set([
  "guard_error",
  "malformed_if_match_error",
  "not_implemented_error",
  "save_precondition_error",
  "loom_datetime",
  "loom_value_object",
]);
const RUNTIME = new Set([
  "channels",
  "local_outbox",
  "local_outbox_relay",
  "loom_outbox",
  "outbox_relay",
  "inbox_purge",
  "channel_broker",
  "channel_consumer",
  "kafka_broker",
  "kafka_consumer",
]);
const WEB_AUTH = new Set([
  "auth.ex",
  "browser_auth.ex",
  "dev_browser_auth.ex",
  "auth/token.ex",
  "auth/jwks_strategy.ex",
  "controllers/auth_controller.ex",
]);
const WEB_PLATFORM_CONTROLLERS = new Set([
  "error_json",
  "error_html",
  "health_controller",
  "metrics_controller",
  "not_found_controller",
  "openapi_controller",
  "test_reset_controller",
]);

/** The path in `files` that the legacy flat path `legacy` names now. */
export function exPath(files: ReadonlyMap<string, string>, legacy: string): string {
  if (files.has(legacy)) return legacy;
  const m = /^(.*?)lib\/(\w+?)(_web)?\/(.*)$/.exec(legacy);
  if (!m) return legacy;
  const [, pre, app, web, rel] = m as unknown as [
    string,
    string,
    string,
    string | undefined,
    string,
  ];
  const base = `${pre}lib/${app}${web ?? ""}`;
  const stem = rel.replace(/^.*\//, "").replace(/\.ex$/, "");
  const find = (pred: (p: string) => boolean): string => {
    const hits = [...files.keys()].filter((p) => p.startsWith(`${base}/`) && pred(p)).sort();
    return hits[0] ?? legacy;
  };
  if (!web) {
    if (PLATFORM.has(stem) && rel === `${stem}.ex`) return `${base}/platform/${stem}.ex`;
    if (KERNEL.has(stem) && rel === `${stem}.ex`) return `${base}/kernel/${stem}.ex`;
    if (RUNTIME.has(stem) && rel === `${stem}.ex`) return `${base}/platform/${stem}.ex`;
    if (rel === "repo/records.ex") return `${base}/platform/repo_records.ex`;
    return legacy;
  }
  if (WEB_AUTH.has(rel)) return `${base}/platform/${rel}`;
  if (rel === "problem_details.ex" || rel === "security_headers.ex")
    return `${base}/platform/${rel}`;
  if (rel.startsWith("controllers/") && WEB_PLATFORM_CONTROLLERS.has(stem))
    return `${base}/platform/${rel}`;
  if (/^api\/\w+_spec\.ex$/.test(rel)) return `${base}/api_spec.ex`;
  if (rel.startsWith("api/schemas/"))
    return find((p) => p.endsWith(`/schemas/${rel.slice("api/schemas/".length)}`));
  const routes = /^controllers\/(\w+)_routes_controller\.ex$/.exec(rel);
  if (routes) return `${base}/${routes[1]}/${stem}.ex`;
  if (rel.startsWith("controllers/") && /_controller\.ex$/.test(stem + ".ex")) {
    const inUnit = find((p) => {
      const parts = p.slice(base.length + 1).split("/");
      return parts.length === 2 && parts[1] === `${stem}.ex` && parts[0] !== "platform";
    });
    return inUnit;
  }
  return legacy;
}

/** The content of the file the legacy flat path names. */
export function exGet(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  return files.get(exPath(files, legacy));
}
