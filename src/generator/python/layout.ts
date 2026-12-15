// ---------------------------------------------------------------------------
// The python backend's one layout module: where every generated file of a
// FastAPI deployable lives and the dotted module name every emitter imports it
// by.  Emitters name a module by WHAT it is — a fixed runtime module through
// `PYM`, a module that depends on the model through a virtual module
// (`vIds`, `vAgg`, …) — and the output map (`PyOutputMap`) resolves each
// virtual module for the deployable being emitted, so no emitter knows a
// folder.
//
// Context-first (`src/ir/plan/code-layout.ts`): the shared units beside one
// package per hosted context and one per served api.
//
//   app/main.py       the ASGI entrypoint (`uvicorn app.main:app`): app
//                     assembly, middleware, mounting of every api router
//   host/             the pooled cross-context runtime: dispatch, channels,
//                     realtime, scheduling, seeds, and the routes of workflows,
//                     projections and files; the events of other deployables a
//                     wired channel delivers
//   platform/         technical runtime: settings, db/ (engine, transaction,
//                     migrations, read scope, runtime tables), http/ (problem
//                     details, security headers, wire primitives), obs/,
//                     auth/, resources/, the in-process event dispatcher
//   kernel/           domain base types: errors, paging, the event protocol,
//                     money, file refs, the root-level value objects and
//                     enums, id brands of contexts hosted elsewhere
//   <context>/        contracts.py (ids and the published declarations),
//                     domain.py, models.py (one SQLAlchemy `Base` per
//                     context), repository.py, schemas.py, service.py
//   <api>/            router.py plus one module per aggregate holding every
//                     route of one served api; `routes.py` holds its explicit
//                     routes
//   tests/<context>/  the colocated pytest modules of a context
// ---------------------------------------------------------------------------

import type { CodeLayout } from "../../ir/plan/code-layout.js";
import { pythonIdent, snake } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { moduleOfPath } from "../_imports/python.js";
import { DOMAIN_NAMES, pythonModuleFnName } from "../_symbols/plan.js";

export { moduleOfPath };

/** The project-relative file of a dotted module (`app.orders.domain` →
 *  `app/orders/domain.py`). */
export const pathOfModule = (module: string): string => `${module.split(".").join("/")}.py`;

/** The docstring a merged module opens with. */
export function moduleDoc(module: string): string {
  const leaf = module.split(".").at(-1) ?? module;
  const title: Record<string, string> = {
    contracts: "Published ids and declarations",
    domain: "Domain model",
    models: "SQLAlchemy persistence models",
    repository: "Repositories",
    schemas: "Pydantic wire models",
    service: "Application handlers",
    events: "Domain events",
    ids: "Branded id types",
    value_objects: "Enums and value objects",
  };
  return `"""${title[leaf] ?? leaf} of ${module.split(".").slice(0, -1).join(".")}.  Auto-generated."""`;
}

/** Names an `app/` entry already owns: the shared units and the host module
 *  `main.py` (a package of the same name would shadow it). */
const RESERVED_UNIT_FOLDERS: ReadonlySet<string> = new Set(["host", "platform", "kernel", "main"]);

/** An aggregate's routes module stem: its route segment, escaped when it is a
 *  python keyword (`as`) or names one of the api's own modules (`routes`). */
function aggregateRouteStem(agg: string): string {
  const stem = pythonIdent(routeSegmentFor(agg));
  return stem === "router" || stem === "routes" ? `${stem}_` : stem;
}

/** A context or api package folder: the name in snake case, escaped when it
 *  is a python keyword or names a shared unit. */
export function unitFolder(name: string): string {
  const ident = pythonIdent(name);
  return RESERVED_UNIT_FOLDERS.has(ident) ? `${ident}_` : ident;
}

// ---------------------------------------------------------------------------
// Shared files
// ---------------------------------------------------------------------------

/** Files of the shared units and the project root. */
export const PY_FILES = {
  appInit: "app/__init__.py",
  main: "app/main.py",
  // host/
  hostInit: "app/host/__init__.py",
  dispatch: "app/host/dispatch.py",
  channels: "app/host/channels.py",
  realtime: "app/host/realtime.py",
  scheduling: "app/host/scheduling.py",
  seed: "app/host/seed.py",
  hostEvents: "app/host/events.py",
  hostIds: "app/host/ids.py",
  readScope: "app/host/read_scope.py",
  authMiddleware: "app/host/auth_middleware.py",
  workflowsRoutes: "app/host/workflows_routes.py",
  projectionsRoutes: "app/host/projections_routes.py",
  queryProjectionsRoutes: "app/host/query_projections_routes.py",
  filesRoutes: "app/host/files_routes.py",
  // platform/
  platformInit: "app/platform/__init__.py",
  settings: "app/platform/settings.py",
  events: "app/platform/events.py",
  byIdCache: "app/host/by_id_cache.py",
  auditHistoryLog: "app/platform/audit/history.py",
  dbInit: "app/platform/db/__init__.py",
  dbEngine: "app/platform/db/engine.py",
  dbTransaction: "app/platform/db/transaction.py",
  dbWire: "app/platform/db/wire.py",
  dbMigrate: "app/platform/db/migrate.py",
  dbSchema: "app/platform/db/schema.py",
  dbAudit: "app/platform/db/audit.py",
  dbProvenance: "app/platform/db/provenance.py",
  dbSavepoint: "app/platform/db/savepoint.py",
  httpInit: "app/platform/http/__init__.py",
  httpProblem: "app/platform/http/problem.py",
  httpSecurityHeaders: "app/platform/http/security_headers.py",
  httpWire: "app/platform/http/wire_models.py",
  obsInit: "app/platform/obs/__init__.py",
  obsLog: "app/platform/obs/log.py",
  obsMiddleware: "app/platform/obs/middleware.py",
  obsTracing: "app/platform/obs/tracing.py",
  obsMetrics: "app/platform/obs/metrics.py",
  resourcesInit: "app/platform/resources/__init__.py",
  apiClients: "app/platform/resources/api_clients.py",
  authInit: "app/platform/auth/__init__.py",
  // kernel/
  kernelInit: "app/kernel/__init__.py",
  errors: "app/kernel/errors.py",
  paging: "app/kernel/paging.py",
  kernelEvents: "app/kernel/events.py",
  numeric: "app/kernel/numeric.py",
  fileRef: "app/kernel/file_ref.py",
  kernelIds: "app/kernel/ids.py",
  kernelValueObjects: "app/kernel/value_objects.py",
  kernelSchemas: "app/kernel/schemas.py",
  provenance: "app/kernel/provenance.py",
  // project root
  pyproject: "pyproject.toml",
  dockerfile: "Dockerfile",
  dockerignore: ".dockerignore",
  certs: "certs/.gitkeep",
  migrations: "migrations",
  migrationsKeep: "migrations/.gitkeep",
  testsRoot: "tests",
} as const;

/** `app/platform/obs/<name>.py`. */
export const obsFile = (name: string): string => `app/platform/obs/${name}.py`;
/** `app/platform/auth/<name>.py`. */
export const authFile = (name: string): string => `app/platform/auth/${name}.py`;
/** `app/platform/resources/<name>.py` — a resource verb client. */
export const resourceFile = (name: string): string => `app/platform/resources/${name}.py`;

type FileKey = keyof typeof PY_FILES;

/** The dotted module of every shared python file. */
export const PYM = Object.fromEntries(
  Object.entries(PY_FILES)
    .filter(([, p]) => p.endsWith(".py"))
    .map(([k, p]) => [k, moduleOfPath(p)]),
) as { readonly [K in FileKey]: string };

/** The dotted module of an obs / auth / resource module by its name. */
export const obsModule = (name: string): string => moduleOfPath(obsFile(name));
export const authModule = (name: string): string => moduleOfPath(authFile(name));
export const resourceModule = (name: string): string => moduleOfPath(resourceFile(name));

/** The shared packages every deployable carries (empty `__init__.py`). */
export const SHARED_PACKAGE_INITS: readonly string[] = [
  PY_FILES.appInit,
  PY_FILES.platformInit,
  PY_FILES.httpInit,
  PY_FILES.obsInit,
];

/** The generator-owned modules whose members the model never declares: a
 *  member name a model type also spells is aliased on the framework side. */
export const FIXED_MODULES: ReadonlySet<string> = new Set([
  PYM.errors,
  PYM.paging,
  PYM.kernelEvents,
  PYM.fileRef,
  PYM.events,
  PYM.dbSchema,
  PYM.httpProblem,
  PYM.obsLog,
  authModule("user"),
]);

// ---------------------------------------------------------------------------
// Context and api files
// ---------------------------------------------------------------------------

/** The files one context owns. */
export const contextFiles = (context: string) => {
  const dir = `app/${unitFolder(context)}`;
  return {
    dir,
    init: `${dir}/__init__.py`,
    contracts: `${dir}/contracts.py`,
    domain: `${dir}/domain.py`,
    models: `${dir}/models.py`,
    repository: `${dir}/repository.py`,
    schemas: `${dir}/schemas.py`,
    service: `${dir}/service.py`,
    externInit: `${dir}/extern/__init__.py`,
    /** An aggregate's user-owned extern hook module. */
    extern: (aggName: string) => `${dir}/extern/${snake(aggName)}_extern.py`,
    implInit: `${dir}/impl/__init__.py`,
    /** A handler's user-owned implementation module (`stem` is its snake name). */
    impl: (stem: string) => `${dir}/impl/${stem}_impl.py`,
    /** A hand-written handler's generated request / context module, which the
     *  user-owned implementation imports. */
    implCtx: (fnName: string) => `${dir}/impl/${fnName}_ctx.py`,
    /** The colocated pytest module of a subject. */
    test: (subject: string) => `tests/${unitFolder(context)}/test_${snake(subject)}.py`,
  };
};

/** The dotted module of a context's package or one of its modules. */
export const contextModules = (context: string) => {
  const f = contextFiles(context);
  return {
    package: moduleOfPath(f.init),
    contracts: moduleOfPath(f.contracts),
    domain: moduleOfPath(f.domain),
    models: moduleOfPath(f.models),
    repository: moduleOfPath(f.repository),
    schemas: moduleOfPath(f.schemas),
    service: moduleOfPath(f.service),
    extern: (aggName: string) => moduleOfPath(f.extern(aggName)),
    externPackage: moduleOfPath(f.externInit),
    impl: (stem: string) => moduleOfPath(f.impl(stem)),
    implCtx: (fnName: string) => moduleOfPath(f.implCtx(fnName)),
  };
};

/** The files of one served api's unit. */
export const apiFiles = (api: string) => {
  const dir = `app/${unitFolder(api)}`;
  return {
    dir,
    init: `${dir}/__init__.py`,
    /** The router of every derived route of the api. */
    router: `${dir}/router.py`,
    /** The routes derived for one aggregate (or polymorphic base). */
    aggregateRoutes: (agg: string) => `${dir}/${aggregateRouteStem(agg)}.py`,
    /** The api's explicit `route`s. */
    routes: `${dir}/routes.py`,
  };
};

export const apiModules = (api: string) => {
  const f = apiFiles(api);
  return {
    package: moduleOfPath(f.init),
    router: moduleOfPath(f.router),
    aggregateRoutes: (agg: string) => moduleOfPath(f.aggregateRoutes(agg)),
    routes: moduleOfPath(f.routes),
  };
};

/** The unit of a deployable that serves no declared api: the routes it derives
 *  for its contexts still form one api. */
export const IMPLICIT_API = "Api";

/** The api whose unit holds the routes derived for `context`'s aggregates
 *  (`codeLayout(...).derivedRoutesApi`), or the implicit api of a deployable
 *  that serves none. */
export function routesApiOf(layout: CodeLayout, context: string): string {
  return layout.derivedRoutesApi(context) ?? IMPLICIT_API;
}

// ---------------------------------------------------------------------------
// Virtual modules — the modules a piece of model code imports, named by WHAT
// they are and resolved by `PyLayout.resolve` for the deployable at hand.
//
//   ids.<Name>        the id brand `<Name>Id` of an aggregate / part
//   vo.<Name>         an enum or value-object class
//   event.<Name>      an event dataclass
//   agg.<Name>        an aggregate or entity-part class
//   port.<Agg>        the repository port of an aggregate
//   repo.<Agg>        the repository of an aggregate
//   row.<Row>         a SQLAlchemy row class
//   wire.<Vo>         the pydantic wire model of a value object
//   routes.<Agg>      the derived routes of an aggregate, in its api unit
//   service.<Ctx>     a context's application handlers
//   dsvc.<Svc>        a domain service's functions
//   extern.<Agg>      an aggregate's extern hook module
//   externpkg.<Agg>   the package holding an aggregate's extern hook module
//   handler.<Handler> the module holding a command / query handler
//   impl.<Handler>    an extern handler's implementation module
//   implctx.<Handler> an extern handler's generated request / context module
// ---------------------------------------------------------------------------

/** The prefix of a virtual module: a valid dotted path no import statement or
 *  model type spells. */
const VIRTUAL_PREFIX = "__loom__";

/** Matches one virtual module wherever it is spelled. */
export const VIRTUAL_MODULE = /__loom__\.([a-z]+)\.(\w+)/g;

const virtual = (kind: string, name: string): string => `${VIRTUAL_PREFIX}.${kind}.${name}`;

export const vIds = (name: string): string => virtual("ids", name);
export const vVo = (name: string): string => virtual("vo", name);
export const vEvent = (name: string): string => virtual("event", name);
export const vAgg = (name: string): string => virtual("agg", name);
export const vPort = (agg: string): string => virtual("port", agg);
export const vRepo = (agg: string): string => virtual("repo", agg);
export const vRow = (row: string): string => virtual("row", row);
export const vWire = (vo: string): string => virtual("wire", vo);
export const vRoutes = (agg: string): string => virtual("routes", agg);
export const vService = (context: string): string => virtual("service", context);
export const vDomainService = (svc: string): string => virtual("dsvc", svc);
export const vExternPackage = (agg: string): string => virtual("externpkg", agg);
export const vHandler = (handler: string): string => virtual("handler", handler);
export const vImpl = (handler: string): string => virtual("impl", handler);
export const vImplCtx = (handler: string): string => virtual("implctx", handler);

/** The runtime names of the in-process event dispatcher module. */
export type EventRuntimeName =
  | "DomainEventDispatcher"
  | "NoopDomainEventDispatcher"
  | "PostCommitDispatcher"
  | "post_commit";

/** Hand-written `from … import …` lines for event code: the kernel's
 *  `DomainEvent` protocol, the dispatcher runtime, and each event class from
 *  the module the layout files it in. */
export function eventImportLines(opts: {
  readonly domainEvent?: boolean;
  readonly runtime?: readonly EventRuntimeName[];
  readonly events?: Iterable<string>;
}): string[] {
  const out: string[] = [];
  if (opts.domainEvent) out.push(`from ${PYM.kernelEvents} import DomainEvent`);
  if (opts.runtime && opts.runtime.length > 0) {
    out.push(`from ${PYM.events} import ${opts.runtime.join(", ")}`);
  }
  for (const name of new Set(opts.events ?? [])) out.push(`from ${vEvent(name)} import ${name}`);
  return out;
}

/** Hand-written import lines for aggregate classes (`from <domain> import X`). */
export const aggregateImportLines = (names: Iterable<string>): string[] =>
  [...new Set(names)].map((n) => `from ${vAgg(n)} import ${n}`);

// ---------------------------------------------------------------------------
// The layout of one deployable
// ---------------------------------------------------------------------------

/** What the layout needs of a hosted context. */
export interface LayoutContext {
  readonly name: string;
  readonly aggregates: readonly {
    readonly name: string;
    readonly parts: readonly { readonly name: string }[];
  }[];
  readonly domainServices: readonly { readonly name: string }[];
  readonly commandHandlers: readonly { readonly name: string }[];
  readonly queryHandlers: readonly { readonly name: string }[];
}

export class PyLayout {
  private readonly rows = new Map<string, string>();
  private readonly aggregateOwner = new Map<string, string>();
  private readonly serviceOwner = new Map<string, string>();
  private readonly handlerOwner = new Map<string, string>();
  private readonly modelsModules = new Set<string>();
  private readonly claimIds = new Set<string>();

  constructor(
    readonly plan: CodeLayout,
    contexts: readonly LayoutContext[],
  ) {
    for (const c of contexts) {
      this.modelsModules.add(contextModules(c.name).models);
      for (const a of c.aggregates) {
        this.aggregateOwner.set(a.name, c.name);
        for (const p of a.parts) this.aggregateOwner.set(p.name, c.name);
      }
      for (const s of c.domainServices) this.serviceOwner.set(s.name, c.name);
      for (const h of [...c.commandHandlers, ...c.queryHandlers])
        this.handlerOwner.set(h.name, c.name);
    }
  }

  /** True for a context's models module: its members are generator-owned row
   *  classes, so a model type of the same name wins the bare spelling. */
  isModelsModule(module: string): boolean {
    return this.modelsModules.has(module);
  }

  /** The api unit holding the derived routes of `context`. */
  routesApi(context: string): string {
    return routesApiOf(this.plan, context);
  }

  /** The context declaring aggregate (or part) `name`. */
  contextOfAggregate(name: string): string {
    const c = this.aggregateOwner.get(name);
    if (c === undefined) throw new Error(`python layout: no hosted context declares '${name}'`);
    return c;
  }

  /** The context declaring command / query handler `name`. */
  contextOfHandler(name: string): string {
    const c = this.handlerOwner.get(name);
    if (c === undefined)
      throw new Error(`python layout: no hosted context declares handler '${name}'`);
    return c;
  }

  /** Record that the row classes `names` are declared by the models module of
   *  `unit` (a context name, or `"platform"` for the runtime tables). */
  declareRows(unit: string, names: Iterable<string>): void {
    const module = unit === "platform" ? PYM.dbSchema : contextModules(unit).models;
    for (const n of names) {
      const prior = this.rows.get(n);
      if (prior !== undefined && prior !== module) {
        throw new Error(`python layout: row class '${n}' is declared in ${prior} and ${module}`);
      }
      this.rows.set(n, module);
    }
  }

  /** The module a declaration `name` playing `role` is filed in: its context's
   *  contracts when published, else its domain; `kernelModule` for a
   *  root-level or foreign declaration. */
  private declModule(
    kinds: readonly ("enum" | "value-object" | "event")[],
    role: "enum" | "value-object" | "event",
    name: string,
    kernelModule: string,
  ): string {
    for (const kind of kinds) {
      const home = this.plan.homeOf(kind, name);
      if (home === undefined) continue;
      if (home.unit === "kernel") return kernelModule;
      const placed = this.plan.placeOf(role, home, name);
      if (placed.unit !== "context") return kernelModule;
      const m = contextModules(placed.context);
      return placed.published ? m.contracts : m.domain;
    }
    return kernelModule;
  }

  /** The ids of hosted contexts that platform or kernel modules name (a
   *  user claim typed `X id`); they reach them through `app.host.ids`, so the
   *  shared units import no context.  Empty until such a module is written. */
  get platformIdNames(): readonly string[] {
    return [...this.claimIds];
  }

  /** Names a virtual module as the dotted module it is for this deployable;
   *  `importer` is the project-relative file that spells it. */
  resolve = (module: string, importer?: string): string => {
    const m = /^__loom__\.([a-z]+)\.(\w+)$/.exec(module);
    if (!m) return module;
    const kind = m[1] as string;
    const name = m[2] as string;
    switch (kind) {
      case "ids": {
        const home = this.plan.homeOf("aggregate", name) ?? this.plan.homeOf("entity-part", name);
        if (home?.unit !== "context") return PYM.kernelIds;
        if (importer !== undefined && /^app\/(?:platform|kernel)\//.test(importer)) {
          this.claimIds.add(name);
          return PYM.hostIds;
        }
        return contextModules(home.context).contracts;
      }
      case "vo":
        return this.declModule(
          ["enum", "value-object"],
          "value-object",
          name,
          PYM.kernelValueObjects,
        );
      case "event":
        return this.declModule(["event"], "event", name, PYM.hostEvents);
      case "agg":
      case "port":
        return contextModules(this.contextOfAggregate(name)).domain;
      case "repo":
        return contextModules(this.contextOfAggregate(name)).repository;
      case "row": {
        const row = this.rows.get(name);
        if (row === undefined) {
          throw new Error(`python layout: no models module declares row '${name}'`);
        }
        return row;
      }
      case "wire": {
        const home = this.plan.homeOf("value-object", name);
        return home?.unit === "context" ? contextModules(home.context).schemas : PYM.kernelSchemas;
      }
      case "routes":
        return apiModules(this.routesApi(this.contextOfAggregate(name))).aggregateRoutes(name);
      case "service":
        return contextModules(name).service;
      case "dsvc": {
        const ctx = this.serviceOwner.get(name);
        if (ctx === undefined) {
          throw new Error(`python layout: no hosted context declares service '${name}'`);
        }
        return contextModules(ctx).domain;
      }
      case "extern":
        return contextModules(this.contextOfAggregate(name)).extern(name);
      case "externpkg":
        return contextModules(this.contextOfAggregate(name)).externPackage;
      case "handler":
        return contextModules(this.contextOfHandler(name)).service;
      case "impl":
        return contextModules(this.contextOfHandler(name)).impl(DOMAIN_NAMES.python.stem(name));
      case "implctx":
        return contextModules(this.contextOfHandler(name)).implCtx(pythonModuleFnName(name));
      default:
        throw new Error(`python layout: unknown virtual module '${module}'`);
    }
  };
}

/** Names every virtual module in `text`. */
export function resolveVirtualModules(text: string, resolve: (module: string) => string): string {
  return text.includes(VIRTUAL_PREFIX) ? text.replace(VIRTUAL_MODULE, (m) => resolve(m)) : text;
}
