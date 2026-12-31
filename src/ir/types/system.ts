import type { HandshakeShape } from "../../util/auth-providers.js";
import type { TestClauses, TestStmtIR } from "./aggregate.js";
import type { DataSourceIR, DeployableIR, SubdomainIR } from "./deployment.js";
import type { FieldIR } from "./members.js";
import type { TypeIR } from "./types.js";
import type { ApiIR, UiIR } from "./ui.js";

/** A deployment plan: subdomains grouping bounded contexts, plus the
 * deployable artefacts that ship subsets of those contexts.
 *
 * This is the system as declared, with every tenancy it holds.  It carries no
 * single tenancy, so a reader of tenant facts can't take it: such a reader
 * takes a {@link SystemIR}, the system as one tenancy sees it
 * (`src/ir/util/tenancy-view.ts`). */
export interface DeclaredSystemIR {
  name: string;
  subdomains: SubdomainIR[];
  deployables: DeployableIR[];
  e2eTests: TestE2EIR[];
  /** Optional system-wide user-claim shape.  Populated when the source
   *  declares a `user { ... }` block at system scope.  Required when
   *  any deployable has `auth: { required: true }` (validator
   *  enforces).  The fields are the typed claims that backends decode
   *  JWT tokens into; `currentUser` references in expression bodies
   *  resolve members against this shape. */
  user?: UserIR;
  /** The declared service principals (`user Janitor { role: janitor }`):
   *  named non-human actors a body runs as through `with currentUser = X`. */
  servicePrincipals?: ServicePrincipalIR[];
  /** Optional system-wide OIDC auth config.  Populated when the source
   *  declares an `auth { ... }` block at system scope.  Requires a
   *  `user { ... }` block (validator enforces).  Drives the generated
   *  OIDC verifier + `/auth/*` handshake on opted-in deployables. */
  auth?: AuthIR;
  /** The tenancies the system declares, one per subdomain with a `tenancy
   *  using <Registry>` block, in source order (tenancy.md).  Which one a
   *  context or a deployable belongs to is `tenancyOfContext` /
   *  `tenancyOfDeployable` (`src/ir/util/tenancy-view.ts`). */
  tenancies: TenancyIR[];
  /** Optional system-wide visual-identity tokens.  Populated when the
   *  source declares a `theme { ... }` block at system scope.  Each
   *  deployable rendering a ui consumes the same ThemeIR; the platform's
   *  emitter translates the framework-agnostic tokens into Mantine /
   *  shadcn / etc. theming knobs. */
  theme?: ThemeIR;
  /** System-wide i18n settings.  Always present: `source` is the declared
   *  `i18n { source: … }` tag, or {@link DEFAULT_SOURCE_LOCALE} when the block
   *  is absent. */
  i18n: I18nIR;
  /** UI declarations at system scope.  Each is referenced by
   *  zero-or-more deployables via `DeployableIR.uiName`.  Empty when
   *  the system declares no `ui { ... }` blocks.  Order preserves
   *  source order (matters for stable scaffold expansion). */
  uis: UiIR[];
  /** API declarations at system scope.  Each is a contract derived
   *  from a module's domain — its aggregates, repositories,
   *  workflows become the api's exposed operations.  UIs
   *  reference apis via their own name (`SalesApi.…`); backend
   *  deployables `serves:` a named api; frontend deployables
   *  `consumes:` an api from a named target. */
  apis: ApiIR[];
  /** Storage declarations at system scope.  Each is a physical
   *  infrastructure instance referenced from a `dataSource` binding.
   *  Reusable across deployables. */
  storages: StorageIR[];
  /** DataSource declarations at system scope.  Each binds a
   *  `(BoundedContext, DataSourceKind)` pair to a physical storage,
   *  optionally with per-kind config (`schema:` / `ttl:` /
   *  …).  Deployables list which dataSources they host via the
   *  `resources:` clause. */
  dataSources: DataSourceIR[];
  /** ChannelSource declarations at system scope (channels.md) — the physical
   *  binding of a `channel` to a `storage`, the messaging twin of
   *  `dataSource`.  Deployables do not yet list which they wire; these
   *  bindings drive the `contracts/asyncapi.yaml` emission. */
  channelSources: ChannelSourceIR[];
  /** TimerSource declarations at system scope (scheduling.md, M-T4.1) — a
   *  wall-clock cadence that fires a plain domain `event`, which workflows
   *  react to via the existing `on`/`create … by` triggers.  Time modelled as
   *  an event source, not a new trigger.  The emit owner is DERIVED (not stored
   *  here): the backend deployable whose `migrationsOwner` owns the for-event's
   *  context emits the scheduler, so single-fire lock and DB owner coincide. */
  timerSources: TimerSourceIR[];
  /** Hand-written adapters for ports (target-language.md §10), at system
   *  scope; a deployable binds one per hosted port in `adapters:`. */
  adapters?: AdapterIR[];
}

/** The system as one tenancy sees it: what every generator, plan fact and
 *  tenancy check reads.  Its contexts, apis, uis and deployables are the ones of
 *  that tenancy plus the shared ones, so it is a complete system with at most
 *  one tenancy.  Built by `tenancyViews` (`src/ir/util/tenancy-view.ts`) and
 *  nowhere else.
 *
 *  `tenancy` is a required key: `undefined` says "this system has no tenancy",
 *  never "nobody chose one", and a {@link DeclaredSystemIR} is not assignable. */
export interface SystemIR extends DeclaredSystemIR {
  tenancy: TenancyIR | undefined;
  /** The contexts of this view that belong to no tenancy, where the system
   *  declares several: no declaration there can be a tenant's.  Absent with at
   *  most one tenancy, which every context belongs to. */
  unjoined?: readonly string[];
}

/** Physical binding of a `channel` to a `storage` (channels.md).
 *  System-scope, mirroring `DataSourceIR`.  `channelName` is the bare
 *  channel name; `storageName` the bound storage instance. */
export interface ChannelSourceIR {
  name: string;
  channelName: string;
  storageName: string;
}

/** A wall-clock cadence bound to a domain event (scheduling.md, M-T4.1).
 *  System-scope, the clock twin of `ChannelSourceIR`.  `event` is the resolved
 *  name of the plain `EventDecl` the timer fires; `context` is the bounded
 *  context that declares it (used to derive the emit/lock owner from the
 *  subdomain's `migrationsOwner`).  `cadence` is discriminated by which of the
 *  grammar's `cron:` / `every:` fields was set. */
export interface TimerSourceIR {
  name: string;
  event: string;
  context: string;
  cadence: TimerCadenceIR;
}

/** Timer cadence, discriminated by the grammar field that set it.  `cron` is a
 *  real 5-field expression (or an `@nickname`) passed through to the backend's
 *  native scheduler; `everyMs` is a fixed interval in milliseconds, used only
 *  for cadences cron cannot express (sub-minute / non-dividing). */
export type TimerCadenceIR = { kind: "cron"; cron: string } | { kind: "every"; everyMs: number };

/** A single typed storage instance.  `type` is a registered sourceType
 *  (`src/util/source-types.ts`); the AST validator refuses any other name. */
export interface StorageIR {
  name: string;
  type: StorageKind;
  /** Compose-service handle the deployable shares with the storage,
   *  used as the host name in generated connection strings.  Optional
   *  in v1; when omitted the system orchestrator derives a default. */
  instance?: string;
  /** Source of the runtime connection string — `service(name)` for
   *  intra-compose discovery, `env("VAR")` for environment lookup,
   *  `secret(handle)` for a future secrets-manager binding, or
   *  `literal("…")` for a hard-coded URL.  Optional in v1. */
  connection?: ConnectionSourceIR;
  /** Generic vendor-parameter map (region, bucket, baseUrl, …), validated
   *  per sourceType against the registry config schema.  Empty when the
   *  storage declares no `config { … }`. */
  config: readonly ConfigEntryIR[];
}

export type ConnectionSourceIR =
  | { kind: "service"; service: string }
  | { kind: "env"; env: string }
  | { kind: "secret"; secret: string }
  | { kind: "literal"; literal: string };

/** A single generic `config` entry value (RFC §3.1/§8).  Every value is a
 *  string: the config-key vocabulary (`ConfigKeyType`) has no numeric or
 *  boolean key, so the grammar admits no other value kind. */
export type ConfigValueIR = { kind: "string"; value: string };

/** One `key: value` pair from a `config { … }` map, in declaration order. */
export interface ConfigEntryIR {
  key: string;
  value: ConfigValueIR;
}

export type StorageKind =
  | "postgres"
  | "mysql"
  | "sqlite"
  | "inMemory"
  | "redis"
  | "kafka"
  | "s3"
  | "localDisk"
  | "rabbitmq"
  | "restApi"
  | "smtp"
  | "ses"
  | "sendgrid";

/** System-level `theme { ... }` block.  Tokens are semantic so the
 *  same source applies to whatever target the React generator
 *  picks (Mantine today; shadcn/ui or others tomorrow).  All
 *  fields optional — a `theme {}` block is allowed but produces
 *  the platform's defaults.  Color values are validated to be
 *  CSS hex strings (#RGB / #RRGGBB / #RRGGBBAA); radius is one
 *  of the five named scale steps. */
/** The default source language of a system with no `i18n { … }` block. */
export const DEFAULT_SOURCE_LOCALE = "en";

/** The source language of a system. */
export function sourceLocaleOf(sys: Pick<SystemIR, "i18n">): string {
  return sys.i18n.source;
}

/** The resolved `i18n { … }` block of a system. */
export interface I18nIR {
  /** BCP-47 tag of the language the `.ddd` text is written in. */
  source: string;
}

export interface ThemeIR {
  /** Brand color — e.g. "#3b82f6".  Mantine emitter generates a
   *  10-shade ramp from this hex and registers it as the project's
   *  `primaryColor`. */
  primary?: string;
  /** Secondary brand colour — used by packs that ship a second
   *  named accent (e.g. CSS `--color-secondary`).  Optional. */
  secondary?: string;
  /** Accent colour — third accent slot (e.g. highlight chips,
   *  callouts).  Optional. */
  accent?: string;
  /** Success semantic colour (positive feedback / confirmations). */
  success?: string;
  /** Warning semantic colour (cautions, non-blocking notices). */
  warning?: string;
  /** Error semantic colour (destructive actions, validation errors). */
  error?: string;
  /** Neutral / gray palette source.  Mantine emitter sets
   *  `colors.gray` to a 10-shade ramp from this hex, which Mantine
   *  uses for muted text, borders, dimmed backgrounds, etc. */
  neutral?: string;
  /** Border-radius scale step.  One of the five named values. */
  radius?: "none" | "sm" | "md" | "lg" | "xl";
  /** Body / control font stack.  Passed through verbatim — caller
   *  is responsible for ensuring the named fonts are available
   *  (web font import, system fallback chain). */
  fontFamily?: string;
  /** Monospace font stack — used for code blocks, ID displays,
   *  and other tabular content.  Same pass-through semantics as
   *  `fontFamily`. */
  fontFamilyMono?: string;
  /** Initial colour scheme — `"light"`, `"dark"`, or `"auto"`
   *  (follow system preference).  Packs that support theme
   *  toggling read this as the boot-time default. */
  colorScheme?: "light" | "dark" | "auto";
}

/** System-level `user { ... }` block.  Each field carries an
 *  ordinary TypeIR — primitives, `X id`, enums, value-objects,
 *  optional `T?` — and contributes to the emitted User type plus
 *  the `currentUser` magic identifier's member-access surface. */
/** A declared service principal.  It is a member of every tenant with
 *  `role`, implied by the declaration; its id is derived from its name
 *  (`servicePrincipalId`). */
export interface ServicePrincipalIR {
  name: string;
  /** A catalogue role name. */
  role: string;
}

/** One role of the system's `roles { }` catalogue. */
export interface RoleDeclIR {
  /** The bare name (`clerk`) — also the runtime string of the `role` claim. */
  name: string;
  /** Runtime strings of the permissions the role carries (`grants [ … ]`). */
  grants: string[];
}

export interface UserIR {
  fields: FieldIR[];
  /** The tenancy registry (`tenancy using <Registry>`), when the system
   *  declares one. */
  registry?: string;
}

/** A resolved auth config value — an inline literal or a runtime
 *  `env(VAR)` reference (the deployment supplies the value; it never
 *  bakes into generated source). */
export type AuthValueIR = { kind: "literal"; value: string } | { kind: "env"; env: string };

/** One IdP-claim → `user { ... }`-field mapping. */
export interface ClaimMappingIR {
  /** Target field on the `user { ... }` shape. */
  field: string;
  /** Dotted IdP claim path, e.g. `realm_access.roles`. */
  path: string;
}

/** Fully-resolved OIDC endpoint config: what the model writes, else what a
 *  `provider:` reads from the environment.  Backends never special-case a
 *  provider name. */
export interface OidcConfigIR {
  issuer?: AuthValueIR;
  clientId?: AuthValueIR;
  clientSecret?: AuthValueIR;
  /** The value a token's `audienceClaim` must carry: `audience:`, else the
   *  environment. */
  audience: AuthValueIR;
  /** The access-token claim that names the audience: `audienceClaim:`, else the
   *  provider's, else `aud`. */
  audienceClaim: string;
  /** What the token's `token_use` must say, for a provider that sets it. */
  tokenUse?: string;
  /** Where the provider's sign-in differs from the standard. */
  handshake: HandshakeShape;
  scopes: string[];
}

/** System-level OIDC authentication config (D-AUTH-OIDC).  Populated
 *  when the source declares an `auth { ... }` block; requires a
 *  `user { ... }` block (validator enforces).  Drives the generated
 *  token verifier (filling the existing per-backend verifier seam) and
 *  the `/auth/*` redirect handshake — Loom owns no auth runtime. */
export interface AuthIR {
  /** Provider name as written in source (`keycloak` / `custom` / …).  `undefined` when only a raw `oidc { ... }` block
   *  was given.  Already resolved into `oidc`; retained for emission
   *  hints (e.g. the bundled dev Keycloak). */
  provider?: string;
  /** Resolved endpoints (preset ⊕ explicit `oidc { ... }` overrides). */
  oidc: OidcConfigIR;
  /** IdP-claim → user-field projections. */
  claims: ClaimMappingIR[];
  /** Default-deny posture.  `denyByDefault` (the language default since
   *  M-T3.1) forces every client-reachable command and read on an
   *  `auth: required` deployable to declare a gate; `opt` (written
   *  explicitly) keeps the per-`requires` opt-in. */
  enforcement: "denyByDefault" | "opt";
}

/** System-level tenancy declaration (tenancy.md).  Lowered from
 *  `tenancy using <registryName>` with `tenant: user.<claimField>`: `claimField` names
 *  the `user { … }` claim that partitions the data; `registryName` the
 *  aggregate acting as the tenant registry, in `registryContext`.  Another
 *  context may declare an aggregate of that name, so whether a declaration or an
 *  id is the registry's is asked in `src/ir/util/tenancy-registry.ts` only
 *  (`test/system/tenancy-name-census.test.ts`), never by the name.  Existence is
 *  the linker's job, singularity the tenancy validators', and
 *  an aggregate's tenancy *stance* is derived on demand from
 *  `crossTenant` + capabilities (derive-don't-stamp), never stored on
 *  the IR. */
export interface TenancyIR {
  /** The subdomain whose `tenancy using` block declares it. */
  subdomain: string;
  claimField: string;
  registryName: string;
  /** Absent where the name means no one aggregate, which is refused. */
  registryContext?: string;
  /** The name generated code gives the registry's id type, where a deployable
   *  tells it from another's (`src/ir/plan/shared-names.ts`). */
  registryTypeName?: string;
  /** The aggregates the registry subdomain's `tenancy using <Registry> { … }`
   *  entries bind, by kind: `membership using M(…)`, `partnership using P(…)`. */
  bindings?: { membership?: BoundDeclIR; partnership?: BoundDeclIR };
  /** The `membership using M(inviteTtl: N)` days, when the entry writes one. */
  inviteTtlDays?: number;
  /** The `membership using M(founderRole: R)` role, when the entry writes one:
   *  founding a tenant with an `owner` invites them in this role. */
  founderRole?: string;
}

/** An aggregate a tenancy binds, by its context and its name. */
export interface BoundDeclIR {
  readonly context: string;
  readonly name: string;
}

/** End-to-end test that targets a running deployable. */
export interface TestE2EIR extends TestClauses {
  name: string;
  /** "api" — typed-fetch HTTP test (default).  "ui" — Playwright
   * test driven through the auto-generated page objects in the
   * target `web` deployable's `e2e/pages/`. */
  kind: "api" | "ui";
  deployableName: string;
  statements: TestStmtIR[];
}

/** An `adapter X(params) for Ctx.Port { use: s }` (target-language.md §10). */
export interface AdapterIR {
  name: string;
  /** The port it implements and the context declaring it. */
  context: string;
  port: string;
  /** Its settings, each read from an environment variable at boot. */
  params: AdapterParamIR[];
  /** The storage whose client and base URL it receives (`use:`). */
  use?: string;
}

export interface AdapterParamIR {
  name: string;
  type: TypeIR;
  /** `secret`: its value never reaches a log or a generated file. */
  secret: boolean;
}
