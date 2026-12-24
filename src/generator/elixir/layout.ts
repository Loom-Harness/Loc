// ---------------------------------------------------------------------------
// The Elixir backend's one layout module: where every generated file of a
// Phoenix deployable lives, and the module name each file declares.  Emitters
// ask this module for a path or a module name by WHAT the thing is; none of
// them spells a folder.
//
// Context-first (`src/ir/plan/code-layout.ts`), in Phoenix's own idiom: the
// shared units beside one Phoenix context per hosted bounded context, and one
// web unit per served api.
//
//   lib/<app>/                   the OTP application: application.ex, repo.ex,
//                                release.ex, and the runtime modules no
//                                context owns (outbox, relays, audit, …)
//   lib/<app>/platform/          `<App>.Platform.*`: telemetry, request
//                                context, log formatter, post-commit buffer,
//                                the Repo record seam
//   lib/<app>/kernel/            `<App>.Kernel.*`: the domain errors, and the
//                                `Loom.*` column types every schema uses
//   lib/<app>/<context>.ex       the context module (Phoenix's public API of
//                                the context) and, under `<context>/`, its
//                                schemas, changesets, repositories and the
//                                `events/ workflows/ handlers/ retrievals/ …`
//                                areas (`<App>.<Context>.Events.*` is the
//                                published part)
//   lib/<app>_web/              the web host: router, endpoint, body parser,
//                                fault handler, the OpenAPI spec
//   lib/<app>_web/platform/      `<App>Web.Platform.*`: problem details,
//                                security headers, the probe / error /
//                                spec-serving controllers, the schemas no
//                                api owns
//   lib/<app>_web/<api>/         `<App>Web.<Api>.*`: every controller of one
//                                served api, and its `schemas/`
// ---------------------------------------------------------------------------

import type { CodeLayout } from "../../ir/plan/code-layout.js";
import { snake, upperFirst } from "../../util/naming.js";

/** The unit of a deployable that serves no declared api: the controllers it
 *  derives for its contexts still form one api. */
export const IMPLICIT_API = "Api";

/** The api whose unit holds the controllers derived for `context`'s
 *  aggregates (`codeLayout(...).derivedRoutesApi`), or the implicit api of a
 *  deployable that serves none. */
export function routesApiOf(layout: CodeLayout, context: string): string {
  return layout.derivedRoutesApi(context) ?? IMPLICIT_API;
}

// ---- the OTP application ----------------------------------------------------

/** `lib/<app>/<rel>`: a file of the OTP application no context owns. */
export const hostFile = (app: string, rel: string): string => `lib/${app}/${rel}`;

/** The `Telemetry`-style modules of the `platform` unit. */
export type PlatformModule =
  | "Telemetry"
  | "RequestContext"
  | "LogFormatter"
  | "PostCommit"
  | "RepoRecords"
  | "Channels"
  | "LocalOutbox"
  | "LocalOutboxRelay"
  | "Outbox"
  | "OutboxRelay"
  | "InboxPurge"
  | "ChannelBroker"
  | "ChannelConsumer"
  | "KafkaBroker"
  | "KafkaConsumer";

const PLATFORM_FILE: Readonly<Record<PlatformModule, string>> = {
  Telemetry: "telemetry",
  RequestContext: "request_context",
  LogFormatter: "log_formatter",
  PostCommit: "post_commit",
  RepoRecords: "repo_records",
  Channels: "channels",
  LocalOutbox: "local_outbox",
  LocalOutboxRelay: "local_outbox_relay",
  Outbox: "outbox",
  OutboxRelay: "outbox_relay",
  InboxPurge: "inbox_purge",
  ChannelBroker: "channel_broker",
  ChannelConsumer: "channel_consumer",
  KafkaBroker: "kafka_broker",
  KafkaConsumer: "kafka_consumer",
};

/** `<App>.Platform.<Name>`. */
export const platformModule = (appModule: string, name: PlatformModule): string =>
  `${appModule}.Platform.${name}`;
/** `lib/<app>/platform/<name>.ex`. */
export const platformFile = (app: string, name: PlatformModule): string =>
  `lib/${app}/platform/${PLATFORM_FILE[name]}.ex`;
/** The ExUnit file of a platform module: `test/platform/<name>_test.exs`. */
export const platformTestFile = (name: PlatformModule): string =>
  `test/platform/${PLATFORM_FILE[name]}_test.exs`;
/** `<App>.Platform.<Name>Test`. */
export const platformTestModule = (appModule: string, name: PlatformModule): string =>
  `${appModule}.Platform.${name}Test`;

/** The domain base types of the `kernel` unit. */
export type KernelModule =
  | "GuardError"
  | "MalformedIfMatchError"
  | "NotImplementedError"
  | "SavePreconditionError";

const KERNEL_FILE: Readonly<Record<KernelModule, string>> = {
  GuardError: "guard_error",
  MalformedIfMatchError: "malformed_if_match_error",
  NotImplementedError: "not_implemented_error",
  SavePreconditionError: "save_precondition_error",
};

/** `<App>.Kernel.<Name>`. */
export const kernelModule = (appModule: string, name: KernelModule): string =>
  `${appModule}.Kernel.${name}`;
/** `lib/<app>/kernel/<name>.ex`. */
export const kernelFile = (app: string, name: KernelModule): string =>
  `lib/${app}/kernel/${KERNEL_FILE[name]}.ex`;

/** The column types every schema uses.  They sit under the app's own root
 *  (`columnTypeModules`), and only their file is the kernel's. */
export type KernelColumnType = "datetime" | "value_object";
/** `lib/<app>/kernel/<name>.ex`. */
export const kernelColumnTypeFile = (app: string, name: KernelColumnType): string =>
  `lib/${app}/kernel/${name}.ex`;
/** The namespace of the column types: `Shop.Datetime`, `Shop.ValueObject`.  A
 *  hosted context of one of those names has the module already; the types then
 *  sit beside the other base types, `Shop.Kernel.Datetime`. */
export const columnTypeNamespace = (appModule: string, contexts: readonly string[]): string =>
  contexts.some((c) => c === "Datetime" || c === "ValueObject") ? `${appModule}.Kernel` : appModule;

// ---- a hosted context -------------------------------------------------------

/** The areas inside a context folder. */
export type ContextArea =
  | "events"
  | "workflows"
  | "handlers"
  | "retrievals"
  | "projections"
  | "queryProjections";

const AREA_DIR: Readonly<Record<ContextArea, string>> = {
  events: "events",
  workflows: "workflows",
  handlers: "handlers",
  retrievals: "retrievals",
  projections: "projections",
  queryProjections: "query_projections",
};

const AREA_MODULE: Readonly<Record<ContextArea, string>> = {
  events: "Events",
  workflows: "Workflows",
  handlers: "Handlers",
  retrievals: "Retrievals",
  projections: "Projections",
  queryProjections: "QueryProjections",
};

/** `lib/<app>/<context>.ex`: the context module. */
export const contextModuleFile = (app: string, ctxSnake: string): string =>
  `lib/${app}/${ctxSnake}.ex`;
/** `lib/<app>/<context>/<rel>`: a file of the context. */
export const contextFile = (app: string, ctxSnake: string, rel: string): string =>
  `lib/${app}/${ctxSnake}/${rel}`;
/** `lib/<app>/<context>/<area>/<rel>`. */
export const contextAreaFile = (
  app: string,
  ctxSnake: string,
  area: ContextArea,
  rel: string,
): string => `lib/${app}/${ctxSnake}/${AREA_DIR[area]}/${rel}`;
/** `<Context>.<Area>`: the namespace of one of the context's areas. */
export const areaNamespace = (contextModule: string, area: ContextArea): string =>
  `${contextModule}.${AREA_MODULE[area]}`;

// ---- the web host -----------------------------------------------------------

/** `lib/<app>_web.ex`: the `use <App>Web` macro module. */
export const webEntryFile = (app: string): string => `lib/${app}_web.ex`;
/** `lib/<app>_web/<rel>`: a file of the web host. */
export const webFile = (app: string, rel: string): string => `lib/${app}_web/${rel}`;
/** `lib/<app>_web/<rel>`: a controller no api owns (auth, the SPA fallback,
 *  the object-store pair, the realtime stream). */
export const webControllerFile = (app: string, rel: string): string =>
  `lib/${app}_web/controllers/${rel}`;

/** The modules of the web `platform` unit. */
export type WebPlatformModule =
  | "ProblemDetails"
  | "SecurityHeaders"
  | "ErrorJSON"
  | "ErrorHTML"
  | "HealthController"
  | "MetricsController"
  | "NotFoundController"
  | "OpenapiController"
  | "TestResetController";

const WEB_PLATFORM_FILE: Readonly<Record<WebPlatformModule, string>> = {
  ProblemDetails: "problem_details.ex",
  SecurityHeaders: "security_headers.ex",
  ErrorJSON: "controllers/error_json.ex",
  ErrorHTML: "controllers/error_html.ex",
  HealthController: "controllers/health_controller.ex",
  MetricsController: "controllers/metrics_controller.ex",
  NotFoundController: "controllers/not_found_controller.ex",
  OpenapiController: "controllers/openapi_controller.ex",
  TestResetController: "controllers/test_reset_controller.ex",
};

/** `<App>Web.Platform.<Name>`. */
export const webPlatformModule = (webModule: string, name: WebPlatformModule): string =>
  `${webModule}.Platform.${name}`;
/** `lib/<app>_web/platform/<file>`. */
export const webPlatformFile = (app: string, name: WebPlatformModule): string =>
  `lib/${app}_web/platform/${WEB_PLATFORM_FILE[name]}`;
/** `Platform.<Name>`: a platform module as named relative to `<App>Web`, the
 *  way a router line outside an api scope spells its controller. */
export const webPlatformRelative = (name: WebPlatformModule): string => `Platform.${name}`;

/** `<App>Web.Platform.Schemas`: the OpenAPI schemas no api owns. */
export const webPlatformSchemasModule = (webModule: string): string =>
  `${webModule}.Platform.Schemas`;
/** `lib/<app>_web/platform/schemas/<stem>.ex`. */
export const webPlatformSchemaFile = (app: string, stem: string): string =>
  `lib/${app}_web/platform/schemas/${stem}.ex`;

/** The OpenAPI document module the host serves. */
export const apiSpecModule = (webModule: string): string => `${webModule}.ApiSpec`;
/** `lib/<app>_web/api_spec.ex`. */
export const apiSpecFile = (app: string): string => `lib/${app}_web/api_spec.ex`;

// ---- one served api ---------------------------------------------------------

/** `<App>Web.<Api>`: the namespace of an api unit. */
export const apiNamespace = (webModule: string, api: string): string =>
  `${webModule}.${upperFirst(api)}`;
/** `<App>Web.<Api>.<name>`: a controller of an api unit. */
export const apiModule = (webModule: string, api: string, name: string): string =>
  `${apiNamespace(webModule, api)}.${name}`;
/** `lib/<app>_web/<api>/<rel>`. */
export const apiFile = (app: string, api: string, rel: string): string =>
  `lib/${app}_web/${snake(api)}/${rel}`;
/** `<App>Web.<Api>.Schemas`: the OpenAPI schemas of an api unit. */
export const apiSchemasModule = (webModule: string, api: string): string =>
  `${apiNamespace(webModule, api)}.Schemas`;
/** `lib/<app>_web/<api>/schemas/<stem>.ex`. */
export const apiSchemaFile = (app: string, api: string, stem: string): string =>
  `lib/${app}_web/${snake(api)}/schemas/${stem}.ex`;

/** An Elixir regex source matching a file inside any web unit's `schemas/`
 *  folder (`lib/<app>_web/<unit>/schemas/…`). */
export const WEB_SCHEMAS_PATH_PATTERN = "_web/[^/]+/schemas/";

// ---- host sub-areas ----------------------------------------------------------

/** The folders of the OTP application holding runtime modules no context owns. */
export type HostArea = "scheduler" | "resources" | "audit" | "domainServices";

const HOST_AREA_DIR: Readonly<Record<HostArea, string>> = {
  scheduler: "scheduler",
  resources: "resources",
  audit: "audit",
  domainServices: "domain/services",
};

/** `lib/<app>/<area>/<rel>`. */
export const hostAreaFile = (app: string, area: HostArea, rel: string): string =>
  `lib/${app}/${HOST_AREA_DIR[area]}/${rel}`;
