import type { InheritanceLayout, SavingShape } from "./aggregate.js";
import type { BoundedContextIR } from "./context.js";
import type { ConfigEntryIR } from "./system.js";
import type { Sourced } from "./types.js";

// ---------------------------------------------------------------------------

export interface SubdomainIR {
  name: string;
  contexts: BoundedContextIR[];
  /** Permission catalogue declared via per-subdomain `permissions { ... }`
   *  blocks.  Empty when the subdomain declares none.  Each entry's
   *  `runtimeString` is the value backends compare against
   *  `currentUser.permissions[]` claims; the source-side identifier
   *  (`name`) is what `permissions.<name>` references resolve to in
   *  expression bodies. */
  permissions: PermissionDeclIR[];
  /** The data categories its `sensitivity { … }` catalogue declares, in
   *  declaration order (blocks merged).  Absent when it declares none. */
  sensitivityTags?: readonly string[];
  /** The subdomain's owning deployable.  Populated by `enrichLoomModel` —
   *  the first backend deployable (in declaration order) that hosts any
   *  context from this subdomain and whose platform `needsDb`.  It runs the
   *  subdomain's singleton duties (timers).  Undefined when no deployable
   *  matches (frontend-only subdomains, etc.).  Which deployable carries and
   *  applies a context's migrations is its host — see
   *  `src/ir/plan/migration-chains.ts`. */
  migrationsOwner?: string;
}

/** One permission declared in a subdomain's `permissions { }` block. */
export interface PermissionDeclIR {
  /** Source-side identifier used as `permissions.<name>` in
   *  expression bodies. */
  name: string;
  /** Runtime string emitted when a `permissions.<name>` reference
   *  lowers to a literal — `<lowercased-subdomain>.<name>`.  Stable
   *  across regens so claim payloads can be expressed in plain
   *  strings on the wire. */
  runtimeString: string;
  /** Runtime strings of the permissions that transitively IMPLY this one
   *  (`X implies Y` ⇒ `impliedBy(Y)` includes `X`).  A `contains(this)`
   *  authorization check is expanded to also accept any of these, so holding
   *  a broader permission satisfies a narrower gate.  Empty when
   *  nothing implies it.  See `src/ir/util/permission-closure.ts`
   *  (authorization.md §6). */
  impliedBy: string[];
}

/** D-STORAGE-SPLIT: a per-(context, kind) binding from a domain
 *  context to a physical `storage`.  Carries per-kind config
 *  validated against the resolved storage's `type`. */
export interface DataSourceIR extends Sourced {
  name: string;
  /** Name of the BoundedContext the binding applies to. */
  contextName: string;
  /** Which datalogue kind this binding satisfies for the context. */
  kind: DataSourceKind;
  /** Name of the physical `storage` declaration this binding routes to.
   *  Empty when the binding targets an in-system `api` instead — see
   *  {@link DataSourceIR.apiName}. */
  storageName: string;
  /** Name of the in-system `api` this binding routes to, when `use:` names an
   *  `Api` rather than a `Storage` (M-T4.8).  The address and the operation
   *  set are then DERIVED from the deployable that `serves:` it, so no
   *  `baseUrl` is authored and the emitted client is typed.  Mutually
   *  exclusive with {@link DataSourceIR.storageName} — exactly one is
   *  non-empty on a well-formed binding, which `loom.resource-api-target-kind`
   *  and the IR store checks pin. */
  apiName?: string;
  schema?: string;
  tablePrefix?: string;
  keyPrefix?: string;
  /** Cache TTL in seconds (the source's duration literal, converted).
   *  Validator requires storage type to be cache-capable (e.g. redis) when
   *  this is set. */
  ttl?: number;
  isolationLevel?: "readUncommitted" | "readCommitted" | "repeatableRead" | "serializable";
  /** Set only when the resource declares `readonly:` — absence is "not
   *  declared", which the target-capability check tells apart from a
   *  declared knob no backend realizes. */
  readonly?: boolean;
  /** The binding's `shape: { Agg: … }` map: the saving shape of each named
   *  aggregate of the bound context (see {@link SavingShape}).  The lowerer
   *  folds an entry of a `kind: state` binding onto the aggregate's
   *  `savingShape`.  Omitted when the binding declares none. */
  shapes?: Readonly<Record<string, SavingShape>>;
  /** The binding's `inheritanceUsing: { Agg: … }` map: the table layout of
   *  each named hierarchy member.  Folded onto the aggregate's
   *  `inheritanceUsing` like {@link shapes}.  Omitted when none. */
  inheritanceLayouts?: Readonly<Record<string, InheritanceLayout>>;
  /** Generic vendor-parameter map for the binding (RFC §3.2).  Empty when
   *  none is declared. */
  config: readonly ConfigEntryIR[];
  /** Manual performance indexes declared via `index: [...]`
   *  (uniqueness-and-indexes.md §3.2, D-INDEX-INFRA).  Each entry names its
   *  target entity EXPLICITLY (an aggregate or one of its contained parts in
   *  the binding's context) plus the column(s) — one for a single-column
   *  index, several for a composite.  Always non-unique — uniqueness is the
   *  domain `unique (...)` invariant.  Empty when none declared. */
  manualIndexes: readonly ManualIndexIR[];
}

/** One `index: [...]` entry — an explicitly-targeted performance index on a
 *  storage binding (uniqueness-and-indexes.md §3.2).  `entity` is an aggregate
 *  or contained-part name in the binding's context; `columns` are its
 *  field names.  The migrations builder places the index on that entity's
 *  table, named `<table>_<cols>_idx`, non-unique. */
export interface ManualIndexIR {
  entity: string;
  columns: readonly string[];
}

export type DataSourceKind =
  | "state"
  | "eventLog"
  | "cache"
  | "objectStore"
  | "queue"
  | "api"
  | "mailer";

/** Access mode used to reach a source in a given context (RFC §3.5).
 *  Owned here (the IR vocabulary); the sourceType registry declares
 *  which interfaces each `(sourceType, kind)` exposes. */
export type LoomInterface = "sql" | "rest" | "graphql" | "webSocket" | "amqp" | "sdk";

/** A derived, implicit logical *need*: what a bounded context requires
 *  of its data layer, independent of the technology that satisfies it
 *  (RFC §3.3).  Needs are not authored — they are derived during
 *  enrichment from how the context's aggregates persist, and threaded
 *  onto `EnrichedSystemIR.needs`.  A `resource` binding satisfies a need
 *  when its `sourceType` supports the need's `kind` and offers all the
 *  need's `capabilities` (validated in IR; RFC §5). */
export interface NeedIR {
  /** The bounded context that has the need. */
  contextName: string;
  /** The required (surface) kind — the `(context, kind)` routing key. */
  kind: DataSourceKind;
  /** Capabilities the context requires within that kind. */
  capabilities: readonly string[];
}

// `web` is the static-bundle frontend host: it targets a backend, inherits
// its contexts, owns no database, and renders its bound `ui` in that ui's
// `framework:` (react / vue / svelte / angular), served as a built bundle
// (D-WEB-PLATFORM).  `feliz` and `flutter` are frontends that build with their
// own toolchains.
//
// `elixir` is the fullstack Phoenix LiveView platform: a single deployable
// serves a Phoenix API AND mounts a `ui:` whose pages render as LiveView
// modules against the `coreComponents` HEEx pack.  It owns its own database
// and never declares `targets:`.
//
// `java` / `dotnet` are backends that mount an embedded SPA when the
// deployable declares `ui:`; `node` / `python` are backend-only.
export type Platform =
  | "dotnet"
  | "node"
  | "web"
  | "feliz"
  | "flutter"
  | "elixir"
  | "python"
  | "java"
  | "gateway"
  | "mock";

// The `shape: …` platform-axes lookup (`PLATFORM_SAVING_SHAPES`) lives in
// `src/util/platform-axes.ts` so the language validators may consume it
// without a backward `language → ir` value edge.  It type-depends on
// `Platform` / `SavingShape` here.

/** The `tenant:` clause of a deployable. */
export type TenantSourceIR =
  | { kind: "claim"; claim: string }
  | { kind: "header"; name: string }
  | { kind: "path"; name: string };

export interface DeployableIR extends Sourced {
  name: string;
  /** The platform **family** (`"node"`, `"dotnet"`, `"web"`, …) —
   *  the closed union every downstream consumer branches on.  A
   *  `family@version` pin in the source is normalised here to its
   *  family so `platform === "node"` etc. stay valid. */
  platform: Platform;
  /** The fully-qualified backend ref (`"node@v5"`) after lowering,
   *  mirroring `design?`.  Bareword `platform: node` resolves through
   *  `BUILTIN_PLATFORM_LATEST`; a pin (`platform: "node@v5"`) flows
   *  through as written.  For a frontend platform (`web`, `feliz`,
   *  `flutter`) this equals `platform` (they version via the design/stack axis,
   *  not here).  The system orchestrator's dispatch keys on `platform`
   *  while every family has exactly one registered version. */
  platformRef: string;
  /** Names of bounded contexts hosted by this deployable.  For a
   * frontend, inherited from the targeted backend deployable. */
  contextNames: string[];
  /** The adapters this deployable binds, one per hosted port
   *  (target-language.md §10). */
  adapterNames?: string[];
  /** Names of dataSource declarations the deployable wires up.
   *  Empty for frontend-only deployables.  Validator enforces that
   *  every listed dataSource's `for:` is one of `contextNames`. */
  dataSourceNames: string[];
  /** Names of channelSource declarations the deployable wires up — the
   *  messaging twin of `dataSourceNames` (channels.md §"Surface — transport
   *  binding").  Listing a binding routes the channel's
   *  events over its broker for this deployable (producer and/or consumer
   *  side is derived from the hosted contexts).  Empty ⇒ the channel's
   *  events reach this deployable only via in-process dispatch. */
  channelSourceNames: string[];
  /** How a request names its tenant (`tenant:`): a claim of the `user { }` block,
   *  a request header or a path parameter.  Absent when the deployable
   *  declares no `tenant:` (the plan fact `tenantSourceOf` then falls back to
   *  the system's tenancy claim). */
  tenant?: TenantSourceIR;
  /** The origins (`https://host[:port]`) a route's redirect may point at
   *  beyond the deployable's own, which is always allowed.  Empty: own origin
   *  only. */
  origins: string[];
  /** HTTP port the deployable's web server listens on. */
  port: number;
  /** Backend deployable this frontend talks to.  Set only on a frontend;
   * the frontend's API base URL is derived from the target's port. */
  targetName?: string;
  /** Design-system template pack the React frontend generator renders
   *  pages against.  Built-ins: "mantine", "chakra", "mui", "shadcn",
   *  "coreComponents".  A string starting with "./" or "/" is a custom
   *  pack path resolved relative to the .ddd file (a directory
   *  containing pack.json).  Only meaningful on a deployable that mounts
   *  a ui; ignored otherwise.
   *
   *  After lowering this field is always fully qualified
   *  (`family@version`, e.g. `"mantine@v9"`) for built-in packs.  The
   *  bareword DSL form `design: mantine` resolves through
   *  `BUILTIN_PACK_LATEST` during lowering, so downstream consumers
   *  (generator dispatch in `src/generator/react/index.ts`, the
   *  build-matrix CI test, snapshot fixtures) see an unambiguous
   *  string and don't need to re-resolve the toolchain default.
   *  Custom paths flow through verbatim.
   *
   *  Named `design` rather than `ui` because the test DSL already
   *  uses `ui.workflows.X(...)` as a member-access namespace; making
   *  `ui` a keyword in the deployable block would shadow the test-DSL
   *  accessor and break parsing of existing examples. */
  design?: string;
  /** For a custom `design:` path: the directory of the `.ddd` file that
   *  declared this deployable, which a RELATIVE path resolves against
   *  (`resolvePackDir(design, designBaseDir)`).  Absent for built-in packs
   *  and for a model with no file location (an in-memory source). */
  designBaseDir?: string;
  /** The `persistence:` realization axis (D-REALIZATION-AXES), mapped onto
   *  the D-ADAPTER-HOME `persistence` adapter.  Optional in the type but
   *  **always concrete on backend deployables post-lowering** (normalized to
   *  the platform's default, mirroring how `design` is resolved via
   *  `BUILTIN_PACK_LATEST`); left `undefined` on frontend deployables, which
   *  carry no domain realization.  Each backend has one fixed emission style
   *  and one directory layout; neither is an axis. */
  persistence?: string;
  /** Per-deployable auth opt-in.  Populated when the source declares
   *  `auth: required` or `auth: ui` on the deployable.  Backends with
   *  `auth.required === true` emit JWT-decode middleware + a verifier
   *  hook the user implements; a frontend with `auth.ui === true`
   *  mounts the login redirect + route guard under the system
   *  `auth { ... }` block.  Deployables without this stay open
   *  (existing behaviour). */
  auth?: { required: boolean; ui: boolean };
  /** Name of the `ui { ... }` SystemMember this deployable serves.
   *  Set when the source declares
   *  either `ui: <Name>` (sugar) or `ui <Name> { framework: ... }`
   *  (full block).  Validator ensures the referenced ui
   *  exists, the deployable's platform supports a UI mount, and the
   *  framework value is one of the v0-allowed alternatives.  Empty
   *  string is never produced — undefined ⇒ no UI binding. */
  uiName?: string;
  /** Frontend rendering technology — `react` is the only v0 value
   *  (default when `ui:` is set without an explicit `framework:`).
   *  Future LiveView / Blazor backends extend this enum without
   *  breaking the deployable IR. */
  uiFramework?: string;
  /** D-PHOENIX-SURFACE: the `ui` declarations this deployable `hosts:`.
   *  The host↔ui relation that supersedes `uiName` (the legacy single
   *  `ui:` binding).  A list from day one so a deployable can host
   *  several UIs (the deferred one-ui-many-frameworks case).  Empty
   *  when the source uses the legacy `ui:` binding instead.  When
   *  present and the legacy binding is absent, `uiName`/`uiFramework`
   *  fall back to the first entry (the framework comes from the `ui`
   *  declaration itself, not the platform). */
  hostedUiNames: string[];
  /** Apis this backend deployable serves.  Each
   *  entry references an `Api` declared at system scope.  Empty
   *  for frontend deployables and for backends that haven't yet
   *  migrated to the explicit composition syntax. */
  serves: string[];
  /** UI api parameter bindings for frontend
   *  deployables.  Each entry binds a UI parameter (declared as
   *  `api <Name>: <Api>` in the ui block) to the backend
   *  deployable that supplies it (which must `serves:` the
   *  param's contract).  Empty for backend deployables and for
   *  frontends whose UI declares no api parameters. */
  uiBindings: UiParamBindingIR[];
  /** Optional favicon path — relative to the source `.ddd` file.
   *  Carried verbatim through lowering; the React generator
   *  resolves the path, copies the referenced file into
   *  `public/favicon.<ext>`, and emits a corresponding
   *  `<link rel="icon">` in the generated `index.html`. */
  favicon?: string;
  /** The web deployables a `gateway` serves behind one front door, each under
   *  its base path, in source order.  Present only when the source declares
   *  `gathers:`. */
  gathers?: GatheredPartIR[];
  /** A gateway's hand-written list of apps (`apps { app <part> label "…" }`),
   *  in source order.  Present only when the source declares the block. */
  apps?: GatewayAppIR[];
}

/** One app a gateway lists: a part it gathers and the label it shows. */
export interface GatewayAppIR {
  /** The gathered deployable's name. */
  part: string;
  /** The label, in the source language. */
  label: string;
}

/** One web deployable a gateway gathers. */
export interface GatheredPartIR {
  /** The gathered deployable's name. */
  deployable: string;
  /** The base path it is served under (`/`, `/ops`). */
  path: string;
}

/** A single UI-parameter binding on a frontend deployable.
 *  Maps the UI parameter's local name to the backend deployable
 *  that fills it. */
export interface UiParamBindingIR {
  /** Local UI parameter name (matches `api <name>: <Api>` in the ui block). */
  paramName: string;
  /** Name of the backend deployable that supplies the param's contract. */
  sourceDeployableName: string;
}
